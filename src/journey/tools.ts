/**
 * Journey tools for creating and editing .journey workflow files.
 * Delegates tool definitions to the host-agnostic factory,
 * wiring in VSCode-specific I/O adapters.
 *
 * @module journey/tools
 */

import * as vscode from "vscode";
import { ensureParentDirectory } from "../util/path-utils";
import type { RequestApproval } from "../tools/types";
import { writeTextDocumentAndSave } from "../util/write-text-document";
import {
  createWorkspaceJourneyRepository,
  resolveJourneyUri,
  withJourney as withJourneyVscode,
} from "./io";
import { createJourneyToolDefinitions, type JourneyToolDeps } from "./tool-factory";

/**
 * Creates journey tools scoped to the workspace.
 * @param workspaceFolder - Workspace root URI
 * @param requestApproval - Optional callback to gate destructive operations behind user approval
 * @returns Array of journey betaZodTool instances
 */
export function createJourneyTools(
  workspaceFolder: vscode.Uri,
  requestApproval?: RequestApproval,
) {
  const deps: JourneyToolDeps = {
    withJourney: (path, mutate) => withJourneyVscode(workspaceFolder, path, mutate),

    readJourney: async (path) => {
      const uri = resolveJourneyUri(workspaceFolder, path);
      const repository = createWorkspaceJourneyRepository();
      return repository.read(uri.toString());
    },

    writeJourney: async (path, content) => {
      const uri = resolveJourneyUri(workspaceFolder, path);
      await writeTextDocumentAndSave(uri, content);
    },

    ensureParentDir: (path) => ensureParentDirectory(workspaceFolder, path),

    deleteFile: async (path) => {
      const uri = resolveJourneyUri(workspaceFolder, path);
      await vscode.workspace.fs.delete(uri);
    },

    requestApproval,
  };

  return createJourneyToolDefinitions(deps);
}
