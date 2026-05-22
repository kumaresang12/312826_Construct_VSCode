/**
 * Elicitation request coordinator for chat webview round-trips.
 *
 * @module services/chat/elicitation
 */

import { randomUUID } from "crypto";
import type { ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import type { ElicitationSchema } from "../../tools/types";

/** Re-export for consumers that import from this module. */
export type { ElicitationSchema } from "../../tools/types";

/** Form field values returned when the user accepts an elicitation request. */
export type ElicitationContent = Record<string, string | number | boolean | string[]>;

/** Default schema for legacy MCP servers that omit requestedSchema. */
const FALLBACK_ELICITATION_SCHEMA: ElicitationSchema = {
  type: "object",
  properties: {
    response: { type: "string", title: "Response" },
  },
};

/**
 * Tracks pending elicitation requests and resolves responses.
 */
export class ElicitationCoordinator {
  private readonly pending = new Map<string, { resolve: (result: ElicitResult) => void }>();

  /**
   * Registers a new pending elicitation and returns its request id.
   *
   * @param resolve - Promise resolver for the pending request
   * @returns UUID string for the request
   */
  register(resolve: (result: ElicitResult) => void): string {
    const requestId = randomUUID();
    this.pending.set(requestId, { resolve });
    return requestId;
  }

  /**
   * Returns whether a pending request with the given id exists.
   *
   * @param requestId - Request ID to check
   * @returns True when the request is still pending
   */
  has(requestId: string): boolean {
    return this.pending.has(requestId);
  }

  /**
   * Resolves and removes a pending request by id.
   * No-op if the request id is not found.
   *
   * @param requestId - Pending request id
   * @param action - Elicitation action selected by the user
   * @param content - Optional accepted form content (used when action is "accept")
   */
  resolve(
    requestId: string,
    action: "accept" | "decline" | "cancel",
    content?: ElicitationContent,
  ): void {
    const pending = this.pending.get(requestId);
    if (!pending) {
      return;
    }
    this.pending.delete(requestId);
    pending.resolve({
      action,
      ...(action === "accept" && content ? { content } : {}),
    });
  }

  /**
   * Cancels all pending elicitation requests by resolving them with `{ action: "cancel" }`.
   * Used when a new action (prompt, journey action) supersedes any in-flight elicitations.
   */
  cancelAll(): void {
    for (const [, entry] of this.pending) {
      entry.resolve({ action: "cancel" });
    }
    this.pending.clear();
  }

  /**
   * Returns the default elicitation schema for legacy MCP servers that omit requestedSchema.
   *
   * @returns Single-field schema with a "response" string input
   */
  static fallbackSchema(): ElicitationSchema {
    return FALLBACK_ELICITATION_SCHEMA;
  }
}
