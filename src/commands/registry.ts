/**
 * Command registry for the Construct extension.
 * @module commands/registry
 */

import * as vscode from 'vscode';
import type { KeycloakAuthProvider } from '../auth/keycloakAuth';
import type { JourneyActionMeta } from '../journey/types';
import { HUB_KEY_SECRET } from '../util/secrets';
import type { BoardEditorProvider } from '../views/board/provider';
import type { ChatViewProvider } from '../views/chat/view-provider';
import type { ExtensionsViewProvider } from '../views/extensions/provider';
import { createHomePanel } from '../views/home/provider';
import { editProjectSettings } from './project-settings';
import { showProjectInfo } from './project-info';
import { CANCEL_TURN_CMD, OPEN_EXTENSIONS_FOR_STEP_CMD, SEND_JOURNEY_ACTION_CMD } from './ids';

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
  keycloakAuth: KeycloakAuthProvider,
  boardEditorProvider: BoardEditorProvider
): void {
  const extensionUri = context.extensionUri;

  context.subscriptions.push(
    vscode.commands.registerCommand('construct.createProject', async () => {
      await vscode.commands.executeCommand('construct.home.open');
    }),

    vscode.commands.registerCommand('construct.home.open', () => {
      createHomePanel(extensionUri, context.globalState).reveal();
    }),

    vscode.commands.registerCommand('construct.extensions.open', () => {
      extensionsViewProvider.clearStepContext();
      void vscode.commands.executeCommand('construct.extensions.focus');
    }),

    vscode.commands.registerCommand(
      OPEN_EXTENSIONS_FOR_STEP_CMD,
      (nodeId: string, label: string, journeyUri: vscode.Uri) => {
        extensionsViewProvider.setStepContext(nodeId, label, journeyUri);
        void vscode.commands.executeCommand('construct.extensions.focus');
      }
    ),

    vscode.commands.registerCommand('construct.chat.open', () => {
      chatViewProvider.createOrShow();
    }),

    vscode.commands.registerCommand('construct.chat.newChat', () => {
      chatViewProvider.newSession();
    }),

    vscode.commands.registerCommand('construct.chat.switchSession', () => {
      void chatViewProvider.showSessionPicker();
    }),

    vscode.commands.registerCommand(
      SEND_JOURNEY_ACTION_CMD,
      async (meta: JourneyActionMeta, prompt: string, attachment?: import('../views/chat/chat-message-handler').ChatFileAttachment) => {
        chatViewProvider.reveal();
        await chatViewProvider.submitJourneyAction(meta, prompt, undefined, attachment);
      }
    ),

    vscode.commands.registerCommand('construct.setApiKey', async () => {
      const value = await vscode.window.showInputBox({
        password: true,
        prompt: vscode.l10n.t('Enter your Hub key'),
        placeHolder: 'hub-...',
      });
      if (value !== undefined && value.trim()) {
        await context.secrets.store(HUB_KEY_SECRET, value.trim());
        vscode.window.showInformationMessage(vscode.l10n.t('Hub key saved.'));
      }
    }),

    vscode.commands.registerCommand('construct.setFeatureFlags', async () => {
      vscode.window.showInformationMessage(vscode.l10n.t('No feature flags to configure.'));
    }),

    vscode.commands.registerCommand('construct.signIn', () => {
      void keycloakAuth.login().catch((err: Error) => {
        void vscode.window.showErrorMessage(vscode.l10n.t('Construct: Sign in failed — {0}', err.message));
      });
    }),

    vscode.commands.registerCommand('construct.signOut', () => {
      void chatViewProvider.signOut();
    }),

    vscode.commands.registerCommand('construct.resetClientBinding', () => {
      void chatViewProvider.resetClientBinding();
    }),

    vscode.commands.registerCommand(CANCEL_TURN_CMD, () => {
      chatViewProvider.cancelTurn();
      // Keep the board button in sync when cancel is triggered from the chat.
      boardEditorProvider.broadcastExecutionState('paused');
    }),

    vscode.commands.registerCommand('construct.editProjectSettings', () => {
      void editProjectSettings(context.workspaceState);
    }),

    vscode.commands.registerCommand('construct.showProjectInfo', () => {
      void showProjectInfo(context.workspaceState);
    }),
  );
}
