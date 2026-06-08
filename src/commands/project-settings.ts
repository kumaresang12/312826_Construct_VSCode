/**
 * construct.editProjectSettings command — lets users update mutable project
 * settings (backendUrl, auxiliaryServiceUrl, mcpServers) stored in Memento.
 * @module commands/project-settings
 */

import * as vscode from 'vscode';
import { readProject } from '../project/manager';
import { VsCodeProjectRepository } from '../project/vscode-repository';

/**
 * Registers and executes the `construct.editProjectSettings` command.
 *
 * Opens a multi-step QuickPick that lets users edit `backendUrl` and
 * `auxiliaryServiceUrl`. Changes are written back to `workspaceState`.
 */
export async function editProjectSettings(workspaceState: vscode.Memento): Promise<void> {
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

  type EditableField = { label: string; key: 'backendUrl' | 'auxiliaryServiceUrl'; current: string };

  const fields: EditableField[] = [
    {
      label: vscode.l10n.t('Backend URL'),
      key: 'backendUrl',
      current: project.backendUrl,
    },
    {
      label: vscode.l10n.t('Auxiliary Services URL'),
      key: 'auxiliaryServiceUrl',
      current: project.auxiliaryServiceUrl ?? '',
    },
  ];

  const picked = await vscode.window.showQuickPick(
    fields.map((f) => ({
      label: f.label,
      description: f.current || vscode.l10n.t('(not set)'),
      field: f,
    })),
    { placeHolder: vscode.l10n.t('Select a setting to edit') }
  );

  if (!picked) {
    return;
  }

  const { field } = picked;

  const newValue = await vscode.window.showInputBox({
    title: vscode.l10n.t('Edit {0}', field.label),
    value: field.current,
    prompt: vscode.l10n.t('Enter a valid URL'),
    validateInput: (value) => {
      if (!value.trim()) {
        if (field.key === 'backendUrl') {
          return vscode.l10n.t('Backend URL cannot be empty');
        }
        if (field.key === 'auxiliaryServiceUrl') {
          return vscode.l10n.t('Auxiliary Service URL cannot be empty');
        }
      }
      try {
        new URL(value.trim());
      } catch {
        return vscode.l10n.t('Must be a valid URL');
      }
      return undefined;
    },
  });

  if (newValue === undefined) {
    // User cancelled.
    return;
  }

  const updated = {
    ...project,
    [field.key]: newValue.trim(),
  };

  await repo.writeConfig(updated);
  void vscode.window.showInformationMessage(
    vscode.l10n.t('Construct: Project settings updated. Reload the window to apply changes.')
  );
}
