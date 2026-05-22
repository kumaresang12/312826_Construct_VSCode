/**
 * Chat session lifecycle — create sessions and append messages.
 * @module chat/session
 */

import { randomUUID } from "crypto";
import type { Session, MessageParam } from "./types";

/**
 * Creates a new chat session with a cryptographically random ID
 * and an empty message history.
 *
 * @returns A new session ready for message appends
 */
export function createSession(): Session {
  return { id: randomUUID(), messages: [] };
}

/**
 * Appends a user or assistant message to the session history.
 *
 * @param session - Target session (mutated in place)
 * @param message - The message to append
 */
export function addMessage(session: Session, message: MessageParam): void {
  session.messages.push(message);
}
