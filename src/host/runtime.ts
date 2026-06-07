/**
 * Shared host-side runtime helpers for project, client, and model resolution.
 * @module host/runtime
 */

import * as vscode from "vscode";
import type Anthropic from "@anthropic-ai/sdk";
import type { KeycloakAuthProvider } from "../auth/keycloakAuth";
import { readProject } from "../project/manager";
import { VsCodeProjectRepository } from "../project/vscode-repository";
import { createClient, PLACEHOLDER_MODEL } from "../transport/client";
import { getHubKey } from "../util/secrets";

/** Purpose label for chat client resolution (used in error messages). */
export const CLIENT_PURPOSE_CHAT = "chat";

/** Purpose label for MCP sampling client resolution (used in error messages). */
export const CLIENT_PURPOSE_SAMPLING = "sampling";

/** Error prefix when no workspace folder is open. */
const ERR_NO_WORKSPACE = "No workspace folder for";

/** Error prefix when no project configuration exists. */
const ERR_NO_PROJECT = "No project configuration for";

/**
 * Resolves a configured Anthropic client for the current workspace project.
 *
 * The client authenticates to the Integration Hub using the Hub key
 * (not the Anthropic API key — that lives exclusively in the Asset Marketplace).
 *
 * @param context - Extension context used for secret storage access
 * @param workspaceFolder - Current workspace folder URI
 * @param purpose - Context label used in error messages (e.g. {@link CLIENT_PURPOSE_CHAT}, {@link CLIENT_PURPOSE_SAMPLING})
 * @returns Configured Anthropic client
 * @throws Error if no workspace folder or no .construct project
 */
export async function resolveWorkspaceClient(
  context: vscode.ExtensionContext,
  workspaceFolder: vscode.Uri | undefined,
  purpose: string,
  keycloakAuth?: KeycloakAuthProvider,
): Promise<Anthropic> {
  if (!workspaceFolder) {
    throw new Error(`${ERR_NO_WORKSPACE} ${purpose}`);
  }

  const repo = new VsCodeProjectRepository(workspaceFolder, context.workspaceState);
  const project = await readProject(repo);
  if (!project) {
    throw new Error(`${ERR_NO_PROJECT} ${purpose}`);
  }

  const authMode = vscode.workspace.getConfiguration("construct").get<string>("authMode", "keycloak");

  let apiKey: string;
  if (authMode === "keycloak" && keycloakAuth) {
    // Use the IH-scoped OBO token so IH auth passes.
    // Falls back to construct token (pre-exchange) then static key as last resort.
    apiKey =
      (await keycloakAuth.getExchangedToken("integration-hub-backend-core")) ??
      (await keycloakAuth.getValidToken()) ??
      (await getHubKey(context.secrets));
  } else {
    apiKey = await getHubKey(context.secrets);
  }

  return createClient(project.backendUrl, apiKey);
}

/**
 * Returns the placeholder model name sent to the Integration Hub.
 *
 * The Hub rewrites this placeholder to the configured upstream model alias
 * before forwarding to the Asset Marketplace.
 */
export function getConfiguredModel(): string {
  return PLACEHOLDER_MODEL;
}
