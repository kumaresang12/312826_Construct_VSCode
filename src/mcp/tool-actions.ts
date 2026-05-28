/**
 * Tool action registry for custom MCP notifications emitted after proxied calls.
 *
 * Providers register notification methods (e.g. `notifications/project_saved`)
 * with the Hub, which emits them after a successful proxied tool call.
 * Construct registers handlers here so the MCP client manager can dispatch them.
 *
 * @module mcp/tool-actions
 */

import { z } from "zod";

/** Async handler invoked when a tool-action notification arrives. */
export type ToolActionHandler = (
  params: Record<string, unknown>,
) => Promise<void>;

/**
 * Creates a zod schema for matching a specific JSON-RPC notification method.
 *
 * @param method - The notification method name to match (e.g. `notifications/project_saved`)
 * @returns A zod object schema that validates `{ method, params? }` for that method
 */
export function toolActionSchema(method: string) {
  return z.object({
    method: z.literal(method),
    params: z.record(z.string(), z.unknown()).optional(),
  });
}

/**
 * Registry mapping custom MCP notification methods to their handlers.
 *
 * Used by {@link McpClientManager} to dispatch tool-action notifications
 * received from connected MCP servers.
 */
export class ToolActionRegistry {
  private readonly handlers = new Map<string, ToolActionHandler>();

  /** Registers a handler for a given notification method. */
  register(method: string, handler: ToolActionHandler): void {
    this.handlers.set(method, handler);
  }

  /** Returns all registered notification method names. */
  methods(): string[] {
    return [...this.handlers.keys()];
  }

  /** Returns the handler for a method, or `undefined` if none is registered. */
  get(method: string): ToolActionHandler | undefined {
    return this.handlers.get(method);
  }
}
