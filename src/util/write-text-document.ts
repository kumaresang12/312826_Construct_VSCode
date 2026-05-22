/**
 * Persists UTF-8 text through the VS Code document model so open editors
 * and custom editors stay in sync with disk.
 *
 * @module util/write-text-document
 */

import * as vscode from "vscode";
import { toErrorMessage } from "./errors";

/** Full-document range; supports empty files (0 lines). */
function fullDocumentRange(doc: vscode.TextDocument): vscode.Range {
  const lineCount = doc.lineCount;
  if (lineCount > 0) {
    return new vscode.Range(
      doc.lineAt(0).range.start,
      doc.lineAt(lineCount - 1).range.end,
    );
  }
  return new vscode.Range(0, 0, 0, 0);
}

async function fileExists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes UTF-8 text to a workspace file and saves the text document.
 * Uses `WorkspaceEdit` + `TextDocument.save()` when the file exists; creates
 * via `fs.writeFile` first when it does not, then opens and saves.
 *
 * @throws {Error} When the document cannot be opened, the workspace edit fails to apply, or save fails
 */
export async function writeTextDocumentAndSave(
  uri: vscode.Uri,
  content: string,
): Promise<void> {
  const uriStr = uri.toString();

  if (!(await fileExists(uri))) {
    await vscode.workspace.fs.writeFile(uri, Buffer.from(content, "utf8"));
    const doc = await vscode.workspace.openTextDocument(uri);
    await doc.save();
    return;
  }

  let doc: vscode.TextDocument;
  try {
    doc = await vscode.workspace.openTextDocument(uri);
  } catch (err) {
    throw new Error(`Failed to open ${uriStr}: ${toErrorMessage(err)}`);
  }

  const edit = new vscode.WorkspaceEdit();
  edit.replace(doc.uri, fullDocumentRange(doc), content);
  const applied = await vscode.workspace.applyEdit(edit);
  if (!applied) {
    throw new Error(`Failed to apply edit to file: ${uriStr}`);
  }
  await doc.save();
}
