/**
 * Chat composition — wires chat view provider, tools, MCP, and elicitation.
 *
 * Extracted from extension.ts to keep the entry point focused on registration.
 * @module host/chat-composition
 */

import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import * as vscode from 'vscode';
import type { KeycloakAuthProvider } from '../auth/keycloakAuth';
import type { ModelPort } from '../brain/ports';
import { BOARD_EXTENSION } from '../journey/board-schema';
import { SEND_JOURNEY_ACTION_CMD } from '../commands/ids';
import type { JourneyActionMeta } from '../../shared/journey-actions';
import { LOADING_BOARD_WORKFLOW_ID } from '../../shared/chat-protocol';
import { buildBoardFromPayload } from '../journey/build-board-from-payload';
import { buildJourneyFromPayload } from '../journey/from-execution-payload';
import { JOURNEY_EXTENSION } from '../journey/schema';
import { McpClientManager } from '../mcp/client-manager';
import { readProject } from '../project/manager';
import type { ProjectRepository } from '../project/repository';
import { createProjectStateChecker } from '../project/state-checker';
import { VsCodeProjectRepository } from '../project/vscode-repository';
import { ExecutionWatcher, type JourneyDocumentPort } from '../services/execution-watcher';
import { getAuditService } from '../services/audit';
import {
  subscribeToExecutionStream,
  type ExecutionStreamCallbacks,
} from '../services/execution-stream-subscriber';
import { createToolCatalog } from '../tools/catalog';
import type { ElicitationRequestParams, ElicitationSchema } from '../tools/types';
import { createAnthropicModelPort } from '../transport/anthropic-model';
import { PLACEHOLDER_MODEL } from '../transport/client';
import { getCachedModels } from '../transport/models';
import { createOpenAICompatModelPort } from '../transport/openai-compat-model';
import { UserDeclinedError } from '../util/errors';
import { writeTextDocumentAndSave } from '../util/write-text-document';
import { BoardEditorProvider } from '../views/board/provider';
import { ChatViewProvider } from '../views/chat/view-provider';
import {
  createMcpCallbacks,
  createToolActionRegistry,
  type ElicitationRequester,
} from './mcp-callbacks';
import { resolveWorkspaceClient } from './runtime';

/** Fallback JSON Schema with no properties, used when no elicitation schema is provided. */
const EMPTY_OBJECT_SCHEMA: ElicitationSchema = {
  type: 'object',
  properties: {},
};

/** Default elicitation result returned when the request cannot be routed to a panel. */
const CANCEL_ELICIT_RESULT: ElicitResult = { action: 'cancel' };

/** Result of createChatComposition — wired chat view provider and MCP manager. */
export interface ChatComposition {
  chatViewProvider: ChatViewProvider;
  mcpManager: McpClientManager;
  executionWatcher: ExecutionWatcher;
  /**
   * Subscribes to `POST /v1/execute/stream` for the given workflow so that
   * step lifecycle events continue to arrive after a pause/resume cycle.
   * Cancels any existing subscription for the same or a different workflow
   * before opening the new stream.
   */
  subscribeToExecution: (workflowId: string) => void;
}

/**
 * Mediator for routing elicitation requests (approvals, forms) from tools and MCP
 * to the active chat session.
 */
export class ElicitationMediator {
  private handler?: (params: ElicitationRequestParams) => Promise<ElicitResult>;

  /**
   * Registers the handler that fulfills elicitation for the active chat panel.
   *
   * @param handler - Invoked for approval and form prompts; defaults cancel when unset
   */
  setHandler(handler: (params: ElicitationRequestParams) => Promise<ElicitResult>) {
    this.handler = handler;
  }

  /**
   * @param params - Message and schema for the elicitation UI
   * @returns MCP-shaped result (`accept` / `decline` / `cancel`) or cancel when no handler
   */
  async requestElicitation(params: ElicitationRequestParams): Promise<ElicitResult> {
    if (!this.handler) {
      return CANCEL_ELICIT_RESULT;
    }
    return this.handler(params);
  }

  /**
   * @param message - Approval prompt shown to the user
   * @returns `true` when the user accepts
   * @throws {UserDeclinedError} When the user declines or dismisses the prompt
   */
  requestApproval = async (message: string): Promise<boolean> => {
    const result = await this.requestElicitation({
      message,
      requestedSchema: EMPTY_OBJECT_SCHEMA,
    });
    if (result.action !== 'accept') {
      throw new UserDeclinedError(`User declined: ${message}`);
    }
    return true;
  };

  /** Adapts MCP elicitation callbacks to {@link requestElicitation}. */
  getMcpRequester(): ElicitationRequester {
    return {
      requestElicitation: async (request) => {
        const schema = 'requestedSchema' in request ? request.requestedSchema : undefined;
        return this.requestElicitation({
          message: request.message,
          requestedSchema: schema ?? EMPTY_OBJECT_SCHEMA,
          variant: request.mode === 'form' ? 'form' : 'buttons',
        });
      },
    };
  }
}

/**
 * Creates the local tool catalog wired with approval and form elicitation
 * callbacks routed through the {@link ElicitationMediator}.
 *
 * @param workspaceFolder - Workspace root URI
 * @param mediator - Routes approval and form elicitation to the chat UI
 * @returns Tool catalog for the chat turn orchestrator
 */
function createToolCatalogWithElicitation(
  workspaceFolder: vscode.Uri,
  mediator: ElicitationMediator
) {
  return createToolCatalog(workspaceFolder, mediator.requestApproval, (params) =>
    mediator.requestElicitation(params)
  );
}

