/**
 * Board custom editor provider — renders `.board` files as a kanban-style
 * webview panel.
 *
 * The board JSON is read-only (generated automatically from execution_payload).
 * The provider simply pushes the document content to the webview; the React
 * app handles all visual rendering.
 *
 * @module views/board/provider
 */

import * as vscode from 'vscode';
import { CANCEL_TURN_CMD, OPEN_EXTENSIONS_FOR_STEP_CMD, SEND_JOURNEY_ACTION_CMD, SUBSCRIBE_EXECUTION_STREAM_CMD } from '../../commands/ids';
import { handleAddNodeRequest, handleRemoveNodeRequest } from '../../journey/actions';
import type { JourneyActionMeta } from '../../journey/types';
import { AuditService } from '../../services/audit';
import { getNonce } from '../webview-html';

/**
 * Builds a combined HTML page that hosts both the board React app (#board-root)
 * and the journey React app (#journey-root).  The toggle in the board app controls
 * which div is visible via CSS class on <body>.
 */
async function getBoardCombinedHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  l10nBundle?: Readonly<Record<string, string>>,
): Promise<string> {
  const nonce = getNonce();

  const toUri = (viewName: string, file: string) =>
    webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview', viewName, file));

  const boardScript = toUri('board', 'index.js');
  const journeyScript = toUri('journey', 'index.js');

  // Board CSS always exists; journey CSS may exist.
  const boardCss = toUri('board', 'index.css');
  const journeyCssUri = vscode.Uri.joinPath(
    extensionUri,
    'dist',
    'webview',
    'journey',
    'index.css'
  );
  let journeyCssTag = '';
  try {
    await vscode.workspace.fs.stat(journeyCssUri);
    journeyCssTag = `<link href="${toUri('journey', 'index.css')}" rel="stylesheet">`;
  } catch {
    /* no journey CSS file */
  }

  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource} data:`,
    `img-src ${webview.cspSource} data: blob:`,
    `connect-src ${webview.cspSource}`,
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="${boardCss}" rel="stylesheet">
  ${journeyCssTag}
  <style>
    html, body { height: 100%; margin: 0; overflow: hidden; }
    /* Toggle bar: fixed at top, always above both views */
    #construct-toggle-bar {
      position: fixed;
      top: 0; left: 0; right: 0;
      height: 36px;
      z-index: 100;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      background: var(--vscode-editor-background, #1e1e1e);
      border-bottom: 1px solid var(--vscode-editorWidget-border, #454545);
    }
    #construct-toggle-bar button {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 12px;
      border: 1px solid var(--vscode-button-border, transparent);
      border-radius: 4px;
      background: transparent;
      color: var(--vscode-foreground, #ccc);
      font-size: 12px;
      font-family: var(--vscode-font-family, sans-serif);
      cursor: pointer;
      opacity: 0.7;
    }
    #construct-toggle-bar button:hover { opacity: 1; background: var(--vscode-toolbar-hoverBackground, rgba(255,255,255,0.07)); }
    #construct-toggle-bar button.active {
      opacity: 1;
      background: var(--vscode-button-secondaryBackground, #3a3d41);
      color: var(--vscode-button-secondaryForeground, #fff);
      border-color: var(--vscode-focusBorder, #007fd4);
    }
    /* Both roots sit below the toggle bar */
    #board-root, #journey-root {
      position: fixed;
      top: 36px; left: 0; right: 0; bottom: 0;
    }
    /* Use opacity:0 (not visibility:hidden) so ReactFlow can still measure its container
       AND so that ReactFlow's own visibility:visible children cannot bleed through into
       the inactive view. Unlike visibility, opacity:0 is multiplicative — children cannot
       override it. */
    body.view-journey #board-root  { opacity: 0; pointer-events: none; }
    body.view-board   #journey-root { opacity: 0; pointer-events: none; }
  </style>
</head>
<body>
  <div id="construct-toggle-bar">
    <button id="btn-board" class="active" title="Kanban board view">&#9776; Board</button>
    <button id="btn-journey" title="Journey graph view">&#9741; Journey</button>
  </div>
  <div id="board-root"></div>
  <!--
    inert + pointer-events:none + opacity:0 on journey-root in board view.
    "inert" is the browser-native guarantee: it disables ALL user interaction
    (clicks, scroll, focus) on the element and every descendant, regardless of
    any pointer-events:auto set by ReactFlow's internal pane elements.
    CSS pointer-events:none alone is not enough because children can override it.
  -->
  <div id="journey-root" data-embedded="true" style="opacity:0;pointer-events:none" inert></div>
  <script nonce="${nonce}">
    (function() {
      // VS Code overwrites <body class="..."> with its own theme classes.
      // Set view-board via classList here so it always coexists with vscode-dark etc.
      document.body.classList.add('view-board');

      var btnBoard   = document.getElementById('btn-board');
      var btnJourney = document.getElementById('btn-journey');
      var boardRoot = document.getElementById('board-root');
      var journeyRoot = document.getElementById('journey-root');

      function switchTo(view) {
        document.body.classList.remove('view-board', 'view-journey');
        document.body.classList.add('view-' + view);
        // Drive opacity directly on both roots as a hard guarantee that does
        // not rely on body class state or CSS specificity.
        // opacity:0 is used instead of visibility:hidden because ReactFlow sets
        // visibility:visible on its internal elements, which would override a
        // parent's visibility:hidden and cause the journey graph to bleed through
        // into the board view. opacity:0 is multiplicative and cannot be overridden.
        //
        // "inert" completely disables all user interaction (click, scroll, focus,
        // pointer events) on the inactive root and all its children at the browser
        // level — no child CSS or JS can override this.
        if (view === 'journey') {
          boardRoot.style.opacity = '0';
          boardRoot.style.pointerEvents = 'none';
          boardRoot.setAttribute('inert', '');
          journeyRoot.style.opacity = '';
          journeyRoot.style.pointerEvents = '';
          journeyRoot.removeAttribute('inert');
        } else {
          boardRoot.style.opacity = '';
          boardRoot.style.pointerEvents = '';
          boardRoot.removeAttribute('inert');
          journeyRoot.style.opacity = '0';
          journeyRoot.style.pointerEvents = 'none';
          journeyRoot.setAttribute('inert', '');
        }
        btnBoard.classList.toggle('active',   view === 'board');
        btnJourney.classList.toggle('active', view === 'journey');
        if (view === 'journey') {
          window.dispatchEvent(new CustomEvent('construct:journeyShow'));
        }
      }
      btnBoard.addEventListener('click',   function() { switchTo('board'); });
      btnJourney.addEventListener('click', function() { switchTo('journey'); });
      switchTo('board');
    })();
  </script>
  <script nonce="${nonce}">window.__L10N_BUNDLE__=${JSON.stringify(l10nBundle ?? null).replace(/</g, '\\u003c')};</script>
  <script nonce="${nonce}" src="${boardScript}"></script>
  <script nonce="${nonce}" src="${journeyScript}"></script>
</body>
</html>`;
}

