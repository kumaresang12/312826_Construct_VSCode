/**
 * VS Code webview API for extension ↔ webview communication.
 *
 * Must be acquired once per webview context. Used by React components
 * to post messages to the extension host and persist state.
 */

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): T;
}

declare function acquireVsCodeApi(): VsCodeApi;

/**
 * Acquired VS Code API handle.
 *
 * `acquireVsCodeApi()` may only be called ONCE per webview context.
 * When two bundles run in the same page (e.g. board + journey combined view),
 * the second bundle must reuse the cached instance rather than calling
 * `acquireVsCodeApi()` again (which would throw).
 */
export const vscode = (() => {
  const w = window as unknown as { __vscodeApi?: VsCodeApi };
  if (!w.__vscodeApi) {
    w.__vscodeApi = acquireVsCodeApi();
  }
  return w.__vscodeApi;
})();
