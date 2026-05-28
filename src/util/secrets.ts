/**
 * Secret storage utilities.
 * @module util/secrets
 */

import * as vscode from "vscode";

/** Secret storage key for the Hub authentication key. */
export const HUB_KEY_SECRET = "construct.apiKey";

const DEFAULT_HUB_KEY = "riai-dev-key-2026-c9d5a3f7";

/**
 * Retrieves the Hub authentication key from secret storage.
 *
 * On first call, migrates any key stored in the deprecated `construct.apiKey`
 * workspace setting into secret storage and clears the setting.
 *
 * Falls back to {@link DEFAULT_HUB_KEY} when no key is configured.
 *
 * @param secrets - VSCode secret storage instance (from `context.secrets`)
 * @returns The Hub key
 */
export async function getHubKey(
  secrets: vscode.SecretStorage,
): Promise<string> {
  const value = await secrets.get(HUB_KEY_SECRET);
  if (value) {
    return value;
  }
  const fromSettings =
    vscode.workspace.getConfiguration("construct").get<string>("apiKey") ?? "";
  if (fromSettings.trim()) {
    await secrets.store(HUB_KEY_SECRET, fromSettings);
    await vscode.workspace
      .getConfiguration("construct")
      .update("apiKey", undefined, vscode.ConfigurationTarget.Global);
    return fromSettings;
  }
  return DEFAULT_HUB_KEY;
}
