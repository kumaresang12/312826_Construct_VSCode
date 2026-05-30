/**
 * Hub-specific configuration and tool wiring.
 * Extracted from turn-orchestrator to isolate Hub integration details.
 *
 * @module services/chat/hub-config
 */

import type { ChatTool } from "../../chat/types";
import type { ToolExecutor } from "../../brain/ports";
import type { ExecutionWatcher } from "../execution-watcher";
import { collectToolNames, hasToolName } from "./utils";
import { HUB_SERVER_NAME } from "./workflow-stage";

/** Namespaced MCP tool name for `run_journey_agent` from the Hub. */
export const RUN_JOURNEY_AGENT_TOOL = `mcp__${HUB_SERVER_NAME}__run_journey_agent`;

/**
 * Filters tools to only those whose names appear in `allowedTools`.
 * When local tools in `allowedTools` are missing from the resolved set
 * (e.g. because MCP bridging dropped them), they are re-added.
 *
 * @param resolvedTools - Full resolved tool set (local + MCP bridged)
 * @param localTools - Local-only tool definitions for gap-filling
 * @param allowedTools - Whitelist of tool names to keep
 * @returns Filtered tool array
 */
export function applyToolRestrictions(
  resolvedTools: ChatTool[],
  localTools: ChatTool[],
  allowedTools: readonly string[],
): ChatTool[] {
  const resolvedNames = collectToolNames(resolvedTools);
  const missing = localTools.filter(
    (t) => hasToolName(t) && allowedTools.includes(t.name) && !resolvedNames.has(t.name)
  );
  return [
    ...resolvedTools.filter((t) => !hasToolName(t) || allowedTools.includes(t.name)),
    ...missing,
  ];
}

/**
 * Wraps an executor so that `run_journey_agent` results automatically
 * start polling for execution progress via the {@link ExecutionWatcher}.
 *
 * @param executor - Base tool executor to wrap
 * @param watcher - Execution watcher for progress polling
 * @param getBackendUrl - Async accessor for the Hub's base URL
 * @returns Decorated executor that triggers watcher on journey agent runs
 */
export function wrapExecutorWithWatcher(
  executor: ToolExecutor,
  watcher: ExecutionWatcher,
  getBackendUrl: () => Promise<string | undefined>,
): ToolExecutor {
  return {
    async run(name, input) {
      const result = await executor.run(name, input);
      if (name === RUN_JOURNEY_AGENT_TOOL) {
        try {
          const parsed = JSON.parse(result) as Record<string, unknown>;
          const executionId = parsed.execution_id;
          const journeyName = parsed.journey_name;
          const statusPath = parsed.status_url;
          if (
            typeof executionId === "string" &&
            typeof journeyName === "string" &&
            typeof statusPath === "string"
          ) {
            const backendUrl = await getBackendUrl();
            if (backendUrl) {
              watcher.startWatching(`${backendUrl}${statusPath}`, executionId, journeyName);
            }
          }
        } catch {
          // Result wasn't parseable JSON — skip watcher start.
        }
      }
      return result;
    },
  };
}
