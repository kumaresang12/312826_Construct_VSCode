/**
 * Generic error handling utilities.
 * @module util/errors
 */

/**
 * Extracts a human-readable message from an unknown error value.
 *
 * @param err - Caught error (Error instance, string, or other)
 * @returns A string suitable for display or logging
 */
export function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Thrown when the user declines a tool interaction (approval prompt,
 * select_tool buttons, clarify form). The brain turn loop catches this
 * to stop the tool-call loop without calling the model again.
 */
export class UserDeclinedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserDeclinedError';
  }
}
