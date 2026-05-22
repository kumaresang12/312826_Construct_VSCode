/**
 * Workflow stage discovery and retrieval via Hub MCP.
 * Extracted from turn-orchestrator to isolate Hub-specific stage logic.
 *
 * @module services/chat/workflow-stage
 */

import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { McpClientManager } from "../../mcp/client-manager";
import { getCachedStages } from "../../transport/stages";

/** MCP server name for the Integration Hub connection. */
export const HUB_SERVER_NAME = "hub";

/**
 * `_meta.workflowRole` value for tools that return the current workflow stage
 * (Hub / enterprise-memory contract; see `ToolMeta.workflowRole` in `tools/meta`).
 */
export const WORKFLOW_ROLE_GET_STAGE = "getStage" as const;

/** JSON key on get-stage tool results (`enterprise_memory` / Hub MCP). */
const WORKFLOW_STAGE_RESPONSE_KEY = "workflow_stage";

/**
 * Discovers the MCP tool name for reading workflow stage by scanning
 * the Hub's cached tools for one with `_meta.workflowRole === {@link WORKFLOW_ROLE_GET_STAGE}`.
 *
 * @param mcpManager - MCP client manager (undefined when no servers configured)
 * @returns Tool name string, or `undefined` when unavailable
 */
export function discoverStageTool(
  mcpManager: McpClientManager | undefined,
): string | undefined {
  if (!mcpManager) {
    return undefined;
  }
  const tools = mcpManager.getServerTools(HUB_SERVER_NAME);
  const meta = (t: Tool) => t._meta as Record<string, unknown> | undefined;
  return tools.find((t) => meta(t)?.workflowRole === WORKFLOW_ROLE_GET_STAGE)?.name;
}

/**
 * Extracts the workflow stage string from a raw MCP call result.
 * Expects a JSON text block with a `workflow_stage` field (Hub / enterprise-memory).
 *
 * @param result - Raw return value from `client.callTool`
 * @returns The stage string, or `undefined` when not found or not parseable
 */
export function parseStageFromMcpResult(result: unknown): string | undefined {
  if (typeof result !== "object" || result === null || !("content" in result)) {
    return undefined;
  }
  const content = (result as { content: unknown }).content;
  if (!Array.isArray(content)) {
    return undefined;
  }

  for (const block of content) {
    const text = typeof block === "object" && block !== null && "text" in block
      ? (block as { text: unknown }).text
      : undefined;
    if (typeof text !== "string") {
      continue;
    }

    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const stage = parsed[WORKFLOW_STAGE_RESPONSE_KEY];
      if (typeof stage === "string") {
        return stage;
      }
    } catch {
      // Not JSON — skip this block.
    }
  }
  return undefined;
}

/**
 * Reads the current workflow stage via the Hub MCP connection using a
 * dynamically discovered tool name. Falls back to the Hub-provided
 * default stage when unreachable or when no stage tool was discovered.
 *
 * @param mcpManager - MCP client manager (undefined when no servers configured)
 * @param projectHash - Unique project identifier for stage lookup
 * @param stageToolName - Discovered tool name from {@link discoverStageTool}
 * @returns Current workflow stage string
 * @remarks On success the Hub tool is invoked with `{ project_hash: projectHash }`.
 */
export async function readStageFromMemory(
  mcpManager: McpClientManager | undefined,
  projectHash: string,
  stageToolName: string | undefined,
): Promise<string> {
  const { defaultStage } = getCachedStages();
  if (!stageToolName) {
    return defaultStage;
  }

  const client = mcpManager?.getClient(HUB_SERVER_NAME);
  if (!client) {
    return defaultStage;
  }

  try {
    const result: unknown = await client.callTool({
      name: stageToolName,
      arguments: { project_hash: projectHash },
    });
    return parseStageFromMcpResult(result) ?? defaultStage;
  } catch {
    // Hub or enterprise-memory unavailable.
  }
  return defaultStage;
}
