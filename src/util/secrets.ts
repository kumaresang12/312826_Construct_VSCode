/**
 * Secret storage utilities.
 * @module util/secrets
 */

import * as vscode from "vscode";

/** Secret storage key for the Hub authentication key. */
export const HUB_KEY_SECRET = "construct.apiKey";

/**
 * Retrieves the Hub authentication key from secret storage.
 *
 * On first call, migrates any key stored in the deprecated `construct.apiKey`
 * workspace setting into secret storage and clears the setting.
 *
 * Throws if no key is configured — use the `construct.setApiKey` command to set one.
 *
 * @param secrets - VSCode secret storage instance (from `context.secrets`)
 * @returns The Hub key
 * @throws Error if no Hub key has been configured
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
  throw new Error(
    "No Construct Hub key configured. Run the \"Construct: Set API Key\" command to set your key.",
  );
}
