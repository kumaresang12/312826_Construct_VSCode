/**
 * Tool catalog aggregates all local tools for the chat runner.
 *
 * Local tools are workspace-scoped and use VSCode APIs for file I/O,
 * plan management, source code editing, and journey CRUD. MCP tools
 * are merged separately at prompt time by the ChatViewProvider.
 *
 * @module tools/catalog
 */

import * as vscode from "vscode";
import type { BetaToolUnion } from "@anthropic-ai/sdk/resources/beta";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import { createDescriptivePlanTools } from "./descriptive-plan";
import { createSourceCodeTools } from "./source-code";
import { createSaveImageTool } from "./save-image";
import { createSaveVideoTool } from "./save-video";
import { createOpenFileTool } from "./filesystem/open-file";
import { createSaveFileTool } from "./filesystem/save-file";
import { createReadFileTool } from "./filesystem/read-file";
import { createDeleteFileTool } from "./filesystem/delete-file";
import { createRenameFileTool } from "./filesystem/rename-file";
import { createDirectoryTool } from "./filesystem/create-directory";
import { createSearchFilesTool } from "./filesystem/search-files";
import { createSearchContentTool } from "./filesystem/search-content";
import { createListFilesTool } from "./filesystem/list-files";
import { createJourneyTools } from "../journey/tools";
import { createClarifyTool } from "./clarify";
import { createSelectToolTool } from "./select-tool";
import { createOpenMarketplaceTool } from "./open-marketplace";
import type { RequestApproval, RequestElicitation } from "./types";

/**
 * Creates the full catalog of local tools for the given workspace.
 *
 * @param workspaceFolder - Workspace root URI; paths in tool input are relative to this
 * @param requestApproval - Optional callback to gate destructive tools behind user approval
 * @param requestElicitation - Optional callback to show elicitation forms (used by clarify and select_tool)
 * @returns Array of betaZodTool instances ready for the Anthropic toolRunner
 */
export function createToolCatalog(
  workspaceFolder: vscode.Uri,
  requestApproval?: RequestApproval,
  requestElicitation?: RequestElicitation,
): (BetaToolUnion | BetaRunnableTool<unknown>)[] {
  return [
    ...createDescriptivePlanTools(workspaceFolder, requestApproval),
    ...createSourceCodeTools(workspaceFolder, requestApproval),
    createSaveImageTool(workspaceFolder),
    createSaveVideoTool(workspaceFolder),
    createOpenFileTool(workspaceFolder),
    createSaveFileTool(workspaceFolder),
    createReadFileTool(workspaceFolder),
    createDeleteFileTool(workspaceFolder, requestApproval),
    createRenameFileTool(workspaceFolder),
    createDirectoryTool(workspaceFolder),
    createSearchFilesTool(workspaceFolder),
    createSearchContentTool(workspaceFolder),
    createListFilesTool(workspaceFolder),
    ...createJourneyTools(workspaceFolder, requestApproval),
    ...(requestElicitation
      ? [createClarifyTool(requestElicitation), createSelectToolTool(requestElicitation)]
      : []),
    createOpenMarketplaceTool(),
  ];
}
