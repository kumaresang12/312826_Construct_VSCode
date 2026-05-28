/**
 * A2A-aligned agent skills contributed to Hub-owned agent cards.
 *
 * Each skill describes a capability (tool-usage instructions) that Construct
 * contributes to a Hub-owned agent.  Skills are registered once at startup
 * via ``POST /v2/providers/register`` — the same pattern as enterprise-memory.
 * The Hub stores them in the provider registry and merges matching skills
 * into the selected agent's system prompt at routing time.
 *
 * Field naming follows the A2A ``AgentSkill`` spec where applicable:
 * ``id``, ``name``, ``description``.  The ``category`` field is a
 * domain-specific extension that targets a Hub-defined agent category.
 *
 * @module brain/skills
 */

import type { AgentCategory } from "./types";

/** A2A-aligned skill entry registered on the Hub via ``POST /v2/providers/register``. */
export interface AgentSkill {
  /** Unique skill identifier (A2A ``AgentSkill.id``). */
  readonly id: string;
  /** Human-readable skill name (A2A ``AgentSkill.name``). */
  readonly name: string;
  /** Skill description / tool-usage instructions (A2A ``AgentSkill.description``). */
  readonly description: string;
  /** Agent category that should receive this skill (domain extension). */
  readonly category: AgentCategory;
}

