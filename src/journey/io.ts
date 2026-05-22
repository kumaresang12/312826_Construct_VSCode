/**
 * Journey file I/O — implements JourneyRepository using VSCode workspace APIs.
 * Path validation, read/write, and withJourney helper.
 *
 * @module journey/io
 */

import * as vscode from "vscode";
import { toErrorMessage } from "../util/errors";
import { pathEscapesWorkspace } from "../util/path-utils";
import { writeTextDocumentAndSave } from "../util/write-text-document";
import { JourneyDomainError, JourneyErrorCode } from "./errors";
import type { JourneyRepository } from "./repository";
import {
  JOURNEY_EXTENSION,
  journeySchema,
  type Journey,
} from "./schema";

/**
 * Validates that a path targets a `.journey` file and does not escape the workspace.
 *
 * @param path - Relative workspace path to validate
 * @throws {JourneyDomainError} If the path doesn't end with `.journey` or escapes the workspace
 */
export function assertJourneyPath(path: string): void {
  if (!path.endsWith(JOURNEY_EXTENSION)) {
    throw new JourneyDomainError(JourneyErrorCode.INVALID_PATH, `Path must end with "${JOURNEY_EXTENSION}": ${path}`);
  }
  if (pathEscapesWorkspace(path)) {
    throw new JourneyDomainError(JourneyErrorCode.INVALID_PATH, `Path must not escape workspace: ${path}`);
  }
}

/**
 * Resolves and validates a journey path against the workspace root.
 *
 * @param workspaceFolder - Workspace root URI
 * @param relativePath - Relative path to the `.journey` file
 * @returns Absolute URI to the target `.journey` file
 * @throws {JourneyDomainError} If the path is invalid or escapes the workspace
 */
export function resolveJourneyUri(
  workspaceFolder: vscode.Uri,
  relativePath: string,
): vscode.Uri {
  assertJourneyPath(relativePath);
  return vscode.Uri.joinPath(workspaceFolder, relativePath);
}

/**
 * Creates a JourneyRepository implementation that reads/writes `.journey` files
 * in the given workspace using VSCode workspace APIs.
 *
 * Uses `workspace.openTextDocument` and `WorkspaceEdit` so the custom editor
 * receives `onDidChangeTextDocument` and re-renders. The returned repository's
 * `read` and `write` methods may throw {@link JourneyDomainError}.
 *
 * @returns JourneyRepository implementation
 */
export function createWorkspaceJourneyRepository(): JourneyRepository {
  return {
    async read(uri: string): Promise<Journey> {
      const vscodeUri = vscode.Uri.parse(uri);
      const doc = await vscode.workspace.openTextDocument(vscodeUri);
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(doc.getText());
      } catch (error) {
        throw new JourneyDomainError(
          JourneyErrorCode.PARSE_FAILED,
          `Failed to parse JSON in .journey file ${uri}: ${toErrorMessage(error)}`,
        );
      }
      if (typeof parsedJson === "object" && parsedJson !== null && "nodes" in parsedJson) {
        const obj = parsedJson as { nodes?: unknown[] };
        if (Array.isArray(obj.nodes)) {
          for (const node of obj.nodes) {
            if (typeof node === "object" && node !== null && !("type" in node)) {
              (node as Record<string, unknown>).type = "journeyStep";
            }
          }
        }
      }
      const parsed = journeySchema.safeParse(parsedJson);
      if (!parsed.success) {
        throw new JourneyDomainError(JourneyErrorCode.INVALID_SCHEMA, `Invalid .journey file: ${parsed.error.message}`);
      }
      return parsed.data;
    },

    async write(uri: string, journey: Journey): Promise<void> {
      const vscodeUri = vscode.Uri.parse(uri);
      await writeTextDocumentAndSave(
        vscodeUri,
        JSON.stringify(journey, null, 2),
      );
    },
  };
}

/**
 * Reads a journey, applies a mutation, and writes it back.
 * Eliminates the repeated resolve-read-mutate-write cycle across tools.
 *
 * @param workspaceFolder - Workspace root URI
 * @param path - Relative path to the `.journey` file
 * @param mutate - Async callback that mutates the journey in place and returns a result message (receives journey only)
 * @param repository - Optional repository; when omitted, uses createWorkspaceJourneyRepository() (enables injection for tests)
 * @returns The result message from the mutate callback
 * @throws {JourneyDomainError} If the path is invalid, file cannot be read/parsed, or write fails
 */
export async function withJourney(
  workspaceFolder: vscode.Uri,
  path: string,
  mutate: (journey: Journey) => Promise<string>,
  repository?: JourneyRepository,
): Promise<string> {
  const uri = resolveJourneyUri(workspaceFolder, path);
  const repo = repository ?? createWorkspaceJourneyRepository();
  const journey = await repo.read(uri.toString());
  const result = await mutate(journey);
  await repo.write(uri.toString(), journey);
  return result;
}
