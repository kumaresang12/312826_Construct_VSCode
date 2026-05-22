/**
 * Bridges MCP tools to Anthropic betaZodTool format for toolRunner.
 * Handles content serialization, error mapping, and progress callbacks.
 *
 * @module mcp/tool-bridge
 */

import { z } from "zod";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import type { McpToolProgress } from "./types";
import type { RequestApproval } from "../tools/types";
import { formatMcpToolName } from "./util";

/** Callback invoked with progress updates during MCP tool execution. */
type ProgressCallback = (progress: McpToolProgress) => void;

/** Progress value indicating indeterminate (unknown total) progress. */
const INDETERMINATE_PROGRESS = -1;

/** Error message when a task stream ends without a result. */
const TASK_STREAM_NO_RESULT = "Task stream ended without result";
/** Error message used when task stream emits an error without details. */
const TASK_FAILED = "Task failed";

type McpToolResultLike = {
  content: CallToolResult["content"];
  isError?: boolean;
};

/**
 * Serializes MCP content blocks into a plain-text string for the LLM.
 * Handles text, images, audio, and resources by converting them to
 * a text representation or placeholder.
 *
 * @internal
 * @param content - MCP tool result content array
 * @returns Concatenated text representation
 */
function serializeContent(content: CallToolResult["content"]): string {
  return content
    .map((block) => {
      switch (block.type) {
        case "text":
          return block.text;
        case "image":
          return `[image: ${block.mimeType}]`;
        case "audio":
          return `[audio: ${block.mimeType}]`;
        case "resource":
          return "text" in block.resource
            ? block.resource.text
            : `[blob: ${block.resource.uri}]`;
        case "resource_link":
          return `[resource: ${block.uri}]`;
        default:
          return `[unknown: ${(block as { type: string }).type}]`;
      }
    })
    .join("\n");
}

/**
 * Returns true if the MCP tool declares that task-based execution is required.
 *
 * @internal
 * @param tool - MCP tool descriptor
 * @returns True when tool.execution.taskSupport === "required"
 */
function isTaskRequired(tool: Tool): boolean {
  return tool.execution?.taskSupport === "required";
}

/**
 * Builds onprogress request options when a progress callback is provided.
 *
 * @internal
 * @param serverName - Server name for progress payload
 * @param toolName - Tool name for progress payload
 * @param onProgress - Optional callback; if absent, returns undefined
 * @returns Options object compatible with MCP client callTool/callToolStream
 */
function makeProgressOptions(
  serverName: string,
  toolName: string,
  onProgress?: ProgressCallback,
): { onprogress: (p: { progress: number; total?: number }) => void } | undefined {
  if (!onProgress) {
    return undefined;
  }
  return {
    onprogress: (p) => {
      onProgress({
        serverName,
        toolName,
        progress: p.progress,
        total: p.total,
      });
    },
  };
}

/**
 * Type guard for MCP tool result shape (content array, optional isError).
 *
 * @internal
 */
function isMcpToolResultLike(value: unknown): value is McpToolResultLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "content" in value &&
    Array.isArray((value as { content?: unknown }).content)
  );
}

/**
 * Extracts and validates a tool result; throws on error responses.
 *
 * @internal
 * @param result - Raw MCP call result
 * @returns Serialized content string
 * @throws {ToolError} When result has isError: true
 */
function unwrapResult(result: unknown): string {
  if (isMcpToolResultLike(result)) {
    if (result.isError) {
      throw new ToolError(serializeContent(result.content));
    }
    return serializeContent(result.content);
  }
  // Fallback for non-standard results
  return JSON.stringify(result);
}

/**
 * Invokes an MCP tool via the experimental task-streaming API.
 *
 * @internal
 * @param mcpClient - Connected MCP client
 * @param tool - MCP tool descriptor
 * @param input - Tool input arguments
 * @param serverName - Server name for progress callbacks
 * @param onProgress - Optional progress callback
 * @returns Serialized tool result
 * @throws {ToolError} On task failure or stream end without result
 */