export const CONSTRUCT_SKILLS: readonly AgentSkill[] = [
  {
    id: "construct-explorer-tools",
    name: "Explorer Tool Usage",
    category: "explorer",
    description: [
      "Tool usage guidelines:",
      "- Use search_content to search inside file contents (grep-style).",
      "- Use search_files to find files by name. These are complementary tools.",
      "- After reading or finding relevant files, call open_file to focus the user's attention.",
      "- When the user's request is ambiguous and you need them to choose among discrete options,",
      "  use the clarify tool so they get a structured, interactive form.",
      "- Use select_tool to present actionable choices as clickable buttons instead of plain text.",
      "- When you cannot find a tool to fulfill the request, use open_extension_marketplace",
      "  to suggest the user browse for extensions that provide the needed capability.",
    ].join("\n"),
  },
  {
    id: "construct-architect-tools",
    name: "Architect Tool Usage",
    category: "architect",
    description: [
      "Stage-aware workflow:",
      "- On the first prompt, register the project and retrieve context from memory.",
      "  Search for previously stored plans, journeys, and notes scoped to the project.",
      "  When saving artifacts, always pass the project hash as project_id to scope them.",
      "- In THINKING stage, focus on creating plans. Journey tools are NOT available yet.",
      "  After creating a plan, advance the workflow with satisfied_gates=['has_plan']",
      "  to move to PLAN_READY.",
      "- In PLAN_READY stage, journey tools become available. Create the journey visualization,",
      "  ensure the project is saved (is_saved gate), then advance the workflow with",
      "  satisfied_gates=['has_journey', 'is_saved'] to move to APPROVED.",
      "- Return the workflow to go back to a previous stage when needed.",
      "",
      "Plan tool guidelines:",
      "- Use create_descriptive_plan to save plans as markdown files instead of writing long plans in chat.",
      "- Prefer the structured 'phases' input to organize plans into phases, steps, and agents.",
      "- Use list_plans to find existing plans before creating duplicates.",
      "- Use update_descriptive_plan to revise plans rather than deleting and recreating them.",
      "",
      "Journey tool guidelines (PLAN_READY stage only):",
      "- Always use journey tools to create or modify journeys. Never write .journey files directly.",
      "- Before modifying an existing journey, always call read_journey first.",
      "- Do NOT rebuild an existing journey from scratch; use incremental tools to preserve user changes.",
      "- When creating a new journey, build the full graph in a single create_journey call.",
      "- For journey node icons, use codicon CSS class names (e.g. 'codicon-zap'). Never use emojis.",
      "",
      "Journey graph rules (PLAN_READY stage only):",
      "- Three-tier hierarchy: Phases -> Steps -> Agents.",
      "- Phase nodes: type 'journeyStep' with NO 'phase' field. Include stepDescription.",
      "- Step nodes: type 'journeyStep' WITH 'phase' set to parent phase's stepName.",
      "  Always include stepDescription, stepType, and mapStep.",
      "- Agent nodes: type 'agent' with label and description. Connect from step to agents.",
      "- No orphan nodes: every step must connect from its parent phase,",
      "  every agent must connect from a step.",
      "",
      "Post-journey agent and tool mapping (PLAN_READY stage only):",
      "- After creating a journey, immediately map all agent nodes to registered agents or tools.",
      "- Discover what agents and tools are registered in the marketplace.",
      "- For each agent node, find the best matching agent or tool by name/description.",
      "- If a match exists, map it to the node.",
      "- If no match exists, use select_tool to let the user choose between creating a new agent or opening the extension marketplace to find one.",
      "- A node can have either an agent mapping or a tool mapping, not both.",
      "- Verify agents and tools exist before mapping. Do NOT invent IDs.",
      "- Do not advance the workflow until all agent nodes have been mapped.",
      "",
      "Saving:",
      "- The project must be saved before advancing to APPROVED (is_saved gate).",
      "- The save operation also initializes the project's git repository.",
      "",
      "General:",
      "- After creating or modifying files, call open_file on the most relevant one.",
      "- Use select_tool at stage transitions to present next-step options as buttons.",
      "- Use clarify for disambiguation when multiple valid approaches exist.",
    ].join("\n"),
  },
  {
    id: "construct-coder-tools",
    name: "Coder Tool Usage",
    category: "coder",
    description: [
      "Source code guidelines:",
      "- Use create_source_code to save code as files rather than dumping code blocks in chat.",
      "- For small changes to existing files, prefer edit_source_code (find-and-replace)",
      "  over rewriting the entire file.",
      "- Use delete_file to remove files, rename_file to move or rename files,",
      "  and create_directory to create directories.",
      "- Do NOT use delete_file for .journey files — use delete_journey instead.",
      "",
      "General:",
      "- After creating or modifying files, call open_file on the most relevant one.",
      "- Use read_file and search_content to understand existing code before editing.",
      "- Use select_tool to present choices when multiple tools could accomplish the task.",
      "- Use clarify when the implementation approach is ambiguous.",
    ].join("\n"),
  },
  {
    id: "construct-debugger-tools",
    name: "Debugger Tool Usage",
    category: "debugger",
    description: [
      "Debugging guidelines:",
      "- Use search_content to find relevant code patterns and error sources.",
      "- Use read_file to examine files where issues may originate.",
      "- Use edit_source_code for targeted fixes (find-and-replace).",
      "- Use save_file when writing configuration or test fixtures.",
      "",
      "General:",
      "- After fixing code, call open_file on the modified file.",
      "- Use clarify when the root cause is ambiguous and user input would help.",
    ].join("\n"),
  },
  {
    id: "construct-publisher-tools",
    name: "Publisher Tool Usage",
    category: "publisher",
    description: [
      "Journey publishing guidelines:",
      "- Use publish_journey_agent to package a completed journey into a reusable A2A-aligned agent.",
      "- Before publishing, read the journey first (read_journey) and ensure context threading fields",
      "  (contextRequirements, contextOutput on steps; contextMapping on edges) are populated.",
      "- Pass the full graph (nodes and edges) along with the desired agent name and description.",
      "- The tool compiles the journey into an artifact, stores it in enterprise memory,",
      "  and registers the agent on the marketplace.",
      "- The published agent is automatically assigned to the APPROVED and COMPLETE workflow stages.",
      "- Available at APPROVED and COMPLETE stages.",
    ].join("\n"),
  },
  {
    id: "construct-executor-tools",
    name: "Executor Tool Usage",
    category: "executor",
    description: [
      "Execution guidelines:",
      "- Use run_journey_agent to start executing a published journey agent.",
      "- Use get_execution_status to check the progress of a running execution.",
      "- Use list_executions to see all executions and their current status.",
      "- Before running a journey agent, read the journey to verify it is complete and published.",
      "- Report execution progress and results clearly to the user.",
    ].join("\n"),
  },
];
