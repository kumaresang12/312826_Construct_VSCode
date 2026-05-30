/**
 * Shared tool callback types used across catalog, journey tools, and brain workflow.
 * Extracted to break circular dependencies (catalog <-> journey).
 *
 * @module tools/types
 */

import type { ElicitResult } from "@modelcontextprotocol/sdk/types.js";

export type { RequestApproval } from "../brain/ports";

import type { ElicitationSchema } from "../../shared/elicitation";
export type { ElicitationSchema };

/**
 * Parameters for elicitation requests.
 * requestedSchema is optional; the callee uses a default when omitted.
 */
export interface ElicitationRequestParams {
  message: string;
  requestedSchema?: ElicitationSchema;
  variant?: "form" | "buttons";
}

/**
 * User response from an elicitation form.
 * Re-exports MCP SDK ElicitResult as the canonical type.
 */
export type ElicitationResponse = ElicitResult;

/** Async callback that shows an elicitation form and returns the user's response. */
export type RequestElicitation = (
  params: ElicitationRequestParams,
) => Promise<ElicitationResponse>;