async function callToolWithTasks(
  mcpClient: Client,
  tool: Tool,
  input: Record<string, unknown>,
  serverName: string,
  onProgress?: ProgressCallback,
): Promise<string> {
  const stream = mcpClient.experimental.tasks.callToolStream(
    { name: tool.name, arguments: input },
    undefined,
    makeProgressOptions(serverName, tool.name, onProgress),
  );

  for await (const message of stream) {
    switch (message.type) {
      case "taskCreated":
      case "taskStatus":
        if (message.task.statusMessage && onProgress) {
          onProgress({
            serverName,
            toolName: tool.name,
            progress: INDETERMINATE_PROGRESS,
            total: undefined,
          });
        }
        break;

      case "result":
        return unwrapResult(message.result);

      case "error":
        throw new ToolError(message.error.message ?? TASK_FAILED);
    }
  }

  throw new ToolError(TASK_STREAM_NO_RESULT);
}

/**
 * Invokes an MCP tool with a direct (non-task) call.
 *
 * @internal
 * @param mcpClient - Connected MCP client
 * @param tool - MCP tool descriptor
 * @param input - Tool input arguments
 * @param serverName - Server name for progress callbacks
 * @param onProgress - Optional progress callback
 * @returns Serialized tool result
 * @throws {ToolError} When result has isError: true
 */
async function callToolDirect(
  mcpClient: Client,
  tool: Tool,
  input: Record<string, unknown>,
  serverName: string,
  onProgress?: ProgressCallback,
): Promise<string> {
  const result = await mcpClient.callTool(
    { name: tool.name, arguments: input },
    undefined,
    makeProgressOptions(serverName, tool.name, onProgress),
  );
  return unwrapResult(result);
}

/** Returns true when the MCP tool's `_meta` declares that user approval is required. */
function needsApproval(tool: Tool): boolean {
  const meta = tool._meta as Record<string, unknown> | undefined;
  return meta?.requiresApproval === true;
}

/**
 * Converts a single MCP tool into an Anthropic `BetaRunnableTool` wrapper.
 *
 * The tool name is namespaced as `mcp__{serverName}__{toolName}` to avoid
 * collisions with local tools. Input validation is deferred to the MCP server
 * (the wrapper uses `z.object({}).passthrough()`).
 *
 * @param mcpClient - Connected MCP client for the server
 * @param serverName - Server name used for namespacing
 * @param tool - MCP tool descriptor
 * @param onProgress - Optional callback for execution progress updates
 * @param requestApproval - Optional callback to gate tools with `_meta.requiresApproval`
 * @returns A BetaRunnableTool wrapper that delegates to the MCP server
 */
export function bridgeMcpTool(
  mcpClient: Client,
  serverName: string,
  tool: Tool,
  onProgress?: ProgressCallback,
  requestApproval?: RequestApproval,
): BetaRunnableTool<Record<string, unknown>> {
  const useTask = isTaskRequired(tool);
  const requiresApproval = needsApproval(tool);

  // We use a passthrough schema because we don't want to re-validate
  // against the MCP JSON schema here. We let the MCP server handle validation.
  const inputSchema = z.object({}).passthrough();

  const bridged = betaZodTool({
    name: formatMcpToolName(serverName, tool.name),
    description: tool.description ?? "",
    inputSchema,
    run: async (input) => {
      if (requiresApproval && requestApproval) {
        await requestApproval(`Allow "${tool.name.replace(/_/g, ' ')}"?`);
      }

      if (useTask) {
        return callToolWithTasks(
          mcpClient,
          tool,
          input,
          serverName,
          onProgress,
        );
      }
      return callToolDirect(
        mcpClient,
        tool,
        input,
        serverName,
        onProgress,
      );
    },
  });

  if (tool.inputSchema) {
    Object.assign(bridged, { input_schema: tool.inputSchema });
  }

  if (tool._meta) {
    return Object.assign(bridged, { _meta: tool._meta });
  }
  return bridged;
}

/**
 * Converts all MCP tools from a server into `BetaRunnableTool` wrappers.
 *
 * @param mcpClient - Connected MCP client for the server
 * @param serverName - Server name used for namespacing
 * @param tools - Array of MCP tool descriptors
 * @param onProgress - Optional callback for execution progress updates
 * @param requestApproval - Optional callback to gate tools with `_meta.requiresApproval`
 * @returns Array of bridged tools ready for the Anthropic toolRunner
 */
export function bridgeAllTools(
  mcpClient: Client,
  serverName: string,
  tools: Tool[],
  onProgress?: ProgressCallback,
  requestApproval?: RequestApproval,
): BetaRunnableTool<Record<string, unknown>>[] {
  return tools.map((tool) =>
    bridgeMcpTool(mcpClient, serverName, tool, onProgress, requestApproval),
  );
}
