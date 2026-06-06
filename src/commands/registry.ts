/**
 * Command registry for the Construct extension.
 * @module commands/registry
 */

import * as vscode from 'vscode';
import type { KeycloakAuthProvider } from '../auth/keycloakAuth';
import type { JourneyActionMeta } from '../journey/types';
import { HUB_KEY_SECRET } from '../util/secrets';
import type { ChatViewProvider } from '../views/chat/view-provider';
import type { ExtensionsViewProvider } from '../views/extensions/provider';
import { createHomePanel } from '../views/home/provider';
import { OPEN_EXTENSIONS_FOR_STEP_CMD, SEND_JOURNEY_ACTION_CMD } from './ids';
import { getEffectiveConfig, getProjectMeta, setProjectMeta, type ProjectMeta } from '../storage/projectStorage';
import { configureAslFetch } from '../transport/asl-fetch';

/**
 * Registers all extension commands.
 *
 * Commands: createProject, home.open, extensions.open, chat.open, chat.newChat,
 * chat.switchSession, chat.sendJourneyAction, setApiKey, setFeatureFlags.
 *
 * @param context - Extension context for subscriptions and secrets
 * @param chatViewProvider - Chat view provider for chat.open, journey actions, and elicitation
 * @param extensionsViewProvider - Extensions view provider for step-context agent selection
 */
export function registerCommands(
  context: vscode.ExtensionContext,
  chatViewProvider: ChatViewProvider,
  extensionsViewProvider: ExtensionsViewProvider,
  keycloakAuth: KeycloakAuthProvider
): void {
  const extensionUri = context.extensionUri;

  const subs: vscode.Disposable[] = [];
  subs.push(vscode.commands.registerCommand('construct.createProject', async () => {
    await vscode.commands.executeCommand('construct.home.open');
  }));

  subs.push(vscode.commands.registerCommand('construct.home.open', () => {
    createHomePanel(extensionUri, context.globalState, context).reveal();
  }));

  subs.push(vscode.commands.registerCommand('construct.extensions.open', () => {
    extensionsViewProvider.clearStepContext();
    void vscode.commands.executeCommand('construct.extensions.focus');
  }));

  subs.push(vscode.commands.registerCommand(
    OPEN_EXTENSIONS_FOR_STEP_CMD,
    (nodeId: string, label: string, journeyUri: vscode.Uri) => {
      extensionsViewProvider.setStepContext(nodeId, label, journeyUri);
      void vscode.commands.executeCommand('construct.extensions.focus');
    }
  ));

  subs.push(vscode.commands.registerCommand('construct.chat.open', () => {
    chatViewProvider.createOrShow();
  }));

  subs.push(vscode.commands.registerCommand('construct.chat.newChat', () => {
    chatViewProvider.newSession();
  }));

  subs.push(vscode.commands.registerCommand('construct.chat.switchSession', () => {
    void chatViewProvider.showSessionPicker();
  }));

  subs.push(vscode.commands.registerCommand(
    SEND_JOURNEY_ACTION_CMD,
    async (meta: JourneyActionMeta, prompt: string, attachment?: import('../views/chat/chat-message-handler').ChatFileAttachment) => {
      chatViewProvider.reveal();
      await chatViewProvider.submitJourneyAction(meta, prompt, undefined, attachment);
    }
  ));

  subs.push(vscode.commands.registerCommand('construct.setApiKey', async () => {
    const value = await vscode.window.showInputBox({
      password: true,
      prompt: vscode.l10n.t('Enter your Hub key'),
      placeHolder: 'hub-...',
    });
    if (value !== undefined && value.trim()) {
      await context.secrets.store(HUB_KEY_SECRET, value.trim());
      vscode.window.showInformationMessage(vscode.l10n.t('Hub key saved.'));
    }
  }));

  subs.push(vscode.commands.registerCommand('construct.setFeatureFlags', async () => {
    vscode.window.showInformationMessage(vscode.l10n.t('No feature flags to configure.'));
  }));

  subs.push(vscode.commands.registerCommand('construct.signIn', () => {
    void keycloakAuth.login().catch((err: Error) => {
      void vscode.window.showErrorMessage(vscode.l10n.t('Construct: Sign in failed — {0}', err.message));
    });
  }));

  subs.push(vscode.commands.registerCommand('construct.signOut', () => {
    void chatViewProvider.signOut();
  }));

  subs.push(vscode.commands.registerCommand('construct.resetClientBinding', () => {
    void chatViewProvider.resetClientBinding();
  }));

  // Show project info (read-only)
  subs.push(vscode.commands.registerCommand('construct.showProjectInfo', async () => {
    const folderUri = vscode.workspace.workspaceFolders?.[0]?.uri;
    const effective = getEffectiveConfig(context, folderUri);
    if (!effective) {
      void vscode.window.showInformationMessage(vscode.l10n.t('No project metadata found for this workspace.'));
      return;
    }
    const doc = await vscode.workspace.openTextDocument({ content: JSON.stringify(effective, null, 2), language: 'json' });
    await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: false });
  }));

  // Edit project settings — writes to authoritative globalState storage
  subs.push(vscode.commands.registerCommand('construct.editProjectSettings', async () => {
    const folderUri = vscode.workspace.workspaceFolders?.[0]?.uri;
    const current = getProjectMeta(context, folderUri);
    const items: vscode.QuickPickItem[] = [
      { label: 'backendUrl', description: current?.backendUrl ?? '(not set)' },
      { label: 'auxiliaryServiceUrl', description: current?.auxiliaryServiceUrl ?? '(not set)' },
    ];
    const choice = await vscode.window.showQuickPick(items, { placeHolder: 'Select a setting to edit' });
    if (!choice) return;

    const currentValue = choice.label === 'backendUrl' ? current?.backendUrl : current?.auxiliaryServiceUrl;
    const newValue = await vscode.window.showInputBox({
      prompt: `Edit ${choice.label}`,
      value: currentValue ?? '',
      placeHolder: 'https://...',
    });
    if (newValue === undefined) return;

    const meta: ProjectMeta = current ? { ...current } : { projectId: '' };
    if (choice.label === 'backendUrl') {
      meta.backendUrl = newValue;
    } else {
      meta.auxiliaryServiceUrl = newValue;
      // Update the live auth provider and asl-fetch immediately so sign-in
      // works without requiring a window reload.
      keycloakAuth.setAslUrl(newValue);
      configureAslFetch(keycloakAuth);
    }
    await setProjectMeta(context, meta, folderUri);
    void vscode.window.showInformationMessage(vscode.l10n.t('Construct: {0} updated.', choice.label));
  }));

  context.subscriptions.push(...subs);
}
