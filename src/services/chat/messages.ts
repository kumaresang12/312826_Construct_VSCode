/**
 * Extension-to-webview message protocol for the chat panel.
 *
 * Re-exports the canonical definition from shared/ so existing
 * imports from services/chat/messages continue to resolve.
 *
 * @module services/chat/messages
 */

export type { ChatWebviewMessage } from '../../../shared/chat-protocol';
