/**
 * Source code tools for creating, editing, and deleting code artifacts.
 *
 * The LLM should use these when generating or modifying source code that
 * should be persisted as files, rather than dumping code blocks into the chat.
 *
 * @module tools/source-code
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import { z } from "zod";
import * as vscode from "vscode";
import { assertPathInWorkspace, ensureParentDirectory } from "./filesystem/path-utils";
import { writeTextDocumentAndSave } from "./filesystem/write-text-document";
import { handleToolError, wrapToolError } from "./errors";
import type { RequestApproval } from "./types";
import { withMeta } from "./meta";

/** @internal Builds error when oldText is not found during find-and-replace. */
function oldTextNotFoundError(filePath: string): string {
  return `oldText not found in ${filePath}. Use read_file to verify the current contents and retry.`;
}

/** @internal Builds error when oldText appears multiple times (ambiguous replacement). */
function oldTextAmbiguousError(filePath: string): string {
  return `oldText appears multiple times in ${filePath}. Provide a larger, unique snippet to avoid ambiguity.`;
}

/**
 * Replaces the first occurrence of oldText with newText in content.
 *
 * Uses slice-based concatenation instead of `String.replace` to avoid
 * `$`-pattern interpretation (`$&`, `$1`, etc.) in the replacement text.
 *
 * @param content - Full file content
 * @param oldText - Exact snippet to replace (must appear exactly once)
 * @param newText - Replacement text
 * @param filePath - Path used in error messages
 * @returns Content with the replacement applied
 * @throws {ToolError} If oldText is not found or appears more than once
 * @internal
 */
function replaceExactlyOnce(
  content: string,
  oldText: string,
  newText: string,
  filePath: string,
): string {
  const firstIdx = content.indexOf(oldText);
  if (firstIdx === -1) {
    throw new ToolError(oldTextNotFoundError(filePath));
  }

  const secondIdx = content.indexOf(oldText, firstIdx + 1);
  if (secondIdx !== -1) {
    throw new ToolError(oldTextAmbiguousError(filePath));
  }

  return content.slice(0, firstIdx) + newText + content.slice(firstIdx + oldText.length);
}

/**
 * Creates all source code tools scoped to the workspace.
 *
 * @param workspaceFolder - Workspace root URI; input paths are relative to this
 * @param requestApproval - Optional callback to gate destructive ops behind user approval
 * @returns Array of betaZodTool instances for the chat runner
 */
export function createSourceCodeTools(
  workspaceFolder: vscode.Uri,
  requestApproval?: RequestApproval,
) {
  const createSourceCode = betaZodTool({
    name: "create_source_code",
    description:
      "Create a source code file in the workspace. Use this tool when generating code artifacts " +
      "that should be saved as files rather than displayed in the chat. " +
      "After creating files, use open_file to focus the user on the most relevant one.",
    inputSchema: z.object({
      path: z
        .string()
        .describe("Relative path for the source file within the workspace"),
      content: z.string().describe("Source code content to write"),
    }),
    run: async (input) => {
      assertPathInWorkspace(input.path);
      const uri = vscode.Uri.joinPath(workspaceFolder, input.path);
      try {
        await ensureParentDirectory(workspaceFolder, input.path);
        await writeTextDocumentAndSave(uri, input.content);
        return `Created source file at ${input.path}`;
      } catch (err) {
        throw wrapToolError("create source file at", input.path, err);
      }
    },
  });

  const editSourceCode = betaZodTool({
    name: "edit_source_code",
    description:
      "Apply a targeted find-and-replace edit to an existing source file. " +
      "Use this instead of rewriting entire files when making small changes. " +
      "The oldText must appear exactly once in the file for an unambiguous replacement.",
    inputSchema: z.object({
      path: z
        .string()
        .describe("Relative path to the source file to edit"),
      oldText: z
        .string()
        .describe("Exact text to find in the file (must appear exactly once)"),
      newText: z
        .string()
        .describe("Replacement text"),
    }),
    run: async (input) => {
      assertPathInWorkspace(input.path);
      const uri = vscode.Uri.joinPath(workspaceFolder, input.path);
      try {
        const data = await vscode.workspace.fs.readFile(uri);
        const content = Buffer.from(data).toString();
        const updated = replaceExactlyOnce(
          content,
          input.oldText,
          input.newText,
          input.path,
        );
        await writeTextDocumentAndSave(uri, updated);
        return `Edited ${input.path}`;
      } catch (err) {
        handleToolError(err, "edit", input.path);
      }
    },
  });

  const deleteSourceCode = betaZodTool({
    name: "delete_source_code",
    description: "Delete a source code file from the workspace.",
    inputSchema: z.object({
      path: z
        .string()
        .describe("Relative path to the source file to delete"),
    }),
    run: async (input) => {
      assertPathInWorkspace(input.path);

      if (requestApproval) {
        await requestApproval(`Delete source file "${input.path}"?`);
      }

      const uri = vscode.Uri.joinPath(workspaceFolder, input.path);
      try {
        await vscode.workspace.fs.delete(uri);
        return `Deleted source file at ${input.path}`;
      } catch (err) {
        throw wrapToolError("delete", input.path, err);
      }
    },
  });

  const APPROVED_ONLY = ["APPROVED"] as const;

  return [
    withMeta(createSourceCode, { stages: APPROVED_ONLY, categories: ["coder"] }),
    withMeta(editSourceCode, { stages: APPROVED_ONLY, categories: ["coder", "debugger"] }),
    withMeta(deleteSourceCode, { stages: APPROVED_ONLY, categories: ["coder"] }),
  ];
}
