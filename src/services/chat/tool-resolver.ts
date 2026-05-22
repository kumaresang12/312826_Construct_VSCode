/**
 * Resolves local + MCP tools for a chat turn.
 *
 * Handles MCP bridging while leaving workflow policy decisions to Integration Hub.
 * @module services/chat/tool-resolver
 */

import type { ChatTool } from "../../chat/types";
import type { McpClientManager } from "../../mcp/client-manager";
import type { McpToolProgress } from "../../mcp/types";
import { bridgeAllTools } from "../../mcp/tool-bridge";
import type { RequestApproval } from "../../tools/types";

/**
 * Re-fetches MCP tools from all connected servers, then merges local
 * tools with the freshly discovered MCP tools.
 *
 * @param localTools - Static local tool catalog (including workflow and project-lifecycle tools)
 * @param mcpManager - Optional MCP manager for bridged tools
 * @param onProgress - Optional progress callback for bridged MCP tools
 * @param requestApproval - Optional callback to gate MCP tools with `_meta.requiresApproval`
 * @returns Tool array for a single chat turn
 */
export async function resolveTurnTools(
  localTools: ChatTool[],
  mcpManager: McpClientManager | undefined,
  onProgress?: (progress: McpToolProgress) => void,
  requestApproval?: RequestApproval,
): Promise<ChatTool[]> {
  if (!mcpManager) {
    return localTools;
  }

  await mcpManager.refreshAllTools();

  const bridged = mcpManager.getAllTools().flatMap(({ serverName, tool }) => {
    const client = mcpManager.getClient(serverName);
    if (!client) {
      return [];
    }
    return bridgeAllTools(client, serverName, [tool], onProgress, requestApproval);
  });

  return [...localTools, ...bridged];
}
