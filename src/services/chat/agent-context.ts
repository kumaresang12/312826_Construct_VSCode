/**
 * Gathers agent context from workspace journey and plan files.
 *
 * Extracted from ChatViewProvider to keep view providers focused on UI lifecycle.
 *
 * @module services/chat/agent-context
 */

/** Abstraction over workspace file operations for testability. */
export interface WorkspaceFiles {
  findFiles(pattern: string, maxResults: number): Promise<{ uri: string; relativePath: string }[]>;
  readFile(uri: string): Promise<string>;
}

/**
 * Scans the workspace for `.journey` and plan files, extracts relevant
 * context (node summaries, plan text), and returns a formatted string
 * suitable for injection into the chat system prompt.
 */
export async function gatherAgentContext(workspace: WorkspaceFiles): Promise<string> {
  const parts: string[] = [];

  const journeyFiles = await workspace.findFiles('**/*.journey', 5);
  for (const { uri, relativePath } of journeyFiles) {
    try {
      const raw = await workspace.readFile(uri);
      const journey = JSON.parse(raw);
      const nodes = Array.isArray(journey.nodes) ? journey.nodes : [];
      if (nodes.length > 0) {
        parts.push(`## Journey: ${relativePath}`);
        for (const node of nodes) {
          const data = node.data ?? {};
          const name = data.stepName ?? data.label ?? node.id ?? 'unnamed';
          const desc = data.stepDescription ?? data.description ?? '';
          const phase = data.phase ?? '';
          const type = node.type ?? '';
          const mapping = data.agentMapping?.agentName
            ? `agent: ${data.agentMapping.agentName}`
            : data.toolMapping?.toolName ?? data.toolMapping?.toolId
              ? `tool: ${data.toolMapping.toolName ?? data.toolMapping.toolId}`
              : 'unassigned';
          parts.push(`- **${name}** (${type}, phase: ${phase}, ${mapping}): ${desc}`);
        }
      }
    } catch {
      // Ignore unparseable journey files
    }
  }

  const planFiles = await workspace.findFiles('plans/**/*.md', 10);
  for (const { uri, relativePath } of planFiles) {
    try {
      const content = (await workspace.readFile(uri)).slice(0, 3000);
      parts.push(`## Plan: ${relativePath}`);
      parts.push(content);
    } catch {
      // Ignore unreadable plan files
    }
  }

  return parts.length > 0
    ? parts.join('\n\n')
    : 'No journey or plan files found in the workspace.';
}
