/**
 * MCP host callbacks implemented in the extension host layer.
 * @module host/mcp-callbacks
 */

import * as vscode from "vscode";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import type { McpHostCallbacks } from "../mcp/types";
import { ToolActionRegistry } from "../mcp/tool-actions";
import { mapMcpMessagesToAnthropic } from "../mcp/util";
import { VsCodeProjectRepository } from "../project/vscode-repository";
import { toErrorMessage } from "../util/errors";
import {
  getConfiguredModel,
  resolveWorkspaceClient,
  CLIENT_PURPOSE_SAMPLING,
} from "./runtime";

/**
 * Narrow interface for chat elicitation requests.
 * Keeps MCP host wiring decoupled from concrete view classes.
 */
export interface ElicitationRequester {
  /**
   * Prompts the user for elicitation input and returns their response.
   *
   * @param request - MCP elicitation request params (message, schema)
   * @returns ElicitResult with action (accept/decline/cancel) and optional content
   */
  requestElicitation(request: ElicitRequest["params"]): Promise<ElicitResult>;
}

/**
 * Creates a {@link ToolActionRegistry} that handles custom MCP notifications
 * emitted by the Hub after proxied tool calls.
 *
 * @param workspaceFolder - Workspace root URI (git init needs it)
 * @returns A registry with all built-in tool action handlers
 */
export function createToolActionRegistry(
  workspaceFolder: vscode.Uri | undefined,
): ToolActionRegistry {
  const registry = new ToolActionRegistry();
  if (workspaceFolder) {
    const repo = new VsCodeProjectRepository(workspaceFolder);
    registry.register("notifications/project_saved", async () => {
      await repo.initGitRepo();
    });
  }
  return registry;
}

/**
 * Creates MCP host callbacks by wiring MCP requests to VSCode host services.
 *
 * @param context - Extension context for secret storage (API key)
 * @param workspaceFolder - Current workspace folder URI
 * @param logChannel - Output channel for MCP server logs
 * @param getRequester - Lazy accessor for the elicitation requester
 * @param actionRegistry - Optional registry for custom tool-action notifications
 * @returns MCP host callback implementations
 */
export function createMcpCallbacks(
  context: vscode.ExtensionContext,
  workspaceFolder: vscode.Uri | undefined,
  logChannel: vscode.OutputChannel,
  getRequester: () => ElicitationRequester | undefined,
  actionRegistry?: ToolActionRegistry,
): McpHostCallbacks {
  return {
    onSampling: async (request) => {
      const client = await resolveWorkspaceClient(
        context,
        workspaceFolder,
        CLIENT_PURPOSE_SAMPLING,
      );
      const response = await client.messages.create({
        model: getConfiguredModel(),
        max_tokens: request.maxTokens,
        messages: mapMcpMessagesToAnthropic(request.messages),
        system: request.systemPrompt ?? undefined,
      });

      const textBlock = response.content.find((block) => block.type === "text");
      return {
        role: "assistant" as const,
        model: response.model,
        content: {
          type: "text" as const,
          text: textBlock?.text ?? "",
        },
        stopReason: response.stop_reason ?? "end_turn",
      };
    },

    onElicitation: async (request) => {
      const requester = getRequester();
      if (!requester) {
        return { action: "decline" as const };
      }
      return requester.requestElicitation(request);
    },

    getRoots: () =>
      (vscode.workspace.workspaceFolders ?? []).map((f) => ({
        uri: f.uri.toString(),
        name: f.name,
      })),

    onLog: (serverName, level, data) => {
      logChannel.appendLine(
        `[${serverName}] [${level}] ${typeof data === "string" ? data : JSON.stringify(data)}`,
      );
    },

    onToolsChanged: () => {
      // Tools are refreshed at the start of each turn by the tool resolver.
    },

    onToolAction: (method, params) => {
      const handler = actionRegistry?.get(method);
      if (handler) {
        handler(params).catch((err) =>
          logChannel.appendLine(
            `[tool-action] ${method} failed: ${toErrorMessage(err)}`,
          ),
        );
      }
    },
  };
}
