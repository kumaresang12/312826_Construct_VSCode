/**
 * Downloads the agent tarball from S3 via the ASL and writes the extracted
 * files into the user's workspace under adaptive_agents/<agent_id>/.
 *
 * Called by chat-composition when a create_completed SSE event fires.
 */

import * as vscode from 'vscode';
import { aslFetch } from '../transport/asl-fetch';

interface DownloadExtractResponse {
  agent_id: string;
  files: Record<string, string>;
}

/**
 * Calls POST /v1/adaptive-agents/download-extract on the ASL, then writes the
 * returned files to {workspaceFolder}/adaptive_agents/{agentId}/.
 *
 * Errors are logged but not re-thrown so a download failure does not interrupt
 * the rest of the create_completed handling (e.g. forwarding agent_port).
 *
 * @param agentId       - Agent ID from the create_completed SSE event.
 * @param aslUrl        - Base URL of the ASL (e.g. "http://localhost:8001").
 * @param workspaceFolder - VS Code workspace root URI.
 */
export async function downloadExtractAgentInfo(
  agentId: string,
  aslUrl: string,
  workspaceFolder: vscode.Uri,
): Promise<void> {
  if (!aslUrl) {
    console.warn('[downloadExtractAgentInfo] ASL URL not configured — skipping download.');
    return;
  }

  let data: DownloadExtractResponse;
  try {
    const response = await aslFetch(`${aslUrl}/v1/adaptive-agents/download-extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: agentId }),
    });

    if (!response.ok) {
      const text = await response.text();
      console.error(`[downloadExtractAgentInfo] ASL returned ${response.status}: ${text}`);
      return;
    }

    data = (await response.json()) as DownloadExtractResponse;
  } catch (err) {
    console.error('[downloadExtractAgentInfo] Network error calling ASL:', err);
    return;
  }

  const agentRoot = vscode.Uri.joinPath(workspaceFolder, 'adaptive_agents', agentId);

  const writes = Object.entries(data.files).map(async ([relativePath, content]) => {
    const fileUri = vscode.Uri.joinPath(agentRoot, relativePath);
    const encoded = new TextEncoder().encode(content);
    await vscode.workspace.fs.writeFile(fileUri, encoded);
  });

  try {
    await Promise.all(writes);
    console.log(
      `[downloadExtractAgentInfo] Wrote ${Object.keys(data.files).length} files to ${agentRoot.fsPath}`
    );
  } catch (err) {
    console.error('[downloadExtractAgentInfo] Error writing agent files to workspace:', err);
  }
}