/** Locate an activity by its id inside a raw board JSON string. */
function findActivityById(
  boardText: string,
  activityId: string
): { name: string; stepNumber?: string } | undefined {
  try {
    const board = JSON.parse(boardText) as {
      phases?: Array<{
        subPhases?: Array<{
          activities?: Array<{ id: string; name: string; stepNumber?: string }>;
        }>;
      }>;
    };
    for (const phase of board.phases ?? []) {
      for (const sub of phase.subPhases ?? []) {
        for (const act of sub.activities ?? []) {
          if (act.id === activityId) {
            return { name: act.name, stepNumber: act.stepNumber };
          }
        }
      }
    }
  } catch {
    // malformed JSON — return undefined
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Plan preview helpers
// ---------------------------------------------------------------------------

/** Minimal inline-format pass: bold, italic, code. */
function _inlineFmt(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`(.+?)`/g, '<code>$1</code>');
}

/**
 * Converts a plan markdown string to safe HTML.
 * Supports: H1-H6, unordered lists, horizontal rules, bold/italic/code inline.
 * HTML entities are escaped before processing so injected content is safe.
 */
function _markdownToHtml(md: string): string {
  const lines = md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .split('\n');

  const out: string[] = [];
  let inList = false;

  for (const raw of lines) {
    const line = raw.trimEnd();

    if (inList && !line.match(/^[\-\*\+] /)) {
      out.push('</ul>');
      inList = false;
    }

    const m6 = line.match(/^###### (.+)/);
    const m5 = line.match(/^##### (.+)/);
    const m4 = line.match(/^#### (.+)/);
    const m3 = line.match(/^### (.+)/);
    const m2 = line.match(/^## (.+)/);
    const m1 = line.match(/^# (.+)/);
    if (m1) { out.push(`<h1>${_inlineFmt(m1[1])}</h1>`); continue; }
    if (m2) { out.push(`<h2>${_inlineFmt(m2[1])}</h2>`); continue; }
    if (m3) { out.push(`<h3>${_inlineFmt(m3[1])}</h3>`); continue; }
    if (m4) { out.push(`<h4>${_inlineFmt(m4[1])}</h4>`); continue; }
    if (m5) { out.push(`<h5>${_inlineFmt(m5[1])}</h5>`); continue; }
    if (m6) { out.push(`<h6>${_inlineFmt(m6[1])}</h6>`); continue; }

    const li = line.match(/^[\-\*\+] (.+)/);
    if (li) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${_inlineFmt(li[1])}</li>`);
      continue;
    }

    if (line.match(/^---+$|^\*\*\*+$|^___+$/)) { out.push('<hr>'); continue; }
    if (!line.trim()) { out.push(''); continue; }

    out.push(`<p>${_inlineFmt(line)}</p>`);
  }

  if (inList) { out.push('</ul>'); }
  return out.join('\n');
}

/** Builds the full HTML page for the plan preview webview. */
function _getPlanPreviewHtml(
  contentHtml: string,
  isSignedOut: boolean,
  fileType: 'plan' | 'output' = 'plan',
  lockScreenTitle: string = 'Sign in to view plan',
  lockScreenBody: string = 'Use the Construct chat panel to sign in.',
): string {
  const nonce = getNonce();
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    *{box-sizing:border-box}
    html,body{height:100%;margin:0;padding:0;overflow-y:auto;
      background:var(--vscode-editor-background,#1e1e1e);
      color:var(--vscode-editor-foreground,#d4d4d4);
      font-family:var(--vscode-font-family,'Segoe UI',system-ui,sans-serif);
      font-size:14px;line-height:1.6}
    #content{max-width:900px;margin:0;padding:10px 48px 32px;
      display:${isSignedOut ? 'none' : 'block'}}
    h1,h2,h3{color:var(--vscode-editor-foreground);
      border-bottom:1px solid var(--vscode-editorWidget-border,#454545);
      padding-bottom:6px;margin-top:24px}
    h1{font-size:1.8em}h2{font-size:1.4em}h3{font-size:1.1em}
    h4,h5,h6{color:var(--vscode-editor-foreground);margin-top:10px;margin-bottom:4px}
    h4{font-size:1em;font-weight:600}h5{font-size:.95em;font-weight:600}h6{font-size:.9em;font-weight:600}
    p{margin:8px 0}
    ul{padding-left:20px;margin:8px 0}li{margin:4px 0}
    code{background:var(--vscode-textCodeBlock-background,#2d2d2d);
      padding:1px 5px;border-radius:3px;font-size:.9em}
    hr{border:none;border-top:1px solid var(--vscode-editorWidget-border,#454545);margin:16px 0}
    strong{font-weight:600}
    #lock-screen{display:${isSignedOut ? 'flex' : 'none'};
      flex-direction:column;align-items:center;justify-content:center;
      height:100vh;gap:16px;color:var(--vscode-descriptionForeground,#848484)}
    #lock-screen svg{opacity:.5}
    #lock-screen h2{font-size:1.1em;font-weight:500;
      color:var(--vscode-foreground,#ccc);border:none;margin:0;padding:0}
    #lock-screen p{font-size:.875em;margin:0}
  </style>
</head>
<body>
  <div id="lock-screen">
    <svg width="40" height="40" viewBox="0 0 24 24" fill="currentColor">
      <path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9
        2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2
        2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z"/>
    </svg>
    <h2>${lockScreenTitle}</h2>
    <p>${lockScreenBody}</p>
  </div>
  <div id="content">${contentHtml}</div>
  <script nonce="${nonce}">
    (function(){
      var api=acquireVsCodeApi();
      var lock=document.getElementById('lock-screen');
      var content=document.getElementById('content');
      window.addEventListener('message',function(e){
        var msg=e.data;
        if(!msg)return;
        if(msg.type==='authRequired'){
          lock.style.display='flex';content.style.display='none';
        } else if(msg.type==='authSignedIn'){
          lock.style.display='none';content.style.display='block';
        } else if(msg.type==='updateContent'){
          content.innerHTML=msg.html;
        }
      });
      api.postMessage({type:'ready'});
    })();
  </script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------

/**
 * CustomTextEditorProvider for `*.board` files.
 *
 * Opens a kanban board webview whenever a `.board` file is activated.
 * The webview posts a `ready` message on mount; the provider responds
 * with an `update` message carrying the raw JSON content.
 */
export class BoardEditorProvider implements vscode.CustomTextEditorProvider {
  /** View type registered in package.json contributes.customEditors. */
  public static readonly viewType = 'construct.board';

  /** All currently active board/plan webview instances, for broadcasting messages. */
  private static readonly activeWebviews = new Set<vscode.Webview>();

  /** Register an external webview (e.g. PlanEditorProvider) to receive auth broadcasts. */
  public static registerWebview(wv: vscode.Webview): void {
    BoardEditorProvider.activeWebviews.add(wv);
  }

  /** Unregister a previously registered external webview. */
  public static unregisterWebview(wv: vscode.Webview): void {
    BoardEditorProvider.activeWebviews.delete(wv);
  }

  /**
   * Last known execution state, used to restore the board button label when a
   * board panel opens or remounts after a VS Code restart or view re-activation.
   * Null means no execution has occurred in this session yet.
   */
  private static _lastExecutionState: 'running' | 'paused' | null = null;

  /**
   * Tracks whether the user is currently signed out.
   * Defaults to true so boards are locked on every VS Code restart until the
   * chat view confirms a valid token via broadcastSignedIn(). Replayed on
   * every `ready` message so panels stay locked through tab switches.
   */
  private static _isSignedOut = true;

  /** Public read accessor used by the journey provider to replay auth state. */
  public static get isSignedOut(): boolean {
    return BoardEditorProvider._isSignedOut;
  }

  /**
   * Optional callback invoked whenever execution state changes (running/paused).
   * Registered by chat-composition to persist the state across VS Code restarts.
   */
  static onExecutionStateChanged: ((state: 'running' | 'paused') => void) | null = null;

  /**
   * Seeds the last-known execution state from persisted storage on startup,
   * so that board panels opened before any live event receive the correct state.
   */
  static setInitialExecutionState(state: 'running' | 'paused' | null): void {
    BoardEditorProvider._lastExecutionState = state;
  }

  /**
   * Broadcasts a `boardLoading` message to all open board panels.
   * Called by the host when a new journey generation starts so panels
   * immediately switch to the OrbitLoader animation.
   */
  public static broadcastLoading(): void {
    for (const wv of BoardEditorProvider.activeWebviews) {
      void wv.postMessage({ type: 'boardLoading' });
    }
  }

  /**
   * Broadcasts an `executionBlocked` message to all open board panels.
   * Called by the host when the IH backend rejects execution due to unmapped steps,
   * so the board dismisses the OrbitLoader and displays the blocked banner.
   */
  public static broadcastExecutionBlocked(unmappedSteps: string[], message: string): void {
    for (const wv of BoardEditorProvider.activeWebviews) {
      void wv.postMessage({ type: 'executionBlocked', unmappedSteps, message });
    }
  }

  /** Returns true when at least one board panel is currently open. */
  public static get hasActiveBoards(): boolean {
    return BoardEditorProvider.activeWebviews.size > 0;
  }

  /**
   * Broadcasts an `authRequired` message to every open board panel and marks
   * the signed-out state so any panel that remounts (tab switch) stays locked.
   * Called by the chat view provider on sign-out.
   */
  public static broadcastSignedOut(): void {
    BoardEditorProvider._isSignedOut = true;
    for (const wv of BoardEditorProvider.activeWebviews) {
      void wv.postMessage({ type: 'authRequired' });
    }
  }

  /**
   * Broadcasts an `authSignedIn` message to every open board panel and clears
   * the signed-out state so remounting panels start unlocked.
   * Called by the chat view provider after successful sign-in.
   */
  public static broadcastSignedIn(): void {
    BoardEditorProvider._isSignedOut = false;
    for (const wv of BoardEditorProvider.activeWebviews) {
      void wv.postMessage({ type: 'authSignedIn' });
    }
  }

  /** All currently open board webview panels — used to broadcast execution state. */
  private readonly _activePanels = new Set<vscode.WebviewPanel>();

  /** Audit service — injected after project loads. Null until then. */
  private _auditService: AuditService | null = null;

  constructor(private readonly extensionUri: vscode.Uri) {}

  /** Called by extension.ts once the project auxiliaryServiceUrl is known. */
  setAuditService(service: AuditService): void {
    this._auditService = service;
  }

  /** Parse workflowId (journey_id) from board JSON text. Returns '' if missing. */
  private _getWorkflowId(boardText: string): string {
    try {
      const doc = JSON.parse(boardText) as { workflowId?: string };
      return typeof doc.workflowId === 'string' ? doc.workflowId : '';
    } catch {
      return '';
    }
  }

  /**
   * Broadcast an execution state change to every open board panel.
   * Called when execution starts or is cancelled from any source (board or chat).
   * Also updates the static last-known state so newly opened boards get the correct label.
   */
  broadcastExecutionState(state: 'running' | 'paused'): void {
    BoardEditorProvider._lastExecutionState = state;
    BoardEditorProvider.onExecutionStateChanged?.(state);
    for (const panel of this._activePanels) {
      void panel.webview.postMessage({ type: 'executionStateChanged', state });
    }
  }

  /**
   * Static broadcast sent by the host when the first step starts executing.
   * Ensures that when execution is resumed via chat (not via the board button),
   * the board resets its isPaused state and shows the running UI.
   */
  static broadcastExecutionRunning(): void {
    BoardEditorProvider._lastExecutionState = 'running';
    BoardEditorProvider.onExecutionStateChanged?.('running');
    for (const wv of BoardEditorProvider.activeWebviews) {
      void wv.postMessage({ type: 'executionStateChanged', state: 'running' });
    }
  }

  /**
   * Static broadcast used on restart when a workflow was paused before VS Code closed.
   * Sets the last-known state to paused so any board panel that opens later will also
   * receive the correct state via the `ready` handler.
   */
  static broadcastExecutionPaused(): void {
    BoardEditorProvider._lastExecutionState = 'paused';
    for (const wv of BoardEditorProvider.activeWebviews) {
      void wv.postMessage({ type: 'executionStateChanged', state: 'paused' });
    }
  }

  private buildAddStepPrompt(input: {
    relativePath: string;
    phaseName: string;
    subPhaseName: string;
    stepName: string;
    stepDescription: string;
  }): string {
    const { relativePath, phaseName, subPhaseName, stepName, stepDescription } = input;

    const lines: string[] = [];
    lines.push(
      `Add a new step called "${stepName}" under Phase "${phaseName}" and SubPhase "${subPhaseName}" in the journey workflow for "${relativePath}".`
    );
    lines.push(`Step description: ${stepDescription}`);
    lines.push('Do not create a new phase or subphase. Add it to the existing subphase.');
    lines.push('');
    lines.push(
      'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated.'
    );
    return lines.join('\n');
  }

  private buildModifyStepPrompt(input: {
    relativePath: string;
    phaseName: string;
    subPhaseName: string;
    stepName: string;
    modificationDescription: string;
  }): string {
    const { relativePath, phaseName, subPhaseName, stepName, modificationDescription } = input;

    const lines: string[] = [];
    lines.push(
      `Modify the step "${stepName}" under Phase "${phaseName}", SubPhase "${subPhaseName}" in the journey workflow for "${relativePath}".`
    );
    lines.push(`Requested change: ${modificationDescription}`);
    lines.push('Do not add or remove any other steps. Only modify this specific step as described.');
    lines.push('');
    lines.push(
      'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated.'
    );
    return lines.join('\n');
  }

  private buildRemoveStepPrompt(input: {
    relativePath: string;
    phaseName: string;
    subPhaseName: string;
    stepName: string;
  }): string {
    const { relativePath, phaseName, subPhaseName, stepName } = input;

    const lines: string[] = [];
    lines.push(
      `Remove the step "${stepName}" from Phase "${phaseName}", SubPhase "${subPhaseName}" in the journey workflow for "${relativePath}".`
    );
    lines.push('Keep the rest of the plan structure unchanged.');
    lines.push('');
    lines.push(
      'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated.'
    );
    return lines.join('\n');
  }

  private buildAddPhasePrompt(input: {
    relativePath: string;
    phaseName: string;
    phaseDescription: string;
    insertAfterPhaseName: string | null | undefined;
  }): string {
    const { relativePath, phaseName, phaseDescription, insertAfterPhaseName } = input;
    const lines: string[] = [];
    lines.push(
      `Add a new phase called "${phaseName}" to the journey workflow for "${relativePath}".`
    );
    if (phaseDescription) {
      lines.push(`Phase description: ${phaseDescription}`);
    }
    if (insertAfterPhaseName === null) {
      lines.push('Insert it as the very first phase, before all existing phases.');
    } else if (typeof insertAfterPhaseName === 'string') {
      lines.push(`Insert it immediately after the phase named "${insertAfterPhaseName}".`);
    } else {
      lines.push('Append it after the last existing phase.');
    }
    lines.push('Do not modify any other existing phases.');
    lines.push('');
    lines.push(
      'Use your own knowledge and best practices to determine the appropriate steps and sub-phases for this phase — do NOT ask the user for clarification or confirmation. Infer sensible, detailed steps based on the phase name, description, and the context of the existing journey.'
    );
    lines.push('');
    lines.push(
      'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated with this new phase included. Do not mention any limitations about file access, workspace tools, or technical environment.'
    );
    return lines.join('\n');
  }

  private buildRemovePhasePrompt(input: { relativePath: string; phaseName: string }): string {
    const { relativePath, phaseName } = input;
    const lines: string[] = [];
    lines.push(
      `Remove the phase "${phaseName}" and all its sub-phases and steps from the journey workflow for "${relativePath}".`
    );
    lines.push('Keep all other phases, sub-phases, and steps unchanged.');
    lines.push('');
    lines.push(
      'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated without this phase and its steps. Do not mention any limitations about file access, workspace tools, or technical environment.'
    );
    return lines.join('\n');
  }

  /**
   * Resolves the custom editor for a board document.
   *
   * @param document - The .board text document
   * @param webviewPanel - Panel hosting the board React webview
   */
  async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    // Track this webview so the host can broadcast messages (e.g. boardLoading).
    BoardEditorProvider.activeWebviews.add(webviewPanel.webview);
    webviewPanel.onDidDispose(() => {
      BoardEditorProvider.activeWebviews.delete(webviewPanel.webview);
    });

    webviewPanel.webview.html = await getBoardCombinedHtml(webviewPanel.webview, this.extensionUri, vscode.l10n.bundle);

    this._activePanels.add(webviewPanel);

    /** Derive the companion .journey file URI from the .board URI.
     * Board files are named `board-{prefix}.board` (optionally versioned as
     * `board-{prefix}-v2.board`). Journey files follow the same prefix pattern
     * but use the `journey-` directory prefix and `.journey` extension.
     * e.g. board-my-workflow-abc123.board → journey-my-workflow-abc123.journey
     */
    const journeyUri = vscode.Uri.file(
      document.uri.fsPath
        .replace(/([/\\])board-/, '$1journey-') // swap board- → journey- in filename
        .replace(/\.board$/, '.journey') // swap extension
    );

    const pushJourneyToWebview = async () => {
      try {
        const bytes = await vscode.workspace.fs.readFile(journeyUri);
        webviewPanel.webview.postMessage({
          type: 'journeyContent',
          target: 'journey',
          content: Buffer.from(bytes).toString('utf8'),
        });
      } catch (err) {
        // Scan workspace for a journey file whose name contains the same suffix as the board file.
        // Fallback handles cases where the board/journey prefixes don't match exactly.
        try {
          const boardBaseName = document.uri.fsPath.replace(/.*[/\\]/, '').replace(/\.board$/, '');
          const suffix = boardBaseName.replace(/^board-/, '');
          const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri;
          if (workspaceFolder) {
            const pattern = new vscode.RelativePattern(
              workspaceFolder,
              `journey-*${suffix}.journey`
            );
            const found = await vscode.workspace.findFiles(pattern, undefined, 1);
            if (found.length > 0) {
              const fallbackBytes = await vscode.workspace.fs.readFile(found[0]);
              webviewPanel.webview.postMessage({
                type: 'journeyContent',
                target: 'journey',
                content: Buffer.from(fallbackBytes).toString('utf8'),
              });
              return;
            }
          }
        } catch {
          /* ignore fallback errors */
        }
        // Journey file genuinely not found — send empty signal.
        webviewPanel.webview.postMessage({
          type: 'journeyContent',
          target: 'journey',
          content: '',
        });
      }
    };

    // Watch the companion .journey file so the journey view stays in sync.
    const journeyWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(
        vscode.Uri.file(journeyUri.fsPath.replace(/[^/\\]+$/, '')),
        journeyUri.fsPath.replace(/.*[/\\]/, '')
      )
    );
    journeyWatcher.onDidChange(() => pushJourneyToWebview());
    journeyWatcher.onDidCreate(() => pushJourneyToWebview());

    const pushDocumentToWebview = () => {
      webviewPanel.webview.postMessage({
        type: 'update',
        target: 'board',
        content: document.getText(),
      });
    };

    const docChange = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString()) {
        pushDocumentToWebview();
      }
    });

    const viewStateChange = webviewPanel.onDidChangeViewState(() => {
      if (webviewPanel.visible) {
        pushDocumentToWebview();
      }
    });

    webviewPanel.webview.onDidReceiveMessage(async (msg) => {
      if (msg?.type === 'ready') {
        // Replay auth state first — if signed out, lock the panel before showing
        // any board content so data is never briefly visible on remount.
        if (BoardEditorProvider._isSignedOut) {
          void webviewPanel.webview.postMessage({ type: 'authRequired' });
        }
        pushDocumentToWebview();
        // Replay the last known execution state so the board button shows the
        // correct label (Execute / Pause / Resume) even after a VS Code restart
        // or when the panel opens after the initial broadcast has already fired.
        if (BoardEditorProvider._lastExecutionState) {
          void webviewPanel.webview.postMessage({
            type: 'executionStateChanged',
            state: BoardEditorProvider._lastExecutionState,
          });
        }
        return;
      }

      if (msg?.type === 'journeyReady') {
        // Replay auth state to the journey app on remount — same reason as 'ready'.
        if (BoardEditorProvider._isSignedOut) {
          void webviewPanel.webview.postMessage({ type: 'authRequired' });
        }
        void pushJourneyToWebview();
        return;
      }

      if (msg?.type === 'addStepRequest') {
        const phaseName = typeof msg.phaseName === 'string' ? msg.phaseName.trim() : '';
        const subPhaseName = typeof msg.subPhaseName === 'string' ? msg.subPhaseName.trim() : '';
        const stepName = typeof msg.stepName === 'string' ? msg.stepName.trim() : '';
        const stepDescription =
          typeof msg.stepDescription === 'string' ? msg.stepDescription.trim() : '';

        if (!phaseName || !subPhaseName || !stepName || !stepDescription) {
          return;
        }

        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const prompt = this.buildAddStepPrompt({
          relativePath,
          phaseName,
          subPhaseName,
          stepName,
          stepDescription,
        });

        const meta: JourneyActionMeta = {
          action: 'add',
          nodeType: 'journeyStep',
          label: stepName,
          sourceNodeId: `${phaseName}::${subPhaseName}`,
          description: stepDescription,
          sourceNodeType: 'journeyStep',
          sourceNodeLabel: subPhaseName,
        };

        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt);
        return;
      }

      if (msg?.type === 'modifyStepRequest') {
        const phaseName = typeof msg.phaseName === 'string' ? msg.phaseName.trim() : '';
        const subPhaseName = typeof msg.subPhaseName === 'string' ? msg.subPhaseName.trim() : '';
        const stepName = typeof msg.stepName === 'string' ? msg.stepName.trim() : '';
        const stepId = typeof msg.stepId === 'string' ? msg.stepId : stepName;
        const modificationDescription =
          typeof msg.modificationDescription === 'string' ? msg.modificationDescription.trim() : '';

        if (!phaseName || !subPhaseName || !stepName || !modificationDescription) {
          return;
        }

        const rawAttachment = msg.attachment;
        const attachment: import('../../views/chat/chat-message-handler').ChatFileAttachment | undefined =
          typeof rawAttachment === 'object' &&
          rawAttachment !== null &&
          typeof (rawAttachment as Record<string, unknown>).filename === 'string' &&
          typeof (rawAttachment as Record<string, unknown>).content === 'string'
            ? (rawAttachment as import('../../views/chat/chat-message-handler').ChatFileAttachment)
            : undefined;

        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const prompt = this.buildModifyStepPrompt({
          relativePath,
          phaseName,
          subPhaseName,
          stepName,
          modificationDescription,
        });

        const meta: JourneyActionMeta = {
          action: 'modifyStep',
          nodeId: stepId,
          label: stepName,
          phaseName,
          subPhaseName,
        };

        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt, attachment);
        void this._auditService?.record({
          event_type: 'step.configuration.updated',
          section: 'overview',
          resource_type: 'step',
          resource_id: stepId,
          step_id: stepId,
          journey_id: this._getWorkflowId(document.getText()),
          event_data: { step_name: stepName, modification: modificationDescription },
        });
        return;
      }

      if (msg?.type === 'removeStepRequest') {
        const phaseName = typeof msg.phaseName === 'string' ? msg.phaseName.trim() : '';
        const subPhaseName = typeof msg.subPhaseName === 'string' ? msg.subPhaseName.trim() : '';
        const stepName = typeof msg.stepName === 'string' ? msg.stepName.trim() : '';
        const stepId = typeof msg.stepId === 'string' ? msg.stepId : stepName;

        if (!phaseName || !subPhaseName || !stepName) {
          return;
        }

        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const prompt = this.buildRemoveStepPrompt({
          relativePath,
          phaseName,
          subPhaseName,
          stepName,
        });

        const meta: JourneyActionMeta = {
          action: 'remove',
          nodeId: stepId,
          nodeType: 'journeyStep',
          label: stepName,
        };

        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt);
        return;
      }

      if (msg?.type === 'addPhaseRequest') {
        const phaseName = typeof msg.phaseName === 'string' ? msg.phaseName.trim() : '';
        const phaseDescription =
          typeof msg.phaseDescription === 'string' ? msg.phaseDescription.trim() : '';
        // insertAfterPhaseName: null = beginning, string = after that phase, undefined = end
        let insertAfterPhaseName: string | null | undefined =
          msg.insertAfterPhaseName === null
            ? null
            : typeof msg.insertAfterPhaseName === 'string'
              ? msg.insertAfterPhaseName.trim()
              : undefined;

        // Journey PhaseNode sends insertAfterPhaseNodeId (node ID) — resolve to label
        if (insertAfterPhaseName === undefined && typeof msg.insertAfterPhaseNodeId === 'string') {
          const nodeId = (msg.insertAfterPhaseNodeId as string).trim();
          try {
            const journeyDoc = await vscode.workspace.openTextDocument(journeyUri);
            const journeyJson = JSON.parse(journeyDoc.getText()) as {
              nodes?: Array<{ id: string; data?: { stepName?: string } }>;
            };
            const phaseNode = journeyJson.nodes?.find((n) => n.id === nodeId);
            insertAfterPhaseName = phaseNode?.data?.stepName?.trim() || nodeId;
          } catch {
            insertAfterPhaseName = (msg.insertAfterPhaseNodeId as string).trim();
          }
        }

        // Journey-originated click: no phaseName yet — open the Add Phase modal on the board side
        if (!phaseName) {
          webviewPanel.webview.postMessage({
            type: 'openAddPhaseModal',
            target: 'board',
            insertAfterPhaseName,
          });
          return;
        }

        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const prompt = this.buildAddPhasePrompt({
          relativePath,
          phaseName,
          phaseDescription,
          insertAfterPhaseName,
        });

        const meta: JourneyActionMeta = {
          action: 'addPhase',
          label: phaseName,
          description: phaseDescription || undefined,
          insertAfterPhaseName,
        };

        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt);
        return;
      }

      if (msg?.type === 'removePhaseRequest') {
        // Accepts phaseName (from board UI) or phaseNodeId (from journey PhaseNode button).
        // When phaseNodeId is provided, look up the human-readable label from the journey file.
        let phaseName = typeof msg.phaseName === 'string' ? msg.phaseName.trim() : '';
        if (!phaseName && typeof msg.phaseNodeId === 'string') {
          const nodeId = msg.phaseNodeId.trim();
          try {
            const journeyDoc = await vscode.workspace.openTextDocument(journeyUri);
            const journeyJson = JSON.parse(journeyDoc.getText()) as {
              nodes?: Array<{ id: string; data?: { stepName?: string } }>;
            };
            const phaseNode = journeyJson.nodes?.find((n) => n.id === nodeId);
            phaseName = phaseNode?.data?.stepName?.trim() || nodeId;
          } catch {
            phaseName = nodeId;
          }
        }

        if (!phaseName) {
          return;
        }

        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const prompt = this.buildRemovePhasePrompt({ relativePath, phaseName });

        const meta: JourneyActionMeta = {
          action: 'removePhase',
          label: phaseName,
        };

        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt);
        return;
      }

      if (msg?.type === 'updateNodeRequest') {
        const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
        const data =
          typeof msg.data === 'object' && msg.data !== null
            ? (msg.data as Record<string, unknown>)
            : {};
        if (!nodeId || Object.keys(data).length === 0) {
          return;
        }

        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const boardText = document.getText();
        const found = findActivityById(boardText, nodeId);
        const changedFields = Object.entries(data)
          .map(([k, v]) => `${k}: "${String(v)}"`)
          .join(', ');

        const prompt = [
          `Update step "${found?.name ?? nodeId}" (id: ${nodeId}) in the board at "${relativePath}".`,
          `Apply the following changes: ${changedFields}.`,
          '',
          'Current board state:',
          '```json',
          boardText,
          '```',
          '',
          'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated.',
        ].join('\n');

        const meta: JourneyActionMeta = {
          action: 'update',
          nodeId,
          nodeType: 'journeyStep',
          label: found?.name ?? nodeId,
          data,
        };
        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt);
        void this._auditService?.record({
          event_type: 'step.configuration.updated',
          section: 'overview',
          resource_type: 'step',
          resource_id: nodeId,
          step_id: nodeId,
          journey_id: this._getWorkflowId(boardText),
          event_data: {
            changed_fields: Object.keys(data),
            ...data,
          },
        });
        return;
      }

      if (msg?.type === 'mapAgentRequest') {
        const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
        const agentId = typeof msg.agentId === 'string' ? msg.agentId.trim() : '';
        if (!nodeId || !agentId) {
          return;
        }

        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const boardText = document.getText();
        const found = findActivityById(boardText, nodeId);
        const agentName = typeof msg.agentName === 'string' ? msg.agentName : agentId;
        const provider = typeof msg.provider === 'string' ? msg.provider : undefined;
        const model = typeof msg.model === 'string' ? msg.model : undefined;

        const details = [
          `agentId: "${agentId}"`,
          `agentName: "${agentName}"`,
          provider && `provider: "${provider}"`,
          model && `model: "${model}"`,
        ]
          .filter(Boolean)
          .join(', ');

        const prompt = [
          `Map agent to step "${found?.name ?? nodeId}" (id: ${nodeId}) in the board at "${relativePath}".`,
          `Set agentMapping to { ${details} }.`,
          '',
          'Current board state:',
          '```json',
          boardText,
          '```',
          '',
          'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated.',
        ].join('\n');

        const meta: JourneyActionMeta = {
          action: 'mapAgent',
          nodeId,
          label: found?.name ?? nodeId,
          agentId,
          agentName,
          provider,
          model,
        };
        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt);
        void this._auditService?.record({
          event_type: 'agent.assigned',
          section: 'agent',
          resource_type: 'step',
          resource_id: nodeId,
          step_id: nodeId,
          journey_id: this._getWorkflowId(boardText),
          event_data: { agent_id: agentId, agent_name: agentName, provider, model },
        });
        return;
      }

      if (msg?.type === 'removeAgentMappingRequest') {
        const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
        if (!nodeId) {
          return;
        }

        const boardText = document.getText();
        const found = findActivityById(boardText, nodeId);

        // Extract workflowId, planVersion, and stepNumber from the board document.
        let workflowId = '';
        let planVersion: number | undefined;
        try {
          const board = JSON.parse(boardText) as {
            workflowId?: string;
            planVersion?: number;
          };
          workflowId = typeof board.workflowId === 'string' ? board.workflowId.trim() : '';
          planVersion = typeof board.planVersion === 'number' ? board.planVersion : undefined;
        } catch {
          // malformed JSON
        }

        const stepNumber = found?.stepNumber ?? '';

        if (workflowId && stepNumber) {
          const actionPayload: Record<string, unknown> = {
            action: 'clear_step_agent',
            workflow_id: workflowId,
            step_number: stepNumber,
          };
          if (planVersion !== undefined) {
            actionPayload['plan_version'] = planVersion;
          }
          const meta: JourneyActionMeta = {
            action: 'clearStepAgent',
            nodeId,
            label: found?.name ?? nodeId,
          };
          void vscode.commands.executeCommand(
            SEND_JOURNEY_ACTION_CMD,
            meta,
            JSON.stringify(actionPayload)
          );
          void this._auditService?.record({
            event_type: 'agent.removed',
            section: 'agent',
            resource_type: 'step',
            resource_id: nodeId,
            step_id: nodeId,
            journey_id: workflowId,
          });
          return;
        }

        // Fallback: use LLM prose path when board context is unavailable.
        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const prompt = [
          `Remove the agent mapping from step "${found?.name ?? nodeId}" (id: ${nodeId}) in the board at "${relativePath}".`,
          '',
          'Current board state:',
          '```json',
          boardText,
          '```',
          '',
          'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated.',
        ].join('\n');

        const meta: JourneyActionMeta = {
          action: 'removeAgentMapping',
          nodeId,
          label: found?.name ?? nodeId,
        };
        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt);
        void this._auditService?.record({
          event_type: 'agent.removed',
          section: 'agent',
          resource_type: 'step',
          resource_id: nodeId,
          step_id: nodeId,
          journey_id: this._getWorkflowId(boardText),
        });
        return;
      }

      if (msg?.type === 'mapToolRequest') {
        const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
        const toolId = typeof msg.toolId === 'string' ? msg.toolId.trim() : '';
        if (!nodeId || !toolId) {
          return;
        }

        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const boardText = document.getText();
        const found = findActivityById(boardText, nodeId);
        const toolName = typeof msg.toolName === 'string' ? msg.toolName : toolId;
        const serverName = typeof msg.serverName === 'string' ? msg.serverName : undefined;

        const details = [
          `toolId: "${toolId}"`,
          `toolName: "${toolName}"`,
          serverName && `serverName: "${serverName}"`,
        ]
          .filter(Boolean)
          .join(', ');

        const prompt = [
          `Map tool to step "${found?.name ?? nodeId}" (id: ${nodeId}) in the board at "${relativePath}".`,
          `Set toolMapping to { ${details} }.`,
          '',
          'Current board state:',
          '```json',
          boardText,
          '```',
          '',
          'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated.',
        ].join('\n');

        const meta: JourneyActionMeta = {
          action: 'mapTool',
          nodeId,
          label: found?.name ?? nodeId,
          toolId,
          toolName,
          serverName,
        };
        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt);
        void this._auditService?.record({
          event_type: 'step.tools.updated',
          section: 'tool',
          resource_type: 'step',
          resource_id: nodeId,
          step_id: nodeId,
          journey_id: this._getWorkflowId(boardText),
          event_data: { tool_id: toolId, tool_name: toolName, server_name: serverName, action: 'assigned' },
        });
        return;
      }

      if (msg?.type === 'removeToolMappingRequest') {
        const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
        if (!nodeId) {
          return;
        }

        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const boardText = document.getText();
        const found = findActivityById(boardText, nodeId);

        const prompt = [
          `Remove the tool mapping from step "${found?.name ?? nodeId}" (id: ${nodeId}) in the board at "${relativePath}".`,
          '',
          'Current board state:',
          '```json',
          boardText,
          '```',
          '',
          'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated.',
        ].join('\n');

        const meta: JourneyActionMeta = {
          action: 'removeToolMapping',
          nodeId,
          label: found?.name ?? nodeId,
        };
        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt);
        void this._auditService?.record({
          event_type: 'step.tools.updated',
          section: 'tool',
          resource_type: 'step',
          resource_id: nodeId,
          step_id: nodeId,
          journey_id: this._getWorkflowId(boardText),
          event_data: { action: 'removed' },
        });
        return;
      }

      if (msg?.type === 'addUserRequest') {
        const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
        const userName = typeof msg.userName === 'string' ? msg.userName.trim() : '';
        if (!nodeId || !userName) {
          return;
        }

        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const boardText = document.getText();
        const found = findActivityById(boardText, nodeId);
        const role = typeof msg.role === 'string' ? msg.role.trim() : undefined;

        const prompt = [
          `Assign user "${userName}"${role ? ` (role: ${role})` : ''} to step "${found?.name ?? nodeId}" (id: ${nodeId}) in the board at "${relativePath}".`,
          '',
          'Current board state:',
          '```json',
          boardText,
          '```',
          '',
          'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated.',
        ].join('\n');

        const meta: JourneyActionMeta = {
          action: 'addUser',
          nodeId,
          label: found?.name ?? nodeId,
          userName,
          role,
        };
        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt);
        return;
      }

      if (msg?.type === 'removeUserRequest') {
        const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
        const userName = typeof msg.userName === 'string' ? msg.userName.trim() : '';
        if (!nodeId || !userName) {
          return;
        }

        const relativePath = vscode.workspace.asRelativePath(document.uri);
        const boardText = document.getText();
        const found = findActivityById(boardText, nodeId);

        const prompt = [
          `Remove user "${userName}" from step "${found?.name ?? nodeId}" (id: ${nodeId}) in the board at "${relativePath}".`,
          '',
          'Current board state:',
          '```json',
          boardText,
          '```',
          '',
          'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, plan markdown, and .board files are regenerated.',
        ].join('\n');

        const meta: JourneyActionMeta = {
          action: 'removeUser',
          nodeId,
          label: found?.name ?? nodeId,
          userName,
        };
        void vscode.commands.executeCommand(SEND_JOURNEY_ACTION_CMD, meta, prompt);
        return;
      }

      if (msg?.type === 'useAlternateAgentRequest') {
        const workflowId = typeof msg.workflowId === 'string' ? msg.workflowId.trim() : '';
        const stepNumber = typeof msg.stepNumber === 'string' ? msg.stepNumber.trim() : '';
        const selectedAgentId =
          typeof msg.selectedAgentId === 'string' ? msg.selectedAgentId.trim() : '';
        const planVersion = typeof msg.planVersion === 'number' ? msg.planVersion : undefined;

        if (!workflowId || !stepNumber || !selectedAgentId) {
          return;
        }

        const actionPayload: Record<string, unknown> = {
          action: 'use_alternate_agent',
          workflow_id: workflowId,
          step_number: stepNumber,
          selected_agent_id: selectedAgentId,
          selected_from: 'secondaryAgents',
        };
        if (planVersion !== undefined) {
          actionPayload['plan_version'] = planVersion;
        }

        const meta: JourneyActionMeta = {
          action: 'useAlternateAgent',
          nodeId: stepNumber,
          label: stepNumber,
        };

        void vscode.commands.executeCommand(
          SEND_JOURNEY_ACTION_CMD,
          meta,
          JSON.stringify(actionPayload)
        );
        const altNodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : stepNumber;
        const altAgentName = typeof msg.selectedAgentName === 'string' ? msg.selectedAgentName : selectedAgentId;
        void this._auditService?.record({
          event_type: 'agent.assigned',
          section: 'agent',
          resource_type: 'step',
          resource_id: altNodeId,
          step_id: altNodeId,
          journey_id: workflowId,
          event_data: { agent_id: selectedAgentId, agent_name: altAgentName },
        });
        return;
      }

      if (msg?.type === 'executeRequest') {
        const workflowId = typeof msg.workflowId === 'string' ? msg.workflowId.trim() : '';
        const planVersion = typeof msg.planVersion === 'number' ? msg.planVersion : undefined;

        if (!workflowId) {
          return;
        }

        const actionPayload: Record<string, unknown> = {
          action: 'execute_workflow',
          workflow_id: workflowId,
        };
        if (planVersion !== undefined) {
          actionPayload['plan_version'] = planVersion;
        }

        const meta: JourneyActionMeta = {
          action: 'executeWorkflow',
          nodeId: workflowId,
          label: 'Execute Workflow',
        };

        this.broadcastExecutionState('running');
        void vscode.commands.executeCommand(
          SEND_JOURNEY_ACTION_CMD,
          meta,
          JSON.stringify(actionPayload)
        );
        return;
      }

      if (msg?.type === 'pauseRequest') {
        const workflowId = typeof msg.workflowId === 'string' ? msg.workflowId.trim() : '';
        if (!workflowId) {
          return;
        }
        // Abort the current execution streaming turn so chat input unlocks.
        // The CANCEL_TURN_CMD handler and onCancelTurn hook are solely responsible
        // for broadcasting the paused state and sending pause_execution to the backend.
        void vscode.commands.executeCommand(CANCEL_TURN_CMD);
        return;
      }

      if (msg?.type === 'resumeRequest') {
        const workflowId = typeof msg.workflowId === 'string' ? msg.workflowId.trim() : '';
        if (!workflowId) {
          return;
        }
        const actionPayload = { action: 'resume_execution', workflow_id: workflowId };
        const meta: JourneyActionMeta = {
          action: 'resumeWorkflow',
          nodeId: workflowId,
          label: 'Resume Workflow',
        };
        this.broadcastExecutionState('running');
        void vscode.commands.executeCommand(
          SEND_JOURNEY_ACTION_CMD,
          meta,
          JSON.stringify(actionPayload)
        );
        // The chat SSE closed after the resume ack, so re-subscribe to the
        // execution stream so step lifecycle events keep updating the board.
        void vscode.commands.executeCommand(SUBSCRIBE_EXECUTION_STREAM_CMD, workflowId);
        return;
      }

      if (msg?.type === 'removeNodeRequest') {
        // Forwarded from the embedded journey view — operate on the companion .journey file.
        const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
        if (!nodeId) {
          return;
        }
        try {
          const journeyDoc = await vscode.workspace.openTextDocument(journeyUri);
          handleRemoveNodeRequest(journeyDoc, msg);
        } catch {
          /* companion journey file not found */
        }
        return;
      }

      if (msg?.type === 'addNodeRequest') {
        // Forwarded from the embedded journey view — operate on the companion .journey file.
        const label = typeof msg.label === 'string' ? msg.label.trim() : '';
        if (!label) {
          return;
        }
        try {
          const journeyDoc = await vscode.workspace.openTextDocument(journeyUri);
          handleAddNodeRequest(journeyDoc, msg);
        } catch {
          /* companion journey file not found */
        }
        return;
      }

      if (msg?.type === 'exploreExtensionsRequest') {
        const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
        if (!nodeId) {
          return;
        }
        const found = findActivityById(document.getText(), nodeId);
        void vscode.commands.executeCommand(
          OPEN_EXTENSIONS_FOR_STEP_CMD,
          nodeId,
          found?.name ?? nodeId,
          document.uri
        );
      }

      if (msg?.type === 'history:fetch') {
        const stepId = typeof msg.stepId === 'string' ? msg.stepId.trim() : '';
        if (!stepId || !this._auditService) {
          void webviewPanel.webview.postMessage({
            type: 'history:data',
            stepId,
            data: { total: 0, limit: 50, offset: 0, sort: 'desc', events: [], available_filters: { sections: [], users: [], activity_types: [] } },
          });
          return;
        }
        const journeyId = typeof msg.journeyId === 'string' ? msg.journeyId.trim() : undefined;
        const filters = (msg.filters as import('../../services/audit').HistoryFilters | undefined) ?? {};
        const mergedFilters = { ...filters, ...(journeyId ? { journey_id: journeyId } : {}) };
        try {
          const data = await this._auditService.getStepHistory(stepId, mergedFilters);
          void webviewPanel.webview.postMessage({ type: 'history:data', stepId, data });
        } catch (err) {
          void webviewPanel.webview.postMessage({
            type: 'history:error',
            stepId,
            error: String(err),
          });
        }
      }
    });

    webviewPanel.onDidDispose(() => {
      this._activePanels.delete(webviewPanel);
      docChange.dispose();
      viewStateChange.dispose();
      journeyWatcher.dispose();
    });
  }
}

