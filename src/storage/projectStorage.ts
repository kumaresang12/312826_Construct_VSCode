import * as vscode from 'vscode';

export interface ProjectMeta {
  schemaVersion?: number;
  projectId: string;
  name?: string;
  createdAt?: string;
  projectHash?: string;
  backendUrl?: string;
  auxiliaryServiceUrl?: string;
  [key: string]: unknown;
}

/**
 * globalState key for a given workspace folder URI.
 * Using globalState (not workspaceState) means the metadata written in the
 * Home-panel window survives when VS Code opens the project in a new window.
 */
function storeKey(folderUri: vscode.Uri): string {
  return `construct.projectMeta.${folderUri.toString()}`;
}

/**
 * Returns the workspace folder URI for the currently open workspace, or
 * undefined if no folder is open.
 */
function currentFolderUri(): vscode.Uri | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri;
}

/**
 * Read the authoritative project metadata.
 * Pass an explicit folderUri when reading from a different window (e.g. the
 * Home panel writing metadata for a folder it is about to open).
 */
export function getProjectMeta(
  context: vscode.ExtensionContext,
  folderUri?: vscode.Uri
): ProjectMeta | undefined {
  const uri = folderUri ?? currentFolderUri();
  if (!uri) { return undefined; }
  return context.globalState.get<ProjectMeta>(storeKey(uri));
}

/**
 * Write the authoritative project metadata.
 * Pass an explicit folderUri when the target folder is not yet the open
 * workspace (e.g. writing from the Home panel before openFolder).
 */
export async function setProjectMeta(
  context: vscode.ExtensionContext,
  meta: ProjectMeta,
  folderUri?: vscode.Uri
): Promise<void> {
  const uri = folderUri ?? currentFolderUri();
  if (!uri) { return; }
  await context.globalState.update(storeKey(uri), meta);
}

/**
 * Returns the effective project config, applying workspace-settings overrides
 * (construct.backendUrl / construct.auxiliaryServiceUrl) on top of the
 * authoritative metadata stored in globalState.
 */
export function getEffectiveConfig(
  context: vscode.ExtensionContext,
  folderUri?: vscode.Uri
): ProjectMeta | undefined {
  const meta = getProjectMeta(context, folderUri);
  if (!meta) { return undefined; }

  const config = vscode.workspace.getConfiguration('construct');
  const backendUrlOverride = config.get<string>('backendUrl');
  const aslUrlOverride = config.get<string>('auxiliaryServiceUrl');

  return {
    ...meta,
    ...(backendUrlOverride ? { backendUrl: backendUrlOverride } : {}),
    ...(aslUrlOverride ? { auxiliaryServiceUrl: aslUrlOverride } : {}),
  };
}
