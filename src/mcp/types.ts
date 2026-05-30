/**
 * MCP types: server config schema and host callback interfaces.
 * Pure domain — no VSCode imports.
 * @module mcp/types
 */

import { z } from "zod";
import type {
  CreateMessageRequest,
  CreateMessageResult,
  ElicitRequest,
  ElicitResult,
  Root,
  LoggingLevel,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";

/** Zod schema for a stdio-based MCP server (spawns a subprocess). */
const stdioServerSchema = z.object({
  name: z.string(),
  transport: z.literal("stdio"),
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
});

/** Zod schema for an HTTP-based MCP server (connects to a URL). */
const httpServerSchema = z.object({
  name: z.string(),
  transport: z.literal("http"),
  url: z.string().url(),
});

/**
 * Zod schema for MCP server configuration (stdio or HTTP transport).
 *
 * Discriminated by `transport` field. Used in `.construct` project file
 * under the `mcpServers` array.
 */
export const mcpServerConfigSchema = z.discriminatedUnion("transport", [
  stdioServerSchema,
  httpServerSchema,
]);

/** Parsed MCP server configuration (stdio or HTTP). */
export type McpServerConfig = z.infer<typeof mcpServerConfigSchema>;

/**
 * Callbacks the MCP client manager invokes on the host (extension.ts).
 * Keeps the MCP module free of VSCode API dependencies.
 */
export interface McpHostCallbacks {
  /** Handle an MCP sampling request by forwarding to the Anthropic backend. */
  onSampling: (
    request: CreateMessageRequest["params"],
  ) => Promise<CreateMessageResult>;
  /** Handle an MCP elicitation request by prompting the user. */
  onElicitation: (request: ElicitRequest["params"]) => Promise<ElicitResult>;
  /** Return the current workspace roots. */
  getRoots: () => Root[];
  /** Forward a log message from an MCP server. */
  onLog: (serverName: string, level: LoggingLevel, data: unknown) => void;
  /**
   * Called when an MCP server's tool list changes via notification.
   * Tools are also refreshed at the start of each turn by the tool resolver.
   */
  onToolsChanged: () => void;
  /** Called when a custom tool-action notification arrives from a server. */
  onToolAction: (method: string, params: Record<string, unknown>) => void;
}

/** Progress payload emitted during MCP tool execution. */
export interface McpToolProgress {
  readonly serverName: string;
  readonly toolName: string;
  readonly progress: number;
  readonly total?: number;
}

/**
 * An MCP server and its discovered tools.
 *
 * Returned by the client manager when querying connected servers.
 * Tools are refreshed when the server sends a tool list changed notification.
 */
export interface ConnectedServer {
  readonly name: string;
  readonly tools: Tool[];
}