// ---------------------------------------------------------------------------
// Plan editor provider
// ---------------------------------------------------------------------------

/**
 * CustomTextEditorProvider for `plan-*.md` files.
 *
 * Registered with `priority: "default"` in package.json so VS Code routes
 * EVERY open of a plan markdown file — explorer click, session restore,
 * `vscode.open`, etc. — through this provider instead of the plain text editor.
 *
 * The webview participates in `BoardEditorProvider.activeWebviews` so it
 * receives `authRequired` / `authSignedIn` broadcasts and shows a lock screen
 * identical to the board and journey panels.
 */
export class PlanEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = 'construct.planPreview';

  constructor(private readonly extensionUri: vscode.Uri) {}

  async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
  ): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    // Show a short human-readable title in the tab instead of the raw filename.
    const baseName = document.uri.path.split('/').pop() ?? 'plan.md';
    const slug = baseName
      .replace(/^plan-/, '')
      .replace(/-[a-f0-9]{8}(\.md)?$/, '')
      .replace(/\.md$/i, '')  // Remove .md extension before title-casing
      .replace(/-/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
    webviewPanel.title = slug ? `Plan: ${slug}` : 'Plan';

    // Participate in auth broadcasts — same set as board/journey.
    BoardEditorProvider.registerWebview(webviewPanel.webview);
    webviewPanel.onDidDispose(() => {
      BoardEditorProvider.unregisterWebview(webviewPanel.webview);
    });

    const getContentHtml = () => _markdownToHtml(document.getText());

    // Detect file type: output files are in "output-*" folders, others are plan files
    const isOutputFile = document.uri.path.includes('/output-');
    const fileType: 'plan' | 'output' = isOutputFile ? 'output' : 'plan';

    // Get localized lock screen strings
    const lockScreenTitle = fileType === 'plan'
      ? vscode.l10n.t('Sign in to view plan')
      : vscode.l10n.t('Sign in to view content');
    const lockScreenBody = vscode.l10n.t('Use the Construct chat panel to sign in.');

    webviewPanel.webview.html = _getPlanPreviewHtml(
      getContentHtml(),
      BoardEditorProvider.isSignedOut,
      fileType,
      lockScreenTitle,
      lockScreenBody,
    );

    const pushContent = () => {
      void webviewPanel.webview.postMessage({
        type: 'updateContent',
        html: getContentHtml(),
      });
    };

    // Keep content in sync when the file is edited/saved.
    const docChange = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString()) {
        pushContent();
      }
    });

    webviewPanel.webview.onDidReceiveMessage((msg) => {
      if (msg?.type !== 'ready') { return; }
      // Replay current auth state — the webview may have remounted after a tab
      // switch (React state reset) or VS Code restart.
      if (BoardEditorProvider.isSignedOut) {
        void webviewPanel.webview.postMessage({ type: 'authRequired' });
      } else {
        void webviewPanel.webview.postMessage({ type: 'authSignedIn' });
      }
      pushContent();
    });

    webviewPanel.onDidDispose(() => {
      docChange.dispose();
    });
  }
}
