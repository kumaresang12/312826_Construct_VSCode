/**
 * Webview utilities: nonce generation and HTML shell with CSP.
 * @module views/webview-html
 */

import * as vscode from "vscode";
import { randomBytes } from "crypto";

/**
 * Generates a cryptographically random 32-character hex nonce for CSP script-src.
 *
 * @returns 32-character hex string
 */
export function getNonce(): string {
  return randomBytes(16).toString("hex");
}

/**
 * Checks whether a file exists at the given URI.
 *
 * Uses workspace.fs.stat; returns false on any error (not found, permission, etc).
 *
 * @param uri - File URI to check
 * @returns True if the file exists, false if stat throws
 * @internal
 */
async function fileExists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds the complete HTML shell for a webview, including:
 * - A Content Security Policy meta tag with a per-request nonce
 * - An optional `<link>` to `index.css` (included only if the file exists)
 * - The bundled React app `<script>` for the given view
 *
 * The codicon font is inlined as a data URL in the CSS by esbuild (`.ttf` -> `dataurl` loader),
 * so no separate font fetch is needed.
 *
 * @param webview - Webview instance used for URI generation and CSP source
 * @param extensionUri - Extension root URI for resolving `dist/` asset paths
 * @param viewName - View identifier (`home`, `chat`, `journey`) mapping to `dist/webview/{viewName}/`
 */
export async function getWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  viewName: string,
  l10nBundle?: Readonly<Record<string, string>>,
): Promise<string> {
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "webview", viewName, "index.js"),
  );
  const cssPath = vscode.Uri.joinPath(
    extensionUri,
    "dist",
    "webview",
    viewName,
    "index.css",
  );
  const hasCss = await fileExists(cssPath);
  const cssUri = hasCss ? webview.asWebviewUri(cssPath) : null;
  const nonce = getNonce();

  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource} data:`,
    `img-src ${webview.cspSource} data: blob:`,
    `connect-src ${webview.cspSource}`,
  ].join("; ");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  ${cssUri ? `<link href="${cssUri}" rel="stylesheet">` : ""}
  <script nonce="${nonce}">window.__L10N_BUNDLE__=${JSON.stringify(l10nBundle ?? null).replace(/</g, '\\u003c')};</script>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}
