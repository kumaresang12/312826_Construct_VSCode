/**
 * Orchestrates a single chat turn: tool resolution, model execution, and event routing.
 * Hub-specific logic is delegated to workflow-stage and hub-config modules.
 *
 * @module services/chat/turn-orchestrator
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { buildGlobalInstructions } from '../../brain/instructions';
import type { ModelPort, ToolExecutor, TurnContextRefresh } from '../../brain/ports';
import type { AdaptiveAgentLifecycleEvent } from '../../brain/types';
import { executeBrainTurn } from '../../brain/turn';
import { addMessage } from '../../chat/session';
import type { ChatTool, Session } from '../../chat/types';
import type { McpClientManager } from '../../mcp/client-manager';
import { formatMcpToolName } from '../../mcp/util';
import type { ProjectStateChecker } from '../../project/state-checker';
import type { RequestApproval } from '../../tools/types';
import { ASK_MODE_SYSTEM_PROMPT } from '../../transport/ask-mode-system-prompt';
import { PLACEHOLDER_MODEL } from '../../transport/client';
import { MockAskModelPort } from '../../transport/mock-ask-model-port';
import { MockEnterpriseMemoryPort } from '../../transport/mock-em-port';
import { toErrorMessage } from '../../util/errors';
import type { ChatMode } from '../../views/chat/chat-message-handler';
import type { ExecutionWatcher } from '../execution-watcher';

import * as fs from 'fs';
import { applyToolRestrictions, wrapExecutorWithWatcher } from './hub-config';
import type { ChatWebviewMessage } from './messages';
import { resolveTurnTools } from './tool-resolver';
import { hasToolName } from './utils';
import { createWebviewSink, type OnStepCompletedCallback, type OnStepFailedCallback, type OnStepSkippedCallback, type OnStepStartedCallback } from './webview-sink';

/** Log prefix for turn execution failures. */
const TURN_FAILED_PREFIX = '[Construct] Turn execution failed:';

/** Token budget for extended thinking when the model supports it (Anthropic `thinking` block). */
const THINKING_BUDGET_TOKENS = 10_000;

