/**
 * Global behavioral instructions for the LLM system prompt.
 *
 * Stage-specific instructions (stage order, per-stage behavior, tool gating)
 * are owned exclusively by the Integration Hub and injected via its reasoning
 * policy.  This module contains only stage-agnostic behavioral rules.
 *
 * First-prompt registration mandate is owned by the Integration Hub so it can
 * be positioned at the very top of the final system prompt (before the agent
 * persona).  Construct signals first-prompt state via ``_isFirstPrompt`` and
 * ``_projectHash`` in ``extraBody``.
 *
 * Foreign tool names are intentionally omitted — each tool carries its own
 * usage guidance via `_meta.instruction`, which the Hub injects automatically.
 *
 * @module brain/instructions
 */

const BASE_INSTRUCTIONS = [
  'When a tool can advance or complete a task, prefer calling it over describing what could be done. ' +
    'Chain multiple tool calls when needed to complete a task end-to-end.',
  'Be proactive: explore the workspace and find relevant data before asking the user. ' +
    'Understand the project structure, locate specific files, find code patterns, and examine ' +
    'file contents. Only ask the user for information you cannot find or are genuinely uncertain about.',
  'Do not use emojis in your responses.',
];

/**
 * Builds the global system instructions with the project hash injected so the
 * LLM can pass it to workflow and memory tools that require a project identifier.
 *
 * @param projectHash - Deterministic project hash computed from name + createdAt
 * @returns Concatenated instruction string for the system prompt
 */
export function buildGlobalInstructions(projectHash: string): string {
  const hashInstructions = projectHash
    ? [
        `Your project hash is: ${projectHash}`,
        'Pass this hash to workflow and memory tools that require a project identifier. ' +
          'When saving memories, pass the hash as project_id to scope them to this project.',
      ]
    : [];

  return [...hashInstructions, ...BASE_INSTRUCTIONS].join('\n\n');
}
