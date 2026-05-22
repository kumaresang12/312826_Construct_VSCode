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
import { buildBoardFromPayload } from '../journey/build-board-from-payload';
import { buildJourneyFromPayload } from '../journey/from-execution-payload';
import { JOURNEY_EXTENSION } from '../journey/schema';
import { McpClientManager } from '../mcp/client-manager';
import { readProject } from '../project/manager';
import type { ProjectRepository } from '../project/repository';
import { readSourceCodeFolders } from '../project/source-code-reader';
import { createProjectStateChecker } from '../project/state-checker';
import { VsCodeProjectRepository } from '../project/vscode-repository';
import { ExecutionWatcher, type JourneyDocumentPort } from '../services/execution-watcher';
import { createToolCatalog } from '../tools/catalog';
import type { ElicitationRequestParams, ElicitationSchema } from '../tools/types';
import { createAnthropicModelPort } from '../transport/anthropic-model';
import { PLACEHOLDER_MODEL } from '../transport/client';
import { getCachedModels } from '../transport/models';
import { createOpenAICompatModelPort } from '../transport/openai-compat-model';
import { UserDeclinedError } from '../util/errors';
import { writeTextDocumentAndSave } from '../util/write-text-document';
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
  const repo = workspaceFolder ? new VsCodeProjectRepository(workspaceFolder) : undefined;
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
    // The ASL (canvas.aslUrl) is used only for auth/token-exchange — never for chat.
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
    context.workspaceState.get<Record<string, string>>('canvas.journeySlugs') ?? {};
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
  let currentWorkflowId: string | undefined;

  // Track the most recently created .board file URI for live status updates
  let currentBoardUri: vscode.Uri | undefined;

  // Human-readable journey title derived from the backend's conversation_title event.
  // Scoped to a specific workflowId to prevent cross-session file name collisions.
  let currentJourneySlug: string | undefined;
  let currentJourneySlugWorkflowId: string | undefined;

  // Cache last processed payloads to detect duplicates (key: workflowId, value: payload hash)
  const lastProcessedPayloads = new Map<string, string>();

  // Maps step number → step name for the current workflow, used to name step output files.
  const currentStepNames = new Map<number, string>();
  // Maps step number → agentId for the current workflow, used to skip output for special agents.
  const currentStepAgents = new Map<number, string>();

  // Serialisation queue for board updates — prevents concurrent read-modify-write races
  // when step_completed and step_started fire within milliseconds of each other.
  let boardUpdateQueue: Promise<void> = Promise.resolve();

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

    // Store the workflow ID for step outputs.
    currentWorkflowId = workflowId;
    logChannel.appendLine(
      `[Canvas] executionPayloadReady: workflow_id=${workflowId} plan_version=${planVersion ?? 'n/a'}`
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
        `[Canvas] Skipping duplicate execution payload for ${workflowId} (no changes detected)`
      );
      return;
    }

    // Update the cache with this new payload
    lastProcessedPayloads.set(workflowId, payloadHash);

    // Build step number → step name / agentId maps for output file naming
    currentStepNames.clear();
    currentStepAgents.clear();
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
      if (!isNaN(num)) {
        const primaryAgent = match.primaryAgent as Record<string, unknown> | undefined;
        const agentId = String(primaryAgent?.agentId ?? match.matchedAgentId ?? '').trim();
        if (agentId) {
          currentStepAgents.set(num, agentId);
        }
      }
    }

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
          `[Canvas] Error checking journey file existence: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    await writeTextDocumentAndSave(journeyUri, JSON.stringify(journey, null, 2));
    // Journey file is written to disk but NOT opened as a tab — it is embedded
    // inside the .board editor and accessible via the Board ↔ Journey toggle.
    logChannel.appendLine(`[Canvas] Created journey file: ${journeyFileName}`);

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
            `[Canvas] Error checking plan file existence: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }


      await writeTextDocumentAndSave(planUri, planMarkdown);
      // Open plan.md as a rendered markdown preview; .board opens after and becomes the active tab.
      await vscode.commands.executeCommand('markdown.showPreview', planUri);
      logChannel.appendLine(`[Canvas] Created plan file: ${planFileName}`);
    } catch (err) {
      logChannel.appendLine(
        `[Canvas] Failed to create plan.md: ${err instanceof Error ? err.message : String(err)}`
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
            `[Canvas] Error checking board file existence: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }

      const boardJson = JSON.stringify(board, null, 2);
      await writeTextDocumentAndSave(boardUri, boardJson);
      currentBoardUri = boardUri;
      await vscode.commands.executeCommand('vscode.openWith', boardUri, 'canvas.board');
      logChannel.appendLine(`[Canvas] Created board file: ${boardFileName}`);
    } catch (err) {
      logChannel.appendLine(
        `[Canvas] Failed to create .board: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  /**
   * Reads the current .board file, updates the status of the activity matching
   * `stepNumber`, then writes it back. The BoardEditorProvider's document-change
   * listener will automatically push the updated JSON to the open webview.
   */
  const updateBoardActivityStatus = (
    stepNumber: number,
    newStatus: 'in_progress' | 'completed' | 'failed'
  ): Promise<void> => {
    // Chain onto the queue so concurrent calls never overlap on the same file.
    boardUpdateQueue = boardUpdateQueue.then(async () => {
      if (!currentBoardUri) {
        return;
      }
      try {
        const raw = await vscode.workspace.fs.readFile(currentBoardUri);
        const board = JSON.parse(Buffer.from(raw).toString('utf8')) as {
          phases: Array<{
            subPhases: Array<{
              activities: Array<{ stepNumber?: string; status: string }>;
            }>;
          }>;
        };
        let updated = false;
        for (const phase of board.phases) {
          for (const sub of phase.subPhases) {
            for (const act of sub.activities) {
              const num = parseInt(String(act.stepNumber ?? '').replace(/[^0-9]/g, ''), 10);
              if (num === stepNumber) {
                act.status = newStatus;
                updated = true;
              }
            }
          }
        }
        if (updated) {
          await writeTextDocumentAndSave(currentBoardUri, JSON.stringify(board, null, 2));
          logChannel.appendLine(`[Canvas] Board activity step ${stepNumber} → ${newStatus}`);
        }
      } catch (err) {
        logChannel.appendLine(
          `[Canvas] Failed to update board status for step ${stepNumber}: ${err instanceof Error ? err.message : String(err)}`
        );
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
      `[Canvas] onStepStarted: step ${stepNumber}${stepName ? ` "${stepName}"` : ''}`
    );
    await updateBoardActivityStatus(stepNumber, 'in_progress');
  };

  /**
   * Callback invoked when a step completes with markdown output.
   * Creates a step output markdown file in the output-wf-<id> folder.
   */
  const onStepCompleted = async (stepNumber: number, output: string): Promise<void> => {
    logChannel.appendLine(
      `[Canvas] onStepCompleted called: step ${stepNumber}, output length: ${output.length}`
    );

    // planner/codegen/builder gwp outputs are persisted via dedicated SSE events; skip generic step output.
    const stepAgentId = currentStepAgents.get(stepNumber) ?? '';
    if (stepAgentId.includes('-gwp-')) {
      logChannel.appendLine(
        `[Canvas] Skipping step output for gwp agent ${stepAgentId} (step ${stepNumber})`
      );
      // Still update the board status so the node shows as completed
      await updateBoardActivityStatus(stepNumber, 'completed');
      return;
    }

    if (!workspaceFolder) {
      logChannel.appendLine(`[Canvas] No workspace folder - cannot save step output`);
      return;
    }

    // Nothing to write if output is empty (e.g. GWP step that already streamed output separately)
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

      logChannel.appendLine(`[Canvas] Writing step output to: ${uri.fsPath}`);
      await writeTextDocumentAndSave(uri, output);
      // Update board activity to completed
      await updateBoardActivityStatus(stepNumber, 'completed');
      logChannel.appendLine(`[Canvas] Successfully created step output file: ${uri.fsPath}`);
    } catch (err) {
      logChannel.appendLine(
        `[Canvas] Failed to create step output file: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const mcpManager = new McpClientManager(mcpCallbacks, actionRegistry, getAuthHeaders);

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
      void context.workspaceState.update('canvas.journeySlugs', Object.fromEntries(journeySlugMap));
    }
    logChannel.appendLine(
      `[Canvas] Journey title received for ${workflowId ?? 'unknown'}: "${title}" → slug: "${currentJourneySlug}"`
    );
  };

  /**
   * Callback invoked when planner-gwp-001 emits its output artifacts.
   * Writes `migration-plan.md` (the markdown field) and each spec file
   * (the specFiles map) into the same output folder used for step outputs.
   */
  const onGwpPlannerOutput = async (
    markdown: string,
    specFiles: Record<string, string>
  ): Promise<void> => {
    if (!workspaceFolder) {
      return;
    }
    try {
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
      const plannerFolder = vscode.Uri.joinPath(workspaceFolder, folderName, 'planner');

      try {
        await vscode.workspace.fs.createDirectory(plannerFolder);
      } catch {
        // Folder may already exist — ignore
      }

      // Write markdown summary as migration-plan.md
      if (markdown.length > 0) {
        const planUri = vscode.Uri.joinPath(plannerFolder, 'migration-plan.md');
        await writeTextDocumentAndSave(planUri, markdown);
        logChannel.appendLine(`[Canvas] GWP Planner: wrote migration-plan.md`);
      }

      // Write each spec file preserving its filename from the map key
      for (const [specPath, specContent] of Object.entries(specFiles)) {
        const specName = specPath.includes('/') ? specPath.split('/').pop()! : specPath;
        const specUri = vscode.Uri.joinPath(plannerFolder, specName);
        await writeTextDocumentAndSave(specUri, specContent);
        logChannel.appendLine(`[Canvas] GWP Planner: wrote spec file ${specName}`);
      }
    } catch (err) {
      logChannel.appendLine(
        `[Canvas] Failed to write GWP planner output: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  /**
   * Callback invoked when codegen-gwp-002 emits generated source files.
   * Writes each file into an `output-<slug>/codegen/` subfolder.
   */
  const onGwpCodegenOutput = async (files: Record<string, string>): Promise<void> => {
    if (!workspaceFolder) {
      return;
    }
    try {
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
      const codegenFolder = vscode.Uri.joinPath(workspaceFolder, folderName, 'codegen');

      try {
        await vscode.workspace.fs.createDirectory(codegenFolder);
      } catch {
        // Folder may already exist — ignore
      }

      for (const [filePath, content] of Object.entries(files)) {
        const fileName = filePath.includes('/') ? filePath.split('/').pop()! : filePath;
        const fileUri = vscode.Uri.joinPath(codegenFolder, fileName);
        await writeTextDocumentAndSave(fileUri, content);
        logChannel.appendLine(`[Canvas] GWP CodeGen: wrote file ${fileName}`);
      }
      logChannel.appendLine(`[Canvas] GWP CodeGen: wrote ${Object.keys(files).length} file(s) to ${folderName}/codegen/`);
    } catch (err) {
      logChannel.appendLine(
        `[Canvas] Failed to write GWP codegen output: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  /**
   * Callback invoked when builder-gwp-003 emits its build result.
   * Writes the logFile into an `output-<slug>/builder/` subfolder.
   */
  const onGwpBuilderOutput = async (
    logFile: { path: string; content: string } | null,
    deployedUrl?: string,
    status?: string
  ): Promise<void> => {
    if (!workspaceFolder || !logFile) {
      if (deployedUrl || status) {
        logChannel.appendLine(`[Canvas] GWP Builder: status=${status ?? 'n/a'} deployedUrl=${deployedUrl ?? 'n/a'}`);
      }
      return;
    }
    try {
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
      const builderFolder = vscode.Uri.joinPath(workspaceFolder, folderName, 'builder');

      try {
        await vscode.workspace.fs.createDirectory(builderFolder);
      } catch {
        // Folder may already exist — ignore
      }

      const fileName = logFile.path.includes('/') ? logFile.path.split('/').pop()! : logFile.path;
      const logUri = vscode.Uri.joinPath(builderFolder, fileName);
      await writeTextDocumentAndSave(logUri, logFile.content);
      logChannel.appendLine(`[Canvas] GWP Builder: wrote log file ${fileName} (status=${status ?? 'n/a'}, deployedUrl=${deployedUrl ?? 'n/a'})`);
    } catch (err) {
      logChannel.appendLine(
        `[Canvas] Failed to write GWP builder output: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  /**
   * Callback invoked when tester-gwp-004 emits its test result.
   * Writes the logFile into an `output-<slug>/tester/` subfolder.
   */
  const onGwpTesterOutput = async (
    logFile: { path: string; content: string } | null,
    passed?: boolean,
    summary?: string,
    status?: string
  ): Promise<void> => {
    if (!workspaceFolder || !logFile) {
      if (summary || status) {
        logChannel.appendLine(`[Canvas] GWP Tester: status=${status ?? 'n/a'} passed=${passed ?? 'n/a'} summary=${summary ?? 'n/a'}`);
      }
      return;
    }
    try {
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
      const testerFolder = vscode.Uri.joinPath(workspaceFolder, folderName, 'tester');

      try {
        await vscode.workspace.fs.createDirectory(testerFolder);
      } catch {
        // Folder may already exist — ignore
      }

      const fileName = logFile.path.includes('/') ? logFile.path.split('/').pop()! : logFile.path;
      const logUri = vscode.Uri.joinPath(testerFolder, fileName);
      await writeTextDocumentAndSave(logUri, logFile.content);
      logChannel.appendLine(`[Canvas] GWP Tester: wrote log file ${fileName} (status=${status ?? 'n/a'}, passed=${passed ?? 'n/a'})`);
    } catch (err) {
      logChannel.appendLine(
        `[Canvas] Failed to write GWP tester output: ${err instanceof Error ? err.message : String(err)}`
      );
    }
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
    workspaceFolder ? () => readSourceCodeFolders(workspaceFolder) : undefined,
    onGwpPlannerOutput,
    onStepStarted,
    onGwpCodegenOutput,
    onGwpBuilderOutput,
    onGwpTesterOutput,
  );

  return { chatViewProvider, mcpManager, executionWatcher };
}