function resolveAskModeDataDir(): string {
  const candidates = [
    path.resolve(__dirname, '../../../data/method_one_plans'),
    path.resolve(__dirname, '../../data/method_one_plans'),
    path.resolve(__dirname, '../data/method_one_plans'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0]!;
}

/** Dependencies required to execute a chat turn. */
export interface TurnOrchestratorDeps {
  /** Returns the configured model for this turn. */
  getModel: () => string;
  /** Async factory for the Anthropic-backed model port. */
  getModelPort: (model: string) => Promise<ModelPort>;
  /** Local tool catalog (file ops, plans, source, etc.). */
  localTools: ChatTool[];
  /** MCP manager for bridged tools; undefined when no MCP servers configured. */
  mcpManager: McpClientManager | undefined;
  /** Checks project state (hash, journey, plan). */
  projectStateChecker: ProjectStateChecker;
  /** Returns the backend (Integration Hub) URL from the project config. */
  getBackendUrl: () => Promise<string | undefined>;
  /** Optional callback to gate MCP tools with `_meta.requiresApproval` behind user approval. */
  requestApproval?: RequestApproval;
  /** Watches running workflow executions to update journey node statuses. */
  executionWatcher?: ExecutionWatcher;
  /** Optional callback invoked on the extension host when an execution_payload_ready event arrives. */
  onExecutionPayloadReady?: (
    workflowId: string,
    payload: Record<string, unknown>,
    planVersion?: number,
    planVersionCount?: number
  ) => void;
  /** Optional callback invoked when a step completes with markdown output. */
  onStepCompleted?: OnStepCompletedCallback;
  /** Optional callback invoked when a step fails. */
  onStepFailed?: OnStepFailedCallback;
  /** Optional callback invoked when a step is skipped. */
  onStepSkipped?: OnStepSkippedCallback;
  /** Optional callback invoked when a step begins executing. */
  onStepStarted?: OnStepStartedCallback;
  /**
   * Optional callback invoked when the backend emits a conversation_title inside
   * the Awaiting Review agent_activity event data.
   * Used by the host to name generated artifact files descriptively.
   */
  onConversationTitle?: (title: string, workflowId?: string) => void;
  /**
   * Optional callback invoked when a journeyLifecycle Thinking or Planning event fires.
   * Used by the host to broadcast a boardLoading signal to open board panels.
   */
  onJourneyThinking?: () => void;
  /**
   * Optional callback invoked when the backend blocks execution due to unmapped steps.
   * Used by the host to broadcast an executionBlocked signal to open board panels so
   * the OrbitLoader is dismissed and the blocked banner is shown.
   */
  onExecutionBlocked?: (unmappedSteps: string[], message: string) => void;
  /**
   * Optional callback invoked when IH emits an adaptive_agent_lifecycle event
   * (create/build/deploy completion). Used by the host to route build completion
   * back to the admin panel and unlock the Deploy step.
   */
  onAdaptiveAgentLifecycle?: (ev: AdaptiveAgentLifecycleEvent) => void;
  onAdaptiveAgentBlocked?: (adaptiveSteps: string[], adaptiveStepCount: number, workflowId: string, executionPayload: Record<string, unknown>, message: string) => void;
}

/** Resolved tools and metadata ready for a brain turn. */
interface TurnToolContext {
  toolSchemas: ChatTool[];
  executor: ToolExecutor;
}

// ---------------------------------------------------------------------------
// Tool preparation
// ---------------------------------------------------------------------------

/**
 * Builds a {@link ToolExecutor} from an array of resolved tools by indexing
 * their `run` handlers by name.
 *
 * @param tools - Resolved tool array (local + MCP bridged)
 * @returns Executor that dispatches by tool name
 * @throws {Error} At call time if `name` has no registered runner
 */
function buildToolExecutor(tools: ChatTool[]): ToolExecutor {
  const entries = new Map<
    string,
    {
      run: (input: unknown) => Promise<unknown>;
      parse?: (input: unknown) => unknown;
    }
  >();
  for (const tool of tools) {
    if ('run' in tool && typeof tool.run === 'function' && hasToolName(tool)) {
      const runFn = tool.run.bind(tool) as (args: unknown) => Promise<unknown>;
      const parseFn =
        'parse' in tool && typeof tool.parse === 'function'
          ? (tool.parse as (args: unknown) => unknown)
          : undefined;
      entries.set(tool.name, { run: runFn, parse: parseFn });
    }
  }
  return {
    async run(name, input) {
      const entry = entries.get(name);
      if (!entry) {
        throw new Error(`No runner registered for tool "${name}"`);
      }
      const parsed = entry.parse ? entry.parse(input) : input;
      const result = await entry.run(parsed);
      return typeof result === 'string' ? result : JSON.stringify(result);
    },
  };
}

/**
 * Prepares the tool set for a single turn: bridges MCP tools and
 * applies optional tool restrictions.
 * @internal
 */
async function prepareTurnTools(
  deps: TurnOrchestratorDeps,
  post: (msg: ChatWebviewMessage) => void,
  allowedTools?: readonly string[]
): Promise<TurnToolContext> {
  const { localTools, mcpManager } = deps;

  const resolvedTools = await resolveTurnTools(
    localTools,
    mcpManager,
    (progress) => {
      post({
        type: 'toolProgress',
        name: formatMcpToolName(progress.serverName, progress.toolName),
        progress: progress.progress,
        total: progress.total,
      });
    },
    deps.requestApproval
  );

  const tools = allowedTools
    ? applyToolRestrictions(resolvedTools, localTools, allowedTools)
    : resolvedTools;

  let executor = buildToolExecutor(tools);
  if (deps.executionWatcher) {
    executor = wrapExecutorWithWatcher(executor, deps.executionWatcher, deps.getBackendUrl);
  }

  return { toolSchemas: tools, executor };
}

// ---------------------------------------------------------------------------
// Context refresher
// ---------------------------------------------------------------------------

/** Mutable state tracker for mid-turn tool refresh. */
interface ContextRefresher {
  refreshContext: () => Promise<TurnContextRefresh | null>;
}

/**
 * Creates the `refreshContext` callback passed to `executeBrainTurn`.
 * Re-resolves tools between tool iterations.
 * @internal
 */
function createContextRefresher(
  deps: TurnOrchestratorDeps,
  post: (msg: ChatWebviewMessage) => void,
  systemPrompt: string,
  allowedTools: readonly string[] | undefined
): ContextRefresher {
  return {
    refreshContext: async (): Promise<TurnContextRefresh | null> => {
      const refreshed = await prepareTurnTools(deps, post, allowedTools);
      return {
        tools: refreshed.toolSchemas,
        system: systemPrompt,
        executor: refreshed.executor,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Main turn orchestration
// ---------------------------------------------------------------------------

/**
 * Executes a chat turn: resolves tools, creates brain ports, and runs the brain.
 *
 * Appends the user message to `session`, then streams the model turn. On failure
 * after the model port is obtained, posts `error` to the webview (and logs).
 *
 * @param deps - Orchestrator dependencies
 * @param session - Current session (mutated in place)
 * @param text - User prompt text
 * @param post - Sends messages to the chat webview
 * @param onTurnComplete - Called when the turn finishes (e.g. for persistence)
 * @param allowedTools - When provided, restricts the LLM to only these tool names
 * @param extraBodyOverride - Optional fields to merge into the request's extraBody (e.g. target_plan_version)
 * @param mode - Chat interaction mode: 'ask' for Q&A only, 'agent' (default) for full tool loop
 */
export async function executeChatTurn(
  deps: TurnOrchestratorDeps,
  session: Session,
  text: string,
  post: (msg: ChatWebviewMessage) => void,
  onTurnComplete: () => void,
  allowedTools?: readonly string[],
  signal?: AbortSignal,
  extraBodyOverride?: Record<string, unknown>,
  mode?: ChatMode
): Promise<void> {
  const isAskMode = mode === 'ask';
  const model = deps.getModel();
  const preferMock = vscode.workspace
    .getConfiguration('construct')
    .get<boolean>('askMode.useMock', false);
  const useMock = isAskMode && (preferMock || model === PLACEHOLDER_MODEL);

  let modelPort: ModelPort;
  if (useMock) {
    // ── Ask Mode mock path ────────────────────────────────────────────────
    // 1. Simulate enterprise memory retrieval using the local Method One JSON files.
    //    In production this would be a call to the Enterprise Memory service
    //    (Milvus vector search).  Here we use keyword scoring over the data/ folder.
    const dataDir = resolveAskModeDataDir();
    const emPort = new MockEnterpriseMemoryPort(dataDir);
    const retrievedChunks = await emPort.search(text, 5);

    // 2. Create the mock model port with the retrieved chunks as grounding context.
    //    The port synthesises a knowledge answer from the chunks; it NEVER emits
    //    tool events, journey lifecycle events, or EXECUTION_PAYLOAD — enforcing
    //    Ask Mode RULE #0 at the transport layer.
    modelPort = new MockAskModelPort(retrievedChunks);
  } else {
    try {
      modelPort = await deps.getModelPort(model);
    } catch (err) {
      post({ type: 'error', message: toErrorMessage(err) });
      return;
    }
  }

  const projectHash = await deps.projectStateChecker.getProjectHash();

  // Ask Mode skips the tool loop entirely — no tool resolution, no executor.
  // Control actions (empty allowedTools) also skip tools to avoid loading the full catalog.
  const isControlAction = !isAskMode && allowedTools !== undefined && allowedTools.length === 0;
  const initial =
    isAskMode || isControlAction
      ? { toolSchemas: [] as ChatTool[], executor: undefined }
      : await prepareTurnTools(deps, post, allowedTools);

  const backendUrl = await deps.getBackendUrl();
  void backendUrl; // available for future use

  // Ask Mode uses the dedicated system prompt (RULE #0: no journey/execution).
  // Control actions (agent swap, clear) send no system prompt so the backend's
  // action-intercept path is not bypassed.
  // Agent Mode uses the global instructions that include tool and journey context.
  const systemPrompt = isAskMode
    ? ASK_MODE_SYSTEM_PROMPT
    : isControlAction
      ? ''
      : buildGlobalInstructions(projectHash ?? '');
  const sink = createWebviewSink(
    post,
    onTurnComplete,
    deps.onExecutionPayloadReady,
    deps.onStepCompleted,
    deps.onConversationTitle,
    deps.onStepStarted,
    deps.onStepFailed,
    deps.onJourneyThinking,
    deps.onExecutionBlocked,
    deps.onStepSkipped,
    deps.onAdaptiveAgentLifecycle,
    deps.onAdaptiveAgentBlocked,
  );

  const refresher =
    isAskMode || isControlAction
      ? undefined
      : createContextRefresher(deps, post, systemPrompt, allowedTools);

  addMessage(session, { role: 'user', content: text });

  try {
    const content = await executeBrainTurn(
      modelPort,
      sink,
      {
        messages: session.messages,
        tools: initial.toolSchemas,
        system: systemPrompt,
        modelId: model,
        extraBody: isAskMode
          ? {
              ask_mode: true,
              conversation_id: `conv-${session.id}`,
              ...extraBodyOverride,
            }
          : isControlAction
            ? {
                // Control actions: bare minimum — no thinking, no extra fields.
                // Backend intercepts on message content alone.
                conversation_id: `conv-${session.id}`,
              }
            : {
                thinking: { type: 'enabled', budget_tokens: THINKING_BUDGET_TOKENS },
                conversation_id: `conv-${session.id}`,
                ...extraBodyOverride,
              },
      },
      isAskMode || isControlAction ? undefined : initial.executor,
      refresher?.refreshContext,
      signal
    );

    // Only persist text blocks — tool_use must never be saved to the session
    // because the next user message would lack the required tool_result,
    // causing a 400 from the API on subsequent turns.
    const sessionContent: Session['messages'][number]['content'] = content
      .filter(
        (block): block is typeof block & { type: 'text' } =>
          block.type === 'text' && block.text.length > 0
      )
      .map((block) => ({ type: 'text' as const, text: block.text }));

    if (sessionContent.length === 0) {
      sessionContent.push({ type: 'text' as const, text: '' });
    }

    session.messages.push({ role: 'assistant', content: sessionContent });
  } catch (err) {
    // Roll back the user message so the session stays in a valid
    // alternating user/assistant state for subsequent turns.
    session.messages.pop();
    console.error(TURN_FAILED_PREFIX, err);
    post({ type: 'error', message: toErrorMessage(err) });
  }
}
