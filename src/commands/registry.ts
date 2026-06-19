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
import { createAdminPanel } from '../views/admin/provider';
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
    

    vscode.commands.registerCommand(
      'construct.openAdminPanel',
      async (nodeId: string, nodeData: Record<string, unknown>) => {
        console.log('[Commands] openAdminPanel called with:', { nodeId, nodeData });
        try {
          createAdminPanel(extensionUri, nodeId, nodeData, async (config) => {
            console.log('[Commands] Admin panel submitted config:', config);
            // Extract workflow context from nodeData
            const workflowId = nodeData.workflowId as string | undefined;
            const stepNumber = nodeData.stepNumber as number | undefined;
            const planVersion = nodeData.planVersion as string | undefined;

            // Construct journey action payload
            const meta: JourneyActionMeta = {
              action: 'configure_adaptive_agent',
              workflow_id: workflowId,
              step_number: stepNumber,
              plan_version: planVersion,
              config,
            };

            // Build structured prompt with config embedded
            const payload = {
              workflow_id: workflowId,
              step_number: stepNumber,
              plan_version: planVersion,
              config,
            };
            const prompt = `CONFIGURE_ADAPTIVE_AGENT\n${JSON.stringify(payload, null, 2)}`;

            // Dispatch to chat via SEND_JOURNEY_ACTION_CMD
            await vscode.commands.executeCommand(
              SEND_JOURNEY_ACTION_CMD,
              meta,
              prompt,
              undefined
            );
          });
          console.log('[Commands] Admin panel created successfully');
        } catch (error) {
          console.error('[Commands] Error creating admin panel:', error);
        }
      }
    ),

    vscode.commands.registerCommand(
      'construct.buildAdaptiveAgent',
      async (params: { agent_id: string }) => {
        console.log('[Commands] buildAdaptiveAgent called with:', params);
        try {
          const meta: JourneyActionMeta = {
            action: 'build_adaptive_agent',
            agent_id: params.agent_id,
          };

          const agentFolder = `tmp/agents/${params.agent_id}`;
          const imageName = params.agent_id.replace(/^agent_/, '').replace(/_/g, '-') + ':latest';
          const prompt = `ADAPTIVE_AGENT_BUILD ${JSON.stringify({
            action: 'ADAPTIVE_AGENT_BUILD',
            agent_folder: agentFolder,
            agent_id: params.agent_id,
            image_name: imageName,
          })}`;

          await vscode.commands.executeCommand(
            SEND_JOURNEY_ACTION_CMD,
            meta,
            prompt,
            undefined
          );
          console.log('[Commands] Build agent command dispatched');
        } catch (error) {
          console.error('[Commands] Error building agent:', error);
        }
      }
    ),

    vscode.commands.registerCommand(
      'construct.deployAdaptiveAgent',
      async (params: { agent_id: string; image_name?: string; agent_port?: number }) => {
        console.log('[Commands] deployAdaptiveAgent called with:', params);
        try {
          const meta: JourneyActionMeta = {
            action: 'deploy_adaptive_agent',
            agent_id: params.agent_id,
          };

          // image_name comes from the build_completed SSE result (Minikube registry name).
          // Falls back to deriving from agent_id if the build step didn't provide it.
          const imageName = params.image_name
            ?? (params.agent_id.replace(/^agent_/, '').replace(/_/g, '-') + ':latest');

          // agent_port comes from create_completed SSE (parsed from agent_url).
          // Falls back to ASL reading config.json when undefined.
          const deployPayload: Record<string, unknown> = {
            action: 'ADAPTIVE_AGENT_DEPLOY',
            agent_id: params.agent_id,
            image_name: imageName,
          };
          if (params.agent_port !== undefined) {
            deployPayload.agent_port = params.agent_port;
          }
          const prompt = `ADAPTIVE_AGENT_DEPLOY ${JSON.stringify(deployPayload)}`;

          await vscode.commands.executeCommand(
            SEND_JOURNEY_ACTION_CMD,
            meta,
            prompt,
            undefined
          );
          console.log('[Commands] Deploy agent command dispatched');
        } catch (error) {
          console.error('[Commands] Error deploying agent:', error);
        }
      }
    ),

    vscode.commands.registerCommand(
      'construct.testAdaptiveAgent',
      async (params: { agent_id: string }) => {
        console.log('[Commands] testAdaptiveAgent called with:', params);
        try {
          const meta: JourneyActionMeta = {
            action: 'test_adaptive_agent',
            agent_id: params.agent_id,
          };

          const prompt = `ADAPTIVE_AGENT_TEST ${JSON.stringify({ agent_id: params.agent_id })}`;

          await vscode.commands.executeCommand(
            SEND_JOURNEY_ACTION_CMD,
            meta,
            prompt,
            undefined
          );
          console.log('[Commands] Test agent command dispatched');
        } catch (error) {
          console.error('[Commands] Error testing agent:', error);
        }
      }
    ),

    vscode.commands.registerCommand(
      'construct.refineAdaptiveAgentInstruction',
      async (params: {
        step_name?: string;
        step_description?: string;
        step_number?: string;
        current_instructions: string;
        agent_name: string;
        agent_description: string;
      }) => {
        console.log('[Commands] refineAdaptiveAgentInstruction called with:', params);
        try {
          const meta: JourneyActionMeta = {
            action: 'refine_adaptive_agent_instruction',
          };

          const payload = {
            action: 'ADAPTIVE_AGENT_REFINE_INSTRUCTION',
            step_name: params.step_name,
            step_description: params.step_description,
            step_number: params.step_number,
            current_instructions: params.current_instructions,
            agent_name: params.agent_name,
            agent_description: params.agent_description,
          };
          const prompt = `ADAPTIVE_AGENT_REFINE_INSTRUCTION ${JSON.stringify(payload)}`;

          await vscode.commands.executeCommand(
            SEND_JOURNEY_ACTION_CMD,
            meta,
            prompt,
            undefined
          );
          console.log('[Commands] Refine instruction command dispatched');
        } catch (error) {
          console.error('[Commands] Error dispatching refine instruction:', error);
        }
      }
    )
  );
}
