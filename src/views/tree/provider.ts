/**
 * File tree provider for the Construct sidebar.
 *
 * Lists non-hidden files in the workspace root (single level).
 * Clicking a file opens it in the editor.
 *
 * @module views/tree/provider
 */

import * as vscode from "vscode";

/**
 * `TreeDataProvider` for the Files view in the Construct activity bar sidebar.
 * Displays workspace files as a flat list, excluding dotfiles.
 */
export class FileTreeProvider implements vscode.TreeDataProvider<vscode.Uri> {
  private _onDidChangeTreeData = new vscode.EventEmitter<
    vscode.Uri | undefined
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  /**
   * Creates a file tree provider for the given workspace.
   *
   * @param workspaceFolder - Workspace root; if undefined, tree is empty until set
   */
  constructor(private workspaceFolder?: vscode.Uri) {}

  /** Forces a full refresh of the tree view. */
  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  /** Updates the workspace folder and refreshes the tree. */
  setWorkspaceFolder(folder: vscode.Uri): void {
    this.workspaceFolder = folder;
    this.refresh();
  }

  /**
   * Creates a tree item for a file URI with an open-file command.
   *
   * @param element - File URI
   * @returns TreeItem configured to open the file on click
   */
  getTreeItem(element: vscode.Uri): vscode.TreeItem {
    const name = element.path.split("/").pop() ?? "";
    const item = new vscode.TreeItem(name);
    item.resourceUri = element;
    item.command = {
      command: "vscode.open",
      title: vscode.l10n.t('Open'),
      arguments: [element],
    };
    return item;
  }

  /**
   * Returns child URIs for the given element (or workspace root if element is undefined).
   *
   * @param element - Parent URI; undefined means workspace root
   * @returns File URIs (excludes dotfiles and directories)
   */
  async getChildren(element?: vscode.Uri): Promise<vscode.Uri[]> {
    const folder = element ?? this.workspaceFolder;
    if (!folder) {
      return [];
    }
    try {
      const entries = await vscode.workspace.fs.readDirectory(folder);
      return entries
        .filter(
          ([name, type]) =>
            type === vscode.FileType.File && !name.startsWith("."),
        )
        .map(([name]) => vscode.Uri.joinPath(folder, name));
    } catch {
      return [];
    }
  }
}
