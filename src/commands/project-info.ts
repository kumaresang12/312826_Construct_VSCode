/**
 * construct.showProjectInfo command — displays read-only project metadata
 * stored in Memento (workspaceState).
 * @module commands/project-info
 */

import * as vscode from 'vscode';
import { readProject } from '../project/manager';
import { VsCodeProjectRepository } from '../project/vscode-repository';

/**
 * Executes the `construct.showProjectInfo` command.
 *
 * Opens a read-only QuickPick listing all project metadata fields.
 * Users can only view — no edits are possible here.
 */
export async function showProjectInfo(workspaceState: vscode.Memento): Promise<void> {
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!workspaceFolder) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('Construct: No workspace folder open.')
    );
    return;
  }

  const repo = new VsCodeProjectRepository(workspaceFolder, workspaceState);
  const project = await readProject(repo);

  if (!project) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('Construct: No project configuration found in this workspace.')
    );
    return;
  }

  const items = [
    { label: vscode.l10n.t('Name'), description: project.name },
    { label: vscode.l10n.t('Project Hash'), description: project.projectHash ?? vscode.l10n.t('(none)') },
    { label: vscode.l10n.t('Created At'), description: project.createdAt },
    { label: vscode.l10n.t('Backend URL'), description: project.backendUrl },
    { label: vscode.l10n.t('Auxiliary Service URL'), description: project.auxiliaryServiceUrl ?? vscode.l10n.t('(not set)') },
    project.id ? { label: vscode.l10n.t('ID'), description: project.id } : null,
    project.mcpServers?.length
      ? { label: vscode.l10n.t('MCP Servers'), description: project.mcpServers.map((s) => s.name).join(', ') }
      : null,
  ].filter((item): item is { label: string; description: string } => item !== null);

  await vscode.window.showQuickPick(items, {
    placeHolder: vscode.l10n.t('Project Info (read-only)'),
    canPickMany: false,
    matchOnDescription: true,
  });
}