/**
 * Creates the chat composition: provider, tools, and MCP manager.
 *
 * Uses closure-based elicitation routing so the chat view can handle
 * elicitation once it is created.
 *
 * @param extensionUri - Extension root URI for webview assets
 * @param workspaceFolder - Workspace root URI, or undefined when no folder is open
 * @param getClient - Async factory for the Anthropic client
 * @param context - Extension context for MCP callbacks
 * @param logChannel - Output channel for MCP and brain logs
 * @returns Chat composition with view provider and MCP manager
 */
export function createChatComposition(
  extensionUri: vscode.Uri,
  workspaceFolder: vscode.Uri | undefined,
  getClient: () => Promise<Awaited<ReturnType<typeof resolveWorkspaceClient>>>,
  context: vscode.ExtensionContext,
  logChannel: vscode.OutputChannel,
  getAuthHeaders?: () => Promise<Record<string, string>>,
  keycloakAuth?: KeycloakAuthProvider
): ChatComposition {
  const repo = workspaceFolder ? new VsCodeProjectRepository(workspaceFolder, context.workspaceState) : undefined;
  const noopRepo: ProjectRepository = {
    readConfig: async () => undefined,
    writeConfig: async () => {},
    writeWelcomeFile: async () => {},
    initGitRepo: async () => {},
    readTenantBinding: async () => undefined,
    writeTenantBinding: async () => {},
    deleteTenantBinding: async () => {},
  };
  const projectStateChecker = createProjectStateChecker(workspaceFolder, repo ?? noopRepo);
  const mediator = new ElicitationMediator();

  const localTools = workspaceFolder
    ? createToolCatalogWithElicitation(workspaceFolder, mediator)
    : [];

  const actionRegistry = createToolActionRegistry(workspaceFolder);
  const mcpCallbacks = createMcpCallbacks(
    context,
    workspaceFolder,
    logChannel,
    () => mediator.getMcpRequester(),
    actionRegistry
  );

  const getModelPort = async (model: string): Promise<ModelPort> => {
    // IH models route through the OpenAI-compat endpoint.
    // Claude static fallback models route through the Anthropic SDK.
    const isClaudeModel = model.startsWith('claude-') || model === PLACEHOLDER_MODEL;
    if (!isClaudeModel && getAuthHeaders) {
      const backendUrl = await getBackendUrl();
      if (backendUrl) {
        return createOpenAICompatModelPort(backendUrl, getAuthHeaders);
      }
    }
    const client = await getClient();
    return createAnthropicModelPort(client);
  };

  const getBackendUrl = async (): Promise<string | undefined> => {
    // Chat stream always goes directly to Integration Hub via project.backendUrl.
    // The ASL (construct.aslUrl) is used only for auth/token-exchange — never for chat.
    if (!repo) {
      return undefined;
    }
    const project = await readProject(repo);
    return project?.backendUrl;
  };

  // Mutable model: updated each time the webview sends a new selection.
  let resolvedModel: string = getCachedModels()[0]?.id ?? PLACEHOLDER_MODEL;
  const getModel = (): string => resolvedModel;
  const setModel = (id: string): void => {
    resolvedModel = id;
  };

  const journeyDocPort: JourneyDocumentPort = {
    getOpenJourneys() {
      const results: ReturnType<JourneyDocumentPort['getOpenJourneys']> = [];
      for (const doc of vscode.workspace.textDocuments) {
        if (!doc.uri.path.endsWith(JOURNEY_EXTENSION)) {
          continue;
        }
        try {
          const content = JSON.parse(doc.getText());
          results.push({ uri: doc.uri.toString(), content });
        } catch {
          // Malformed JSON — skip.
        }
      }
      return results;
    },
    async writeJourney(uri, content) {
      await writeTextDocumentAndSave(vscode.Uri.parse(uri), JSON.stringify(content, null, 2));
    },
  };
  const executionWatcher = new ExecutionWatcher(journeyDocPort);

  // Restore persistent slug map (workflowId -> slug) from workspace state so
  // we can apply the slug on session resume even when `conversation_title`
  // isn't re-emitted by the backend.
  const persistedSlugObj =
    context.workspaceState.get<Record<string, string>>('construct.journeySlugs') ?? {};
  const journeySlugMap = new Map<string, string>(Object.entries(persistedSlugObj));

  /**
   * Generates a nicely formatted markdown plan from the execution payload.
   */
  const buildPlanMarkdown = (workflowId: string, payload: Record<string, unknown>): string => {
    const rawMatches = payload['matches'];
    const matches: Array<Record<string, unknown>> = Array.isArray(rawMatches)
      ? (rawMatches as Array<Record<string, unknown>>)
      : [];

    const hasSubPhases = matches.some((m) => typeof m['subPhase'] === 'string' && m['subPhase']);

    // ── 3-level grouping: phase → subPhase → step ─────────────────────────
    const phaseOrder: string[] = [];
    const phaseSubPhases = new Map<string, string[]>();
    const subPhaseKey = (phase: string, sub: string) => `${phase}||${sub}`;
    const subPhaseMatches = new Map<string, Array<Record<string, unknown>>>();

    for (const match of matches) {
      const phaseName = (match['phase'] as string) ?? 'Ungrouped';
      const subName = hasSubPhases ? ((match['subPhase'] as string) ?? 'General') : '';

      if (!phaseSubPhases.has(phaseName)) {
        phaseSubPhases.set(phaseName, []);
        phaseOrder.push(phaseName);
      }
      const subList = phaseSubPhases.get(phaseName)!;
      if (!subList.includes(subName)) {
        subList.push(subName);
      }

      const key = subPhaseKey(phaseName, subName);
      if (!subPhaseMatches.has(key)) {
        subPhaseMatches.set(key, []);
      }
      subPhaseMatches.get(key)!.push(match);
    }

    // Count total unique subphases for summary
    let totalSubPhases = 0;
    for (const subs of phaseSubPhases.values()) {
      totalSubPhases += subs.length;
    }

    // ── Build markdown ────────────────────────────────────────────────────
    const lines: string[] = [];
    const persisted = journeySlugMap.get(workflowId);
    const scopedSlug =
      persisted ?? (currentJourneySlugWorkflowId === workflowId ? currentJourneySlug : undefined);
    const planTitle = scopedSlug
      ? scopedSlug
          .split('-')
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ')
      : undefined;
    lines.push(`# ${planTitle ?? 'Journey Plan'}`);
    lines.push('');
    lines.push(`**Workflow ID:** ${workflowId}`);
    lines.push(`**Total Steps:** ${matches.length}`);
    lines.push(`**Total Phases:** ${phaseOrder.length}`);
    if (hasSubPhases) {
      lines.push(`**Total Sub-Phases:** ${totalSubPhases}`);
    }
    lines.push('');
    lines.push('---');
    lines.push('');

    const formatPhaseHeading = (phaseName: string, phaseIdx: number): string => {
      const normalized = phaseName.trim();
      if (/^phase\s+\d+\s*:/i.test(normalized)) {
        return normalized;
      }
      return `Phase ${phaseIdx + 1}: ${normalized}`;
    };

    const formatSubPhaseHeading = (
      subPhaseName: string,
      phaseIdx: number,
      subIdx: number
    ): string => {
      const normalized = subPhaseName.trim();
      if (/^sub[-\s]?phase\s+\d+(?:\.\d+)?\s*:/i.test(normalized)) {
        return normalized;
      }
      return `Sub-Phase ${phaseIdx + 1}.${subIdx + 1}: ${normalized}`;
    };

    for (let phaseIdx = 0; phaseIdx < phaseOrder.length; phaseIdx++) {
      const phaseName = phaseOrder[phaseIdx];
      lines.push(`## ${formatPhaseHeading(phaseName, phaseIdx)}`);
      lines.push('');

      const subList = phaseSubPhases.get(phaseName) ?? [];

      for (let subIdx = 0; subIdx < subList.length; subIdx++) {
        const subName = subList[subIdx];

        if (hasSubPhases && subName) {
          lines.push(`### ${formatSubPhaseHeading(subName, phaseIdx, subIdx)}`);
          lines.push('');
        }

        const key = subPhaseKey(phaseName, subName);
        const stepMatches = subPhaseMatches.get(key) ?? [];

        for (const match of stepMatches) {
          const rawStepNumber = String(match['stepNumber'] ?? match['step_number'] ?? '').trim();
          const stepName = (match['stepName'] ?? match['step_name'] ?? 'Unnamed Step') as string;
          const stepDescription = (match['stepDescription'] ??
            match['step_description'] ??
            '') as string;
          const skills = (match['skills'] ?? match['inferredSkills'] ?? []) as string[];

          const parsedStep = rawStepNumber.match(/\d+/)?.[0] ?? rawStepNumber;
          const stepLabel = parsedStep ? `Step ${parsedStep}: ` : '';

          // Agent info — try v4 nested paths first, fall back to v3 flat fields
          const primaryAgent = match['primaryAgent'] as Record<string, unknown> | undefined;
          const agentCard = primaryAgent?.['agentCard'] as Record<string, unknown> | undefined;
          const runtime = primaryAgent?.['runtime'] as Record<string, unknown> | undefined;
          const agentName = (agentCard?.['name'] ??
            primaryAgent?.['agentName'] ??
            match['matchedAgentName'] ??
            '') as string;
          const agentType = (runtime?.['type'] ?? primaryAgent?.['agentType'] ?? '') as string;

          // Tool info — try v4 tool_name first, then v3 toolName
          const primaryTool = match['primaryTool'] as Record<string, unknown> | null | undefined;
          const toolName = (primaryTool?.['tool_name'] ??
            primaryTool?.['toolName'] ??
            '') as string;

          const heading = hasSubPhases ? '####' : '###';
          lines.push(`${heading} ${stepLabel}${stepName}`);
          lines.push('');
          if (stepDescription) {
            lines.push(stepDescription);
            lines.push('');
          }
          if (agentName) {
            lines.push(`**Assigned Agent:** ${agentName}${agentType ? ` (${agentType})` : ''}`);
            lines.push('');
          }
          if (toolName) {
            lines.push(`**Assigned Tool:** ${toolName}`);
            lines.push('');
          }
          if (skills.length > 0) {
            lines.push(`**Skills:** ${skills.join(', ')}`);
            lines.push('');
          }
          lines.push('---');
          lines.push('');
        }
      }
    }

    return lines.join('\n');
  };

  // Track current workflow ID for step output folder naming
  // Persisted to workspaceState so it survives extension restarts.
  let currentWorkflowId: string | undefined =
    context.workspaceState.get<string>('construct.currentWorkflowId');

  // Whether the most recent execution was paused (vs running/completed).
  // Persisted to workspaceState so the board button shows "Resume" after a restart.
  const executionWasPaused =
    context.workspaceState.get<boolean>('construct.executionPaused') ?? false;

  // Seed the board provider's static state from the persisted value so that
  // boards opened before any live broadcast receive the correct button label.
  if (currentWorkflowId) {
    BoardEditorProvider.setInitialExecutionState(executionWasPaused ? 'paused' : 'running');
  }

  // Persist pause/resume state changes so restarts can restore the correct button label.
  BoardEditorProvider.onExecutionStateChanged = (state) => {
    void context.workspaceState.update('construct.executionPaused', state === 'paused');
  };

  // Track the most recently created .board file URI for live status updates.
  // Persisted to workspaceState so it survives extension restarts.
  const _persistedBoardPath = context.workspaceState.get<string>('construct.currentBoardUri');
  let currentBoardUri: vscode.Uri | undefined = _persistedBoardPath
    ? vscode.Uri.file(_persistedBoardPath)
    : undefined;

  // Placeholder board URI created during journey thinking so OrbitLoader shows immediately.
  // Cleaned up when the real board is opened in onExecutionPayloadReady.
  let loadingBoardUri: vscode.Uri | undefined;

  // Human-readable journey title derived from the backend's conversation_title event.
  // Scoped to a specific workflowId to prevent cross-session file name collisions.
  let currentJourneySlug: string | undefined;
  let currentJourneySlugWorkflowId: string | undefined;

  // Cache last processed payloads to detect duplicates (key: workflowId, value: payload hash)
  const lastProcessedPayloads = new Map<string, string>();

  // Maps step number → step name for the current workflow, used to name step output files.
  // Persisted to workspaceState so resume runs produce correctly-named output files.
  const currentStepNames = new Map<number, string>();
  const _persistedStepNames =
    context.workspaceState.get<Record<string, string>>('construct.currentStepNames') ?? {};
  for (const [k, v] of Object.entries(_persistedStepNames)) {
    const num = parseInt(k, 10);
    if (!isNaN(num)) {
      currentStepNames.set(num, v);
    }
  }

  // Serialisation queue for board updates — prevents concurrent read-modify-write races
  // when step_completed and step_started fire within milliseconds of each other.
  let boardUpdateQueue: Promise<string | undefined> = Promise.resolve(undefined);

  /**
   * Converts a human-readable journey title into a filesystem-safe slug.
   * e.g. "Retail AI Transformation Journey" → "retail-ai-transformation-journey"
   */
  function slugify(title: string): string {
    return title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-') // non-alphanumeric runs → hyphen
      .replace(/^-+|-+$/g, '') // trim leading/trailing hyphens
      .slice(0, 50); // cap length for filesystem safety
  }

  /**
   * Generates a stable hash of the execution payload for duplicate detection.
   * Compares the matches array which contains the actual workflow steps.
   */
  function getPayloadHash(payload: Record<string, unknown>): string {
    const matches = Array.isArray(payload.matches) ? payload.matches : [];
    // Create a stable string representation for comparison.
    // JSON.stringify without a replacer so all nested fields (including primaryAgent) are included.
    return JSON.stringify(matches);
  }

  const onExecutionPayloadReady = async (
    workflowId: string,
    payload: Record<string, unknown>,
    planVersion?: number,
    _planVersionCount?: number
  ): Promise<void> => {
    if (!workspaceFolder) {
      return;
    }

    // Immediately signal all open board panels to show the loading animation
    // so users see OrbitLoader while we build and write the new files.
    BoardEditorProvider.broadcastLoading();

    // Store the workflow ID for step outputs.
    currentWorkflowId = workflowId;
    logChannel.appendLine(
      `[Construct] executionPayloadReady: workflow_id=${workflowId} plan_version=${planVersion ?? 'n/a'}`
    );

    // Derive the display-friendly prefix for file names.
    // When a conversation title is available, combine slug + short workflow ID suffix
    // to guarantee uniqueness across sessions with the same query.
    // e.g. "product-lifecycle-management-transformation-3fde126d"
    const slug =
      journeySlugMap.get(workflowId) ??
      (currentJourneySlugWorkflowId === workflowId ? currentJourneySlug : undefined);
    const shortId = workflowId.replace(/^wf-/, '').slice(0, 8);
    const filePrefix = slug ? `${slug}-${shortId}` : workflowId;

    // Check if this payload is identical to the last one we processed
    const payloadHash = getPayloadHash(payload);
    const lastHash = lastProcessedPayloads.get(workflowId);

    if (lastHash === payloadHash) {
      logChannel.appendLine(
        `[Construct] Skipping duplicate execution payload for ${workflowId} (no changes detected)`
      );
      return;
    }

    // Update the cache with this new payload
    lastProcessedPayloads.set(workflowId, payloadHash);

    // Build step number → step name map for output file naming
    currentStepNames.clear();
    const rawMatches = Array.isArray(payload.matches)
      ? (payload.matches as Record<string, unknown>[])
      : [];
    for (const match of rawMatches) {
      const rawNum = String(match.stepNumber ?? match.step_number ?? '').replace(/[^0-9]/g, '');
      const num = parseInt(rawNum, 10);
      const name = String(match.stepName ?? match.step_name ?? '').trim();
      if (!isNaN(num) && name) {
        currentStepNames.set(num, name);
      }
    }
    // Persist step names so resume runs after VS Code restart produce correct output file names.
    void context.workspaceState.update(
      'construct.currentStepNames',
      Object.fromEntries(currentStepNames)
    );

    // Derive a human-readable journey title from the slug (without the short ID suffix)
    const journeyTitle = slug
      ? slug
          .split('-')
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ')
      : undefined;
    const journey = buildJourneyFromPayload(workflowId, payload, journeyTitle);
    // When the backend provides plan_version, use it directly to name the file.
    // This prevents "restore v1" from creating a spurious v3 file — the backend
    // already knows which version this payload corresponds to.
    let journeyFileName: string;
    let journeyUri: vscode.Uri;

    if (planVersion !== undefined) {
      journeyFileName =
        planVersion === 1
          ? `journey-${filePrefix}.journey`
          : `journey-${filePrefix}-v${planVersion}.journey`;
      journeyUri = vscode.Uri.joinPath(workspaceFolder, journeyFileName);
    } else {
      // Fallback: scan for next available version (legacy path when plan_version absent)
      journeyFileName = `journey-${filePrefix}.journey`;
      journeyUri = vscode.Uri.joinPath(workspaceFolder, journeyFileName);
      let fileVersion = 2;
      try {
        while (true) {
          try {
            await vscode.workspace.fs.stat(journeyUri);
            // File exists, try next version
            journeyFileName = `journey-${filePrefix}-v${fileVersion}.journey`;
            journeyUri = vscode.Uri.joinPath(workspaceFolder, journeyFileName);
            fileVersion++;
          } catch {
            // File doesn't exist, use this name
            break;
          }
        }
      } catch (err) {
        logChannel.appendLine(
          `[Construct] Error checking journey file existence: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    await writeTextDocumentAndSave(journeyUri, JSON.stringify(journey, null, 2));
    // Journey file is written to disk but NOT opened as a tab — it is embedded
    // inside the .board editor and accessible via the Board ↔ Journey toggle.
    logChannel.appendLine(`[Construct] Created journey file: ${journeyFileName}`);

    // Create the plan.md file in workspace root with versioning
    try {
      const planMarkdown = buildPlanMarkdown(workflowId, payload);
      let planFileName: string;
      let planUri: vscode.Uri;

      if (planVersion !== undefined) {
        planFileName =
          planVersion === 1 ? `plan-${filePrefix}.md` : `plan-${filePrefix}-v${planVersion}.md`;
        planUri = vscode.Uri.joinPath(workspaceFolder, planFileName);
      } else {
        // Fallback: scan for next available version (legacy path when plan_version absent)
        planFileName = `plan-${filePrefix}.md`;
        planUri = vscode.Uri.joinPath(workspaceFolder, planFileName);
        let planFileVersion = 2;
        try {
          while (true) {
            try {
              await vscode.workspace.fs.stat(planUri);
              // File exists, try next version
              planFileName = `plan-${filePrefix}-v${planFileVersion}.md`;
              planUri = vscode.Uri.joinPath(workspaceFolder, planFileName);
              planFileVersion++;
            } catch {
              // File doesn't exist, use this name
              break;
            }
          }
        } catch (err) {
          logChannel.appendLine(
            `[Construct] Error checking plan file existence: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }


      await writeTextDocumentAndSave(planUri, planMarkdown);
      // Open with our custom editor — PlanEditorProvider intercepts this and every
      // other open (explorer click, session restore) so the lock screen is always enforced.
      await vscode.commands.executeCommand('vscode.openWith', planUri, 'construct.planPreview');
      logChannel.appendLine(`[Construct] Created plan file: ${planFileName}`);
    } catch (err) {
      logChannel.appendLine(
        `[Construct] Failed to create plan.md: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    // Create the .board file alongside .journey and plan.md
    try {
      const board = buildBoardFromPayload(
        workflowId,
        payload,
        journeyTitle,
        undefined,
        planVersion
      );
      let boardFileName: string;
      let boardUri: vscode.Uri;

      if (planVersion !== undefined) {
        boardFileName =
          planVersion === 1
            ? `board-${filePrefix}${BOARD_EXTENSION}`
            : `board-${filePrefix}-v${planVersion}${BOARD_EXTENSION}`;
        boardUri = vscode.Uri.joinPath(workspaceFolder, boardFileName);
      } else {
        boardFileName = `board-${filePrefix}${BOARD_EXTENSION}`;
        boardUri = vscode.Uri.joinPath(workspaceFolder, boardFileName);
        let boardFileVersion = 2;
        try {
          while (true) {
            try {
              await vscode.workspace.fs.stat(boardUri);
              boardFileName = `board-${filePrefix}-v${boardFileVersion}${BOARD_EXTENSION}`;
              boardUri = vscode.Uri.joinPath(workspaceFolder, boardFileName);
              boardFileVersion++;
            } catch {
              break;
            }
          }
        } catch (err) {
          logChannel.appendLine(
            `[Construct] Error checking board file existence: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }

      const boardJson = JSON.stringify(board, null, 2);
      await writeTextDocumentAndSave(boardUri, boardJson);
      currentBoardUri = boardUri;
      // Persist so updateBoardActivityStatus can find the board after a VS Code restart.
      void context.workspaceState.update('construct.currentBoardUri', boardUri.fsPath);
      void context.workspaceState.update('construct.currentWorkflowId', workflowId);
      await vscode.commands.executeCommand('vscode.openWith', boardUri, 'construct.board');
      logChannel.appendLine(`[Construct] Created board file: ${boardFileName}`);

      // Clean up the loading placeholder tab (opened during onJourneyThinking).
      if (loadingBoardUri) {
        const uriToDelete = loadingBoardUri;
        loadingBoardUri = undefined;
        await clearLoadingPlaceholder(uriToDelete);
      }
    } catch (err) {
      logChannel.appendLine(
        `[Construct] Failed to create .board: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  /**
   * Reads the current .board file, updates the status of the activity matching
   * `stepNumber`, then writes it back. The BoardEditorProvider's document-change
   * listener will automatically push the updated JSON to the open webview.
   */
  /**
   * Tries to recover the board URI when currentBoardUri is null (e.g. after a VS Code
   * restart). Strategy:
   *   1. workspaceState 'construct.currentBoardUri' (already applied at init above)
   *   2. Scan workspaceFolder for .board files whose workflowId matches currentWorkflowId
   *   3. Fall back to the most recently modified .board file in the workspace
   */
  const recoverBoardUri = async (): Promise<vscode.Uri | undefined> => {
    if (!workspaceFolder) {
      return undefined;
    }
    const pattern = new vscode.RelativePattern(workspaceFolder, '*.board');
    const files = await vscode.workspace.findFiles(pattern);
    if (files.length === 0) {
      return undefined;
    }
    // If we know the workflowId, find the board whose JSON matches it.
    if (currentWorkflowId) {
      for (const uri of files) {
        try {
          const raw = await vscode.workspace.fs.readFile(uri);
          const parsed = JSON.parse(Buffer.from(raw).toString('utf8')) as { workflowId?: string };
          if (parsed.workflowId === currentWorkflowId) {
            logChannel.appendLine(`[Construct] Recovered board URI via workflowId scan: ${uri.fsPath}`);
            return uri;
          }
        } catch {
          // Skip malformed files.
        }
      }
    }
    // Fall back to the most recently modified .board file.
    let latestUri: vscode.Uri | undefined;
    let latestMtime = 0;
    for (const uri of files) {
      try {
        const stat = await vscode.workspace.fs.stat(uri);
        if (stat.mtime > latestMtime) {
          latestMtime = stat.mtime;
          latestUri = uri;
        }
      } catch {
        // ignore
      }
    }
    if (latestUri) {
      logChannel.appendLine(`[Construct] Recovered board URI via mtime fallback: ${latestUri.fsPath}`);
    }
    return latestUri;
  };

  const updateBoardActivityStatus = (
    stepNumber: number,
    newStatus: 'in_progress' | 'completed' | 'failed'
  ): Promise<string | undefined> => {
    // Chain onto the queue so concurrent calls never overlap on the same file.
    // Returns the matched board node id (e.g. "step-3") so callers can use it
    // for audit events — more reliable than the synthetic `step-${stepNumber}`
    // which can diverge from the board's globalIdx-based id on non-linear plans.
    boardUpdateQueue = boardUpdateQueue.then(async (): Promise<string | undefined> => {
      // Lazily recover the board URI after an extension restart.
      if (!currentBoardUri) {
        const recovered = await recoverBoardUri();
        if (!recovered) {
          logChannel.appendLine(`[Construct] updateBoardActivityStatus: no board URI found, skipping step ${stepNumber}`);
          return undefined;
        }
        currentBoardUri = recovered;
        void context.workspaceState.update('construct.currentBoardUri', recovered.fsPath);
      }
      try {
        const raw = await vscode.workspace.fs.readFile(currentBoardUri);
        const board = JSON.parse(Buffer.from(raw).toString('utf8')) as {
          phases: Array<{
            subPhases: Array<{
              activities: Array<{ id?: string; stepNumber?: string; status: string }>;
            }>;
          }>;
        };
        let updated = false;
        let matchedNodeId: string | undefined;
        for (const phase of board.phases) {
          for (const sub of phase.subPhases) {
            for (const act of sub.activities) {
              const num = parseInt(String(act.stepNumber ?? '').replace(/[^0-9]/g, ''), 10);
              if (num === stepNumber) {
                act.status = newStatus;
                updated = true;
                matchedNodeId = act.id;
              }
            }
          }
        }
        if (updated) {
          await writeTextDocumentAndSave(currentBoardUri, JSON.stringify(board, null, 2));
          logChannel.appendLine(`[Construct] Board activity step ${stepNumber} → ${newStatus}`);
        }
        return matchedNodeId;
      } catch (err) {
        logChannel.appendLine(
          `[Construct] Failed to update board status for step ${stepNumber}: ${err instanceof Error ? err.message : String(err)}`
        );
        return undefined;
      }
    });
    return boardUpdateQueue;
  };

  /**
   * Callback invoked when the backend signals a step has started executing.
   * Marks the matching activity in the .board file as in_progress.
   */
  const onStepStarted = async (stepNumber: number, stepName?: string): Promise<void> => {
    logChannel.appendLine(
      `[Construct] onStepStarted: step ${stepNumber}${stepName ? ` "${stepName}"` : ''}`
    );
    // Broadcast running state to the board so the paused→running visual resets when
    // execution is resumed via chat (the board button path already does this itself).
    BoardEditorProvider.broadcastExecutionRunning();
    const startedNodeId = await updateBoardActivityStatus(stepNumber, 'in_progress');
    void getAuditService()?.record({
      event_type: 'step.execution.started',
      section: 'execution',
      resource_type: 'step',
      resource_id: startedNodeId ?? `step-${stepNumber}`,
      step_id: startedNodeId ?? `step-${stepNumber}`,
      journey_id: currentWorkflowId ?? undefined,
      event_data: { step_number: stepNumber, step_name: stepName },
    });
  };

  /**
   * Callback invoked when a step completes with markdown output.
   * Creates a step output markdown file in the output-wf-<id> folder.
   */
  const onStepCompleted = async (stepNumber: number, output: string): Promise<void> => {
    logChannel.appendLine(
      `[Construct] onStepCompleted called: step ${stepNumber}, output length: ${output.length}`
    );

    if (!workspaceFolder) {
      logChannel.appendLine(`[Construct] No workspace folder - cannot save step output`);
      return;
    }

    // Nothing to write if output is empty
    if (!output || output.trim().length === 0) {
      await updateBoardActivityStatus(stepNumber, 'completed');
      return;
    }

    try {
      // Save in output-<prefix> folder matching the journey/plan file naming convention
      const stepSlug =
        journeySlugMap.get(currentWorkflowId ?? '') ??
        (currentJourneySlugWorkflowId === currentWorkflowId ? currentJourneySlug : undefined);
      const stepShortId = currentWorkflowId
        ? currentWorkflowId.replace(/^wf-/, '').slice(0, 8)
        : undefined;
      const folderName =
        stepSlug && stepShortId
          ? `output-${stepSlug}-${stepShortId}`
          : currentWorkflowId
            ? `output-${currentWorkflowId}`
            : 'output';
      const outputFolder = vscode.Uri.joinPath(workspaceFolder, folderName);

      // Ensure the folder exists
      try {
        await vscode.workspace.fs.createDirectory(outputFolder);
      } catch {
        // Folder may already exist - ignore error
      }

      const stepNameRaw = currentStepNames.get(stepNumber);
      const fileName = stepNameRaw ? `${slugify(stepNameRaw)}.md` : `step${stepNumber}_output.md`;
      const uri = vscode.Uri.joinPath(outputFolder, fileName);

      logChannel.appendLine(`[Construct] Writing step output to: ${uri.fsPath}`);
      await writeTextDocumentAndSave(uri, output);
      // Update board activity to completed
      const completedNodeId = await updateBoardActivityStatus(stepNumber, 'completed');
      logChannel.appendLine(`[Construct] Successfully created step output file: ${uri.fsPath}`);
      void getAuditService()?.record({
        event_type: 'step.artifact.generated',
        section: 'artifact',
        resource_type: 'step',
        resource_id: completedNodeId ?? `step-${stepNumber}`,
        step_id: completedNodeId ?? `step-${stepNumber}`,
        journey_id: currentWorkflowId ?? undefined,
        event_data: { step_number: stepNumber, step_name: stepNameRaw, artifact_file: fileName },
      });
    } catch (err) {
      logChannel.appendLine(
        `[Construct] Failed to create step output file: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const mcpManager = new McpClientManager(mcpCallbacks, actionRegistry, getAuthHeaders);

  /**
   * Callback invoked when the backend signals a step has failed.
   * Marks the matching activity in the .board file as failed.
   */
  const onStepFailed = async (stepNumber: number, error: string, stepName?: string): Promise<void> => {
    logChannel.appendLine(
      `[Construct] onStepFailed: step ${stepNumber}${stepName ? ` "${stepName}"` : ''}: ${error}`
    );
    const failedNodeId = await updateBoardActivityStatus(stepNumber, 'failed');
    void getAuditService()?.record({
      event_type: 'step.execution.failed',
      section: 'execution',
      resource_type: 'step',
      resource_id: failedNodeId ?? `step-${stepNumber}`,
      step_id: failedNodeId ?? `step-${stepNumber}`,
      journey_id: currentWorkflowId ?? undefined,
      event_data: { step_number: stepNumber, step_name: stepName ?? currentStepNames.get(stepNumber), error },
    });
  };

  /**
   * Callback invoked when the backend signals a step was skipped (not a failure).
   * Marks the matching activity in the .board file as skipped.
   */
  const onStepSkipped = (stepNumber: number, stepName?: string): void => {
    logChannel.appendLine(
      `[Construct] onStepSkipped: step ${stepNumber}${stepName ? ` "${stepName}"` : ''} — leaving as Not Started`
    );
  };

  /**
   * Called when the backend emits a conversation_title inside the Awaiting Review event.
   * Stores a filesystem-safe slug derived from the LLM-generated title for artifact naming.
   * Always overrides any previously set slug so the title from the latest plan is used.
   */
  const onConversationTitle = (title: string, workflowId?: string): void => {
    currentJourneySlug = slugify(title);
    currentJourneySlugWorkflowId = workflowId;
    // Persist the mapping so that a subsequent session resume can re-apply
    // the slug even when the backend doesn't re-emit the conversation_title.
    if (workflowId) {
      journeySlugMap.set(workflowId, currentJourneySlug);
      // fire-and-forget update to workspaceState; keep function synchronous
      void context.workspaceState.update('construct.journeySlugs', Object.fromEntries(journeySlugMap));
    }
    logChannel.appendLine(
      `[Construct] Journey title received for ${workflowId ?? 'unknown'}: "${title}" → slug: "${currentJourneySlug}"`
    );
  };

  /**
   * Writes `placeholder` to `uri`, then opens it with the board custom editor.
   * Resets `loadingBoardUri` on failure so the next thinking event can retry.
   */
  async function openLoadingPlaceholder(uri: vscode.Uri, placeholder: object): Promise<void> {
    let succeeded = false;
    try {
      await writeTextDocumentAndSave(uri, JSON.stringify(placeholder, null, 2));
      // Guard against race: if onExecutionPayloadReady already cleared loadingBoardUri,
      // the real board is ready — clean up this file and skip opening the placeholder.
      if (loadingBoardUri !== uri) {
        await vscode.workspace.fs.delete(uri, { useTrash: false }).then(undefined, () => undefined);
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', uri, 'construct.board');
      logChannel.appendLine('[Construct] Opened loading board placeholder for OrbitLoader');
      succeeded = true;
    } catch (err) {
      logChannel.appendLine(
        `[Construct] Failed to open loading board: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      // Always reset loadingBoardUri on failure so the next thinking event can create a new placeholder.
      if (!succeeded) {
        loadingBoardUri = undefined;
      }
    }
  }

  /**
   * Closes the placeholder board tab (if still open) and deletes the file.
   * Best-effort — errors are silently swallowed.
   */
  async function clearLoadingPlaceholder(uriToDelete: vscode.Uri): Promise<void> {
    try {
      for (const tabGroup of vscode.window.tabGroups.all) {
        for (const tab of tabGroup.tabs) {
          const input = tab.input;
          if (
            input instanceof vscode.TabInputCustom &&
            input.uri.fsPath === uriToDelete.fsPath
          ) {
            await vscode.window.tabGroups.close(tab);
          }
        }
      }
      await vscode.workspace.fs.delete(uriToDelete, { useTrash: false });
      logChannel.appendLine('[Construct] Removed loading board placeholder');
    } catch {
      // Ignore — placeholder cleanup is best-effort.
    }
  }

  /**
   * Called when the backend fires a Thinking or Planning lifecycle event.
   *
   * - If a board panel is already open (re-plan flow), broadcasts `boardLoading`
   *   so the existing panel switches to OrbitLoader immediately.
   * - If no board is open yet (fresh journey), creates a placeholder `.board` file
   *   and opens it so the user sees OrbitLoader in the board column straight away.
   *   The placeholder is replaced and its tab closed when the real board is ready.
   */
  const onJourneyThinking = (): void => {
    if (BoardEditorProvider.hasActiveBoards) {
      // Re-plan path: board already visible — just show the loading animation.
      BoardEditorProvider.broadcastLoading();
      return;
    }

    // New journey path: no board panel open yet.
    if (!workspaceFolder || loadingBoardUri) {
      return; // no workspace, or placeholder already created
    }

    const placeholder = {
      version: 1 as const,
      workflowId: LOADING_BOARD_WORKFLOW_ID,
      title: 'Generating your journey…',
      createdAt: new Date().toISOString(),
      phases: [],
    };
    const loadingFileName = `.__loading-${Date.now()}.board`;
    const uri = vscode.Uri.joinPath(workspaceFolder, loadingFileName);
    loadingBoardUri = uri;
    void openLoadingPlaceholder(uri, placeholder);
  };

  /**
   * Called when the backend blocks execution because one or more steps have no agent/tool mapped.
   * Broadcasts an `executionBlocked` message to all open board panels so the OrbitLoader is
   * dismissed and the blocked banner is displayed immediately — without requiring a tab switch.
   */
  const onExecutionBlocked = (unmappedSteps: string[], message: string): void => {
    BoardEditorProvider.broadcastExecutionBlocked(unmappedSteps, message);
  };

  // Tracks the AbortController for the currently active execution stream
  // subscription so we can cancel it before opening a new one.
  let activeStreamController: AbortController | undefined;

  /**
   * Subscribes to `POST /v1/execute/stream` for `workflowId`, cancelling any
   * previous subscription first.  Step lifecycle callbacks are forwarded to the
   * same handlers used by the chat SSE path so the board stays in sync.
   */
  const subscribeToExecution = (workflowId: string): void => {
    // Cancel the previous subscription if one is open.
    if (activeStreamController) {
      activeStreamController.abort();
      activeStreamController = undefined;
    }

    void getBackendUrl().then((backendUrl) => {
      if (!backendUrl) {
        logChannel.appendLine('[Construct] subscribeToExecution: no backendUrl, skipping');
        return;
      }
      logChannel.appendLine(
        `[Construct] subscribeToExecution: subscribing to execution stream for ${workflowId}`
      );
      const callbacks: ExecutionStreamCallbacks = {
        onStepStarted: (stepNumber, stepName) => {
          void onStepStarted(stepNumber, stepName);
          // Keep the chat thinking block in sync with "Executing Step N: name..."
          chatViewProvider.postStepStarted(stepNumber, stepName);
        },
        onStepCompleted: (stepNumber, output) => {
          void onStepCompleted(stepNumber, output);
        },
        onStepFailed: (stepNumber, error, stepName) => {
          void onStepFailed(stepNumber, error, stepName);
        },
        onStepSkipped: (stepNumber, stepName) => {
          void onStepSkipped(stepNumber, stepName);
        },
        // Forward agent_activity and journey_lifecycle events to the chat webview
        // so the thinking block content stays live (phase labels, step labels).
        onAgentActivity: (eventStatus, eventMessage, data) => {
          chatViewProvider.postJourneyLifecycle(eventStatus, eventMessage, data);
        },
        onJourneyLifecycle: (eventStatus, eventMessage, data) => {
          chatViewProvider.postJourneyLifecycle(eventStatus, eventMessage, data);
        },
        onDone: () => {
          logChannel.appendLine(
            `[Construct] subscribeToExecution: stream closed for ${workflowId}`
          );
          activeStreamController = undefined;
          // Unlock the chat input now that execution has ended.
          chatViewProvider.notifyExecutionDone();
        },
      };
      activeStreamController = subscribeToExecutionStream(backendUrl, workflowId, callbacks);
    });
  };

  const chatViewProvider = new ChatViewProvider(
    extensionUri,
    getModelPort,
    getModel,
    localTools,
    mcpManager,
    projectStateChecker,
    mediator,
    getBackendUrl,
    workspaceFolder,
    executionWatcher,
    setModel,
    onExecutionPayloadReady,
    onStepCompleted,
    keycloakAuth,
    onConversationTitle,
    onStepStarted,
    onStepFailed,
    onStepSkipped,
    onJourneyThinking,
    // On the first webview-ready after a VS Code restart, if a Temporal execution
    // was in progress (currentWorkflowId persisted), restore the correct execution
    // state. If the execution was paused, broadcast paused so the board button
    // shows "Resume" and leave the chat input unlocked. Otherwise treat as running.
    currentWorkflowId
      ? () => {
          const wasPaused =
            context.workspaceState.get<boolean>('construct.executionPaused') ?? false;
          logChannel.appendLine(
            `[Construct] Webview ready with persisted workflow ${currentWorkflowId} — restoring execution state (${wasPaused ? 'paused' : 'running'})`
          );
          if (wasPaused) {
            // Broadcast paused so open boards show "Resume". The static
            // _lastExecutionState was already seeded above, so boards that open
            // later (after this broadcast fires) also get the correct state.
            BoardEditorProvider.broadcastExecutionPaused();
            // Leave chat input unlocked — the user can type "resume" or click
            // the board Resume button to continue.
          } else {
            BoardEditorProvider.broadcastExecutionRunning();
            chatViewProvider.notifyExecutionRunning();
            subscribeToExecution(currentWorkflowId!);
          }
        }
      : undefined,
    onExecutionBlocked,
    context.workspaceState,
    () => {
      if (!currentWorkflowId) {
        return;
      }
      BoardEditorProvider.broadcastExecutionPaused();
      const actionPayload = { action: 'pause_execution', workflow_id: currentWorkflowId };
      const meta: JourneyActionMeta = {
        action: 'pauseWorkflow',
        nodeId: currentWorkflowId,
        label: 'Pause Workflow',
      };
      void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, JSON.stringify(actionPayload));
    },
  );

  return { chatViewProvider, mcpManager, executionWatcher, subscribeToExecution };
}
