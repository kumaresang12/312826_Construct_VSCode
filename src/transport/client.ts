/**
 * Anthropic SDK client factory.
 *
 * Thin wrapper around `@anthropic-ai/sdk` that creates a configured client
 * instance from project-level settings. The SDK handles SSE streaming,
 * event parsing, and transport concerns; Construct runs the tool loop in `brain/turn`.
 *
 * The Anthropic SDK is used purely for its wire format — the `apiKey` is the
 * Hub authentication key, **not** the Anthropic API key.  Model selection is
 * handled by the Asset Marketplace; Construct always sends `PLACEHOLDER_MODEL`.
 *
 * @module transport/client
 */

import Anthropic from '@anthropic-ai/sdk';

/**
 * Placeholder model name sent by Construct. The Integration Hub rewrites this
 * to the configured upstream alias before forwarding to the Asset Marketplace.
 */
export const PLACEHOLDER_MODEL = 'integration-hub';

/**
 * Creates a configured Anthropic-compatible client for Hub communication.
 *
 * The client handles streaming transport/event parsing. Tool-loop orchestration
 * is handled by Construct (`executeBrainTurn`) and policy is injected by Integration Hub.
 *
 * @param baseURL - Backend API URL from the project's `.construct` file
 * @param apiKey - Hub authentication key from VSCode secret storage
 * @returns A ready-to-use Anthropic client instance
 */
export function createClient(baseURL: string, apiKey: string): Anthropic {
  return new Anthropic({ baseURL, apiKey, defaultHeaders: { 'tenant-id': 'ihtenant1' } });
}
