/**
 * Host-agnostic journey tool factory — shared tool definitions for any host environment.
 * Construct and headless-test both call this factory with their own I/O adapters.
 *
 * Pure module: no VSCode API dependencies.
 *
 * @module journey/tool-factory
 */

import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import { ToolError } from '@anthropic-ai/sdk/lib/tools/ToolError';
import { z } from 'zod';
import { WILDCARD_STAGE, withMeta } from '../tools/meta';
import type { RequestApproval } from '../tools/types';
import { JourneyDomainError } from './errors';
import { journeySchema, type Journey, type JourneyNode } from './schema';
import * as JourneyService from './service';

/** I/O adapter injected by each host environment (VSCode or Node fs). */
export interface JourneyToolDeps {
  /** Read-mutate-write cycle for a journey file at `path` (relative). */
  withJourney: (path: string, mutate: (journey: Journey) => Promise<string>) => Promise<string>;
  /** Read and parse a journey from a relative path. */
  readJourney: (path: string) => Promise<Journey>;
  /** Write raw content to a journey file at a relative path. */
  writeJourney: (path: string, content: string) => Promise<void>;
  /** Ensure the parent directory exists for the given relative path. */
  ensureParentDir: (path: string) => Promise<void>;
  /** Delete the file at a relative path. */
  deleteFile: (path: string) => Promise<void>;
  /** Optional callback to gate destructive operations behind user approval. */
  requestApproval?: RequestApproval;
}

/**
 * Maps domain errors to ToolError so Anthropic toolRunner receives structured failures.
 *
 * @param error - Caught error (may be ToolError, JourneyDomainError, or unknown)
 * @returns ToolError for domain errors, the original for everything else
 * @internal
 */
export function toToolError(error: unknown): Error {
  if (error instanceof ToolError) {
    return error;
  }
  if (error instanceof JourneyDomainError) {
    return new ToolError(error.message);
  }
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Normalizes a raw node object from the LLM:
 * wraps flat properties into a `data` object if `data` is missing,
 * defaults `type` to 'journeyStep' if absent.
 *
 * Does not mutate the input — returns a new object when patching is needed.
 *
 * @param raw - Untyped node object from parsed LLM JSON
 * @returns Properly shaped JourneyNode
 * @internal
 */
export function normalizeNode(raw: Record<string, unknown>): JourneyNode {
  if (raw.data && typeof raw.data === 'object') {
    const patched = raw.type ? raw : { ...raw, type: 'journeyStep' };
    return patched as unknown as JourneyNode;
  }

  const id = raw.id as string;
  const resolvedType = (raw.type as string) ?? 'journeyStep';
  const firstString = (...candidates: unknown[]): string | undefined =>
    candidates.find((c): c is string => typeof c === 'string' && c.length > 0) as
      | string
      | undefined;

  if (resolvedType === 'agent') {
    return {
      id,
      type: 'agent',
      data: {
        label: firstString(raw.label, raw.name, raw.stepName) ?? 'Unnamed',
        description: firstString(raw.description),
        icon: firstString(raw.icon),
        agentType: firstString(raw.agentType),
      },
    };
  }

  return {
    id,
    type: 'journeyStep',
    data: {
      stepName: firstString(raw.stepName, raw.label, raw.name) ?? 'Unnamed',
      stepDescription: firstString(raw.stepDescription, raw.description),
      phase: firstString(raw.phase),
      stepNumber: firstString(raw.stepNumber),
      stepType: firstString(raw.stepType),
    },
  };
}

/**
 * Constructs a JourneyNode from the flat tool input fields.
 * Eliminates the nested discriminated union that LLMs struggle to serialize correctly.
 *
 * @param input - Flat fields from the `add_journey_node` zod schema
 * @returns Properly shaped JourneyNode with nested `data`
 * @internal
 */
export function buildNodeFromFlatInput(input: {
  id: string;
  nodeType: 'agent' | 'journeyStep';
  label: string;
  description?: string;
  icon?: string;
  agentType?: string;
  phase?: string;
  phaseNodeId?: string;
  subPhase?: string;
  stepType?: string;
  mapStep?: string;
  stepNumber?: string;
}): JourneyNode {
  if (input.nodeType === 'agent') {
    return {
      id: input.id,
      type: 'agent',
      data: {
        label: input.label,
        ...(input.description && { description: input.description }),
        ...(input.icon && { icon: input.icon }),
        ...(input.agentType && { agentType: input.agentType }),
      },
    };
  }
  return {
    id: input.id,
    type: 'journeyStep',
    data: {
      stepName: input.label,
      ...(input.description && { stepDescription: input.description }),
      ...(input.phase && { phase: input.phase }),
      ...(input.phaseNodeId && { phaseNodeId: input.phaseNodeId }),
      ...(input.subPhase && { subPhase: input.subPhase }),
      ...(input.stepType && { stepType: input.stepType }),
      ...(input.mapStep && { mapStep: input.mapStep }),
      ...(input.stepNumber && { stepNumber: input.stepNumber }),
    },
  };
}

/**
 * Creates journey tool definitions using the provided I/O deps.
 * Both Construct and headless-test call this with their own adapters.
 *
 * @param deps - Host-specific I/O implementations (filesystem, approval)
 * @returns Array of `betaZodTool` instances with `_meta` for Hub policy
 */
export function createJourneyToolDefinitions(deps: JourneyToolDeps) {
  const { withJourney, readJourney, writeJourney, ensureParentDir, deleteFile, requestApproval } =
    deps;

  const withErrorMapping = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      throw toToolError(error);
    }
  };

  const readJourneyTool = betaZodTool({
    name: 'read_journey',
    description:
      'Read the current contents of a .journey file. ' +
      'ALWAYS call this before adding, updating, or removing nodes. ' +
      'You MUST inspect existing node IDs and stepName values before making changes — ' +
      'this prevents creating duplicate phases or subphases when the user asks to add a step to an existing one.',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
    }),
    run: async (input) =>
      withErrorMapping(async () => {
        const journey = await readJourney(input.path);
        return JSON.stringify(journey, null, 2);
      }),
  });

  const createJourneyTool = betaZodTool({
    name: 'create_journey',
    description:
      'Create a new .journey file to visualize a workflow as a hierarchical directed graph.\n\n' +
      'IMPORTANT: You MUST pass nodes and edges in this call. Empty journeys are rejected.\n\n' +
      'NODE ID RULES (CRITICAL — duplicate IDs break the graph):\n' +
      '- Every node MUST have a globally unique ID across the ENTIRE journey.\n' +
      '- Use the pattern: <phase-slug>-<role> e.g. "p1-governance", "p2-governance", "p3-governance".\n' +
      '- NEVER reuse an ID. Two subphases with the same display name in different phases\n' +
      '  MUST have different IDs (e.g. p2-governance vs p3-governance).\n' +
      '- SubPhase IDs: sp-<phase-number>-<slug> e.g. "sp-2-governance", "sp-3-governance".\n' +
      '- Step IDs: st-<phase-number>-<subphase-slug>-<step-number> e.g. "st-2-gov-1".\n\n' +
      'LOGICAL JOURNEY STRUCTURE:\n' +
      'Journeys use a four-tier hierarchy: Phases -> SubPhases -> Steps -> Agents.\n\n' +
      'PHASE NODES (top-level stages):\n' +
      "- Use type 'journeyStep' with NO 'phase' field and NO 'subPhase' field in data.\n" +
      "- Represent top-level stages (e.g. 'Phase 1: Discovery', 'Phase 2: Execution').\n" +
      '- Connect phases to each other with flow edges to form the vertical journey spine.\n\n' +
      'SUBPHASE NODES (groups within a phase):\n' +
      "- Use type 'journeyStep' with 'subPhase' set to the subphase name, but NO 'phase' field.\n" +
      "- Represent a named group of steps inside a phase (e.g. 'Assessment', 'Planning').\n" +
      '- Connect: parent phase -> first subphase, then subphase -> next subphase in order.\n' +
      '- Also connect the parent phase to each subphase with a fan edge.\n\n' +
      'STEP NODES (activities within a subphase):\n' +
      "- Use type 'journeyStep' WITH 'phase' set to the parent subphase's stepName.\n" +
      "- Represent concrete activities (e.g. 'Gather data', 'Define approach').\n" +
      '- Always include stepDescription, stepType (e.g. Research, Analysis), and mapStep.\n' +
      '- Connect from the parent subphase to each step with flow edges.\n\n' +
      'AGENT NODES:\n' +
      "- Use type 'agent' with a label and description.\n" +
      '- Connect from a step to its agents with flow edges.\n\n' +
      'PARALLEL STEPS:\n' +
      '- To represent parallel work, connect one step to multiple sibling steps, ' +
      'then connect all siblings to the same downstream step.\n\n' +
      'Example:\n' +
      '{ nodes: [{ id: "p1", type: "journeyStep", data: { stepName: "Discovery", stepDescription: "Initial research and exploration" } }, ' +
      '{ id: "s1", type: "journeyStep", data: { stepName: "Gather data", stepDescription: "Collect relevant datasets and sources", stepType: "Research", mapStep: "Discovery", phase: "Discovery" } }, ' +
      '{ id: "s2", type: "journeyStep", data: { stepName: "Define approach", stepDescription: "Outline methodology and strategy", stepType: "Analysis", mapStep: "Discovery", phase: "Discovery" } }, ' +
      '{ id: "a1", type: "agent", data: { label: "Research Agent", description: "Gathers and synthesizes information" } }, ' +
      '{ id: "a2", type: "agent", data: { label: "Analysis Agent", description: "Analyzes data and produces insights" } }, ' +
      '{ id: "p2", type: "journeyStep", data: { stepName: "Execution", stepDescription: "Carry out the planned activities" } }], ' +
      'edges: [{ id: "e-p1-s1", source: "p1", target: "s1" }, ' +
      '{ id: "e-p1-s2", source: "p1", target: "s2" }, ' +
      '{ id: "e-s1-a1", source: "s1", target: "a1" }, ' +
      '{ id: "e-s1-a2", source: "s1", target: "a2" }, ' +
      '{ id: "e-p1-p2", source: "p1", target: "p2" }] }',
    inputSchema: z.object({
      path: z.string().describe('Relative path for the .journey file (must end with .journey)'),
      name: z.string().optional().describe('Display name for the journey'),
      title: z.string().optional().describe('Display name for the journey (alias for name)'),
      nodes: z
        .union([z.array(z.any()), z.string()])
        .optional()
        .describe('Initial nodes (array or JSON string). REQUIRED — at least 1 node.'),
      edges: z
        .union([z.array(z.any()), z.string()])
        .optional()
        .describe('Initial edges (array or JSON string). Expected when nodes > 1.'),
    }),
    run: async (input) =>
      withErrorMapping(async () => {
        const journeyName = input.name ?? input.title ?? 'Untitled Journey';
        const rawNodes =
          typeof input.nodes === 'string' ? JSON.parse(input.nodes) : (input.nodes ?? []);
        const rawEdges =
          typeof input.edges === 'string' ? JSON.parse(input.edges) : (input.edges ?? []);

        const normalizedNodes = (rawNodes as Record<string, unknown>[]).map(normalizeNode);

        // Enforce unique node IDs — return a clear error so the LLM fixes them before retrying.
        const seenIds = new Set<string>();
        const dupes: string[] = [];
        for (const node of normalizedNodes) {
          if (seenIds.has(node.id)) dupes.push(node.id);
          else seenIds.add(node.id);
        }
        if (dupes.length > 0) {
          const list = [...new Set(dupes)].map((id) => `"${id}"`).join(', ');
          throw new ToolError(
            `Duplicate node IDs: [${list}]. Every node must have a globally unique ID. ` +
            'Use the pattern sp-<phaseNumber>-<slug> for subphases (e.g. "sp-2-governance" vs "sp-3-governance") ' +
            'and update all edges that reference the renamed IDs, then retry create_journey.'
          );
        }

        const journey: Journey = {
          name: journeyName,
          nodes: normalizedNodes,
          edges: rawEdges,
        };
        journeySchema.parse(journey);
        JourneyService.validateJourney(journey);

        if (requestApproval) {
          const nodeCount = journey.nodes.length;
          const edgeCount = journey.edges.length;
          await requestApproval(
            `Create journey "${journeyName}" at ${input.path} with ${nodeCount} node(s) and ${edgeCount} edge(s)?`
          );
        }

        await ensureParentDir(input.path);
        await writeJourney(input.path, JSON.stringify(journey, null, 2));

        const agentNodes = journey.nodes.filter(
          (n): n is JourneyNode & { type: 'agent'; data: { label: string } } => n.type === 'agent'
        );
        const agentSummary =
          agentNodes.length > 0
            ? `\n\nAgent nodes to map:\n` +
              agentNodes.map((n) => `- ${n.id}: "${n.data.label}"`).join('\n') +
              `\n\nIMPORTANT: Immediately discover registered marketplace agents and available tools. ` +
              `For each agent node above, find the best matching agent or tool by name/description. ` +
              `If a match exists, map it to the node. ` +
              `If no match exists, create a new agent and then map it. ` +
              `A node can have either an agent mapping or a tool mapping, not both.`
            : '';
        return `Created journey "${journeyName}" at ${input.path}${agentSummary}`;
      }),
  });

  const addJourneyNode = betaZodTool({
    name: 'add_journey_node',
    description:
      'Add a node to an existing .journey file. Optionally auto-connects from the last node via a flow edge.\n\n' +
      'CRITICAL — ALWAYS READ FIRST:\n' +
      'Before adding any node, call read_journey to see the current nodes. Identify existing phase and subphase node IDs and their stepName values. Never create a new subphase or phase node when the user asks to add a step — add the step inside an EXISTING subphase by setting "phase" to the existing subphase\'s stepName.\n\n' +
      'LOGICAL JOURNEY CONVENTION:\n' +
      "- Phase nodes: use nodeType 'journeyStep' with NO 'phase' and NO 'subPhase' field (they ARE the phase). Include stepDescription.\n" +
      "- SubPhase nodes: use nodeType 'journeyStep' with 'subPhase' set to the subphase name, NO 'phase' field. Include stepDescription. Connect phase → subphase → next subphase.\n" +
      "- Step nodes: use nodeType 'journeyStep' WITH 'phase' set to the parent subphase's exact stepName (copy it verbatim from read_journey output). Include stepDescription, stepType, and mapStep.\n" +
      "- Agent nodes: use nodeType 'agent' with label and description.\n\n" +
      'ADDING A STEP (most common case):\n' +
      '1. Call read_journey first.\n' +
      '2. Find the subphase node the user mentioned (match by stepName or description).\n' +
      '3. Create a step node with nodeType=journeyStep, phase=<that subphase stepName>.\n' +
      '4. Add an edge from the subphase node to the new step node.\n' +
      'Do NOT create a new subphase node unless the user explicitly says "add a new sub-phase".',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      id: z.string().describe('Unique node ID'),
      nodeType: z.enum(['agent', 'journeyStep']).describe("Node type: 'agent' or 'journeyStep'"),
      label: z
        .string()
        .describe('Display label (used as data.label for agents, data.stepName for steps)'),
      description: z
        .string()
        .optional()
        .describe('Node description (data.description for agents, data.stepDescription for steps)'),
      icon: z
        .string()
        .optional()
        .describe('Codicon CSS class name (e.g. codicon-hubot). Agents only.'),
      agentType: z
        .string()
        .optional()
        .describe('e.g. conversational, reactive, autonomous. Agents only.'),
      phase: z
        .string()
        .optional()
        .describe(
          "Parent subphase's stepName (display name). Step nodes only (omit for phase and subphase nodes)."
        ),
      phaseNodeId: z
        .string()
        .optional()
        .describe(
          "Node ID of the parent subphase node (from read_journey). ALWAYS set this on step nodes — " +
          "it prevents collisions when two subphases share the same display name. " +
          "Set both 'phase' (display name) and 'phaseNodeId' (node ID) together."
        ),
      subPhase: z
        .string()
        .optional()
        .describe(
          "SubPhase name. Set this (and omit 'phase') when creating a subphase node that groups steps. Omit for top-level phase nodes and for step nodes."
        ),
      stepType: z
        .string()
        .optional()
        .describe('Step categorization (e.g. Research, Analysis). Steps only.'),
      mapStep: z
        .string()
        .optional()
        .describe('Link to parent subphase or preceding step name. Steps only.'),
      stepNumber: z.string().optional().describe("Step number (e.g. '1', '2a'). Steps only."),
      autoConnect: z
        .boolean()
        .optional()
        .describe('If true, adds a flow edge from the last node to this one'),
    }),
    run: async (input) => {
      const node = buildNodeFromFlatInput(input);
      return withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          JourneyService.addNode(journey, node, input.autoConnect);
          return `Added node "${node.id}" to ${input.path}`;
        })
      );
    },
  });

  const updateJourneyNode = betaZodTool({
    name: 'update_journey_node',
    description: 'Update the data of an existing node in a .journey file',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      nodeId: z.string().describe('ID of the node to update'),
      data: z
        .record(z.string(), z.unknown())
        .describe("Data fields to merge into the node's existing data"),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          JourneyService.updateNode(journey, input.nodeId, input.data);
          return `Updated node "${input.nodeId}" in ${input.path}`;
        })
      ),
  });

  const removeJourneyNode = betaZodTool({
    name: 'remove_journey_node',
    description: 'Remove a node and all its connected edges from a .journey file',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      nodeId: z.string().describe('ID of the node to remove'),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          JourneyService.removeNode(journey, input.nodeId);
          return `Removed node "${input.nodeId}" and its edges from ${input.path}`;
        })
      ),
  });

  const addJourneyEdge = betaZodTool({
    name: 'add_journey_edge',
    description:
      'Add a flow edge between two nodes in a .journey file.\n\n' +
      'LOGICAL JOURNEY EDGE PATTERNS:\n' +
      '- Phase-to-Phase: forms the vertical journey spine.\n' +
      '- Phase-to-Step: horizontal decomposition into activities.\n' +
      '- Step-to-Agent: assigns an agent to a step.\n' +
      '- Step-to-Step: parallel fork/join (one step fans out to ' +
      'multiple sibling steps that converge on a shared downstream step).',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      source: z.string().describe('Source node ID'),
      target: z.string().describe('Target node ID'),
      label: z.string().optional().describe('Optional edge label'),
      condition: z.string().optional().describe('Optional branch condition'),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          JourneyService.addEdge(journey, input);
          return `Added edge from "${input.source}" to "${input.target}" in ${input.path}`;
        })
      ),
  });

  const updateJourneyEdge = betaZodTool({
    name: 'update_journey_edge',
    description:
      'Update properties of an existing edge in a .journey file. Can change label or condition.',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      edgeId: z.string().describe('ID of the edge to update'),
      label: z.string().optional().describe('New edge label'),
      condition: z.string().optional().describe('New branch condition'),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          JourneyService.updateEdge(journey, input);
          return `Updated edge "${input.edgeId}" in ${input.path}`;
        })
      ),
  });

  const removeJourneyEdge = betaZodTool({
    name: 'remove_journey_edge',
    description: 'Remove an edge from a .journey file',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      edgeId: z.string().describe('ID of the edge to remove'),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          JourneyService.removeEdge(journey, input.edgeId);
          return `Removed edge "${input.edgeId}" from ${input.path}`;
        })
      ),
  });

  const deleteJourneyTool = betaZodTool({
    name: 'delete_journey',
    description: 'Delete a .journey file from the workspace',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file to delete'),
    }),
    run: async (input) =>
      withErrorMapping(async () => {
        if (requestApproval) {
          await requestApproval(`Delete journey file "${input.path}"?`);
        }
        await deleteFile(input.path);
        return `Deleted journey file at ${input.path}`;
      }),
  });

  const clearJourneyTool = betaZodTool({
    name: 'clear_journey',
    description: 'Remove all nodes and edges from a .journey file, keeping the file and its name',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file to clear'),
    }),
    run: async (input) =>
      withErrorMapping(async () => {
        if (requestApproval) {
          await requestApproval(`Clear all nodes and edges from journey at "${input.path}"?`);
        }
        return withJourney(input.path, async (journey) => {
          JourneyService.clearJourney(journey);
          return `Cleared all nodes and edges from "${journey.name}" at ${input.path}`;
        });
      }),
  });

  const approveJourneyNode = betaZodTool({
    name: 'approve_journey_node',
    description:
      "Approve a journey node (step or agent) by setting its status to 'approved'. " +
      'Also records a history entry with the approval timestamp. ' +
      'Works on any node type (journeyStep or agent).',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      nodeId: z.string().describe('ID of the node to approve'),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          JourneyService.approveStep(journey, input.nodeId);
          return `Approved node "${input.nodeId}" in ${input.path}`;
        })
      ),
  });

  const mapJourneyAgent = betaZodTool({
    name: 'map_journey_agent',
    description:
      'Map an agent to a journey agent node by setting its agentMapping field. ' +
      "Only nodes of type 'agent' are valid targets — step and phase nodes cannot receive mappings. " +
      'Records a history entry. Replaces any existing agent mapping on the node.\n\n' +
      'IMPORTANT: Only map agents that are already registered in the marketplace. ' +
      'Verify the agent exists before calling this tool. ' +
      'If no matching agent exists, create one first.',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      nodeId: z
        .string()
        .describe("ID of the agent node to map the agent to (must be type 'agent')"),
      agentId: z.string().describe('Unique identifier of the agent'),
      agentName: z.string().optional().describe('Display name of the agent'),
      category: z.string().optional().describe('Agent category (e.g. Strategy, Creative)'),
      provider: z.string().optional().describe('AI provider (e.g. Google, OpenAI, Anthropic)'),
      model: z.string().optional().describe('Model name (e.g. Gemini, GPT-4, Claude)'),
      cost: z.string().optional().describe('Cost description (e.g. $29 Per Month)'),
      rating: z.number().optional().describe('Agent rating (0-5)'),
      about: z.string().optional().describe('Agent description text'),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          const { path: _path, ...mapping } = input;
          JourneyService.mapAgent(journey, input.nodeId, mapping);
          const name = input.agentName ?? input.agentId;
          return `Mapped agent "${name}" to node "${input.nodeId}" in ${input.path}`;
        })
      ),
  });

  const removeJourneyAgentMapping = betaZodTool({
    name: 'remove_journey_agent_mapping',
    description:
      'Remove the agent mapping from a journey agent node. ' +
      "Only nodes of type 'agent' are valid targets. " +
      'Records a history entry. Fails if the node has no agent mapping.',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      nodeId: z
        .string()
        .describe("ID of the agent node to remove the agent mapping from (must be type 'agent')"),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          JourneyService.removeAgentMapping(journey, input.nodeId);
          return `Removed agent mapping from node "${input.nodeId}" in ${input.path}`;
        })
      ),
  });

  const mapJourneyTool = betaZodTool({
    name: 'map_journey_tool',
    description:
      'Map a tool (MCP) to a journey agent node by setting its toolMapping field. ' +
      "Only nodes of type 'agent' are valid targets — step and phase nodes cannot receive mappings. " +
      'Records a history entry. Replaces any existing tool mapping on the node.\n\n' +
      'IMPORTANT: Only map tools that are already registered in the marketplace. ' +
      'Verify the tool exists before calling this tool. ' +
      'A node can have either an agent mapping or a tool mapping, not both.',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      nodeId: z.string().describe("ID of the agent node to map the tool to (must be type 'agent')"),
      toolId: z.string().describe('Unique identifier of the tool (e.g. mcp__server__tool)'),
      toolName: z.string().optional().describe('Display name of the tool'),
      serverName: z.string().optional().describe('MCP server name'),
      description: z.string().optional().describe('What the tool does'),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          const { path: _path, ...mapping } = input;
          JourneyService.mapTool(journey, input.nodeId, mapping);
          const name = input.toolName ?? input.toolId;
          return `Mapped tool "${name}" to node "${input.nodeId}" in ${input.path}`;
        })
      ),
  });

  const removeJourneyToolMapping = betaZodTool({
    name: 'remove_journey_tool_mapping',
    description:
      'Remove the tool mapping from a journey agent node. ' +
      "Only nodes of type 'agent' are valid targets. " +
      'Records a history entry. Fails if the node has no tool mapping.',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      nodeId: z
        .string()
        .describe("ID of the agent node to remove the tool mapping from (must be type 'agent')"),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          JourneyService.removeToolMapping(journey, input.nodeId);
          return `Removed tool mapping from node "${input.nodeId}" in ${input.path}`;
        })
      ),
  });

  const addJourneyUser = betaZodTool({
    name: 'add_journey_user',
    description:
      "Add a user to a journey step node's assignedUsers list. " +
      'Records a history entry. Fails if the user is already assigned.',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      nodeId: z.string().describe('ID of the step node to add the user to'),
      name: z.string().describe('User display name'),
      email: z.string().optional().describe('User email address'),
      role: z.string().optional().describe('Role (e.g. Owner, Contributor, Reviewer)'),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          JourneyService.addUser(journey, input.nodeId, {
            name: input.name,
            email: input.email,
            role: input.role,
          });
          return `Added user "${input.name}" to node "${input.nodeId}" in ${input.path}`;
        })
      ),
  });

  const removeJourneyUser = betaZodTool({
    name: 'remove_journey_user',
    description:
      "Remove a user from a journey step node's assignedUsers list by name. " +
      'Records a history entry. Fails if the user is not assigned to the node.',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the .journey file'),
      nodeId: z.string().describe('ID of the step node to remove the user from'),
      userName: z.string().describe('Name of the user to remove'),
    }),
    run: async (input) =>
      withErrorMapping(async () =>
        withJourney(input.path, async (journey) => {
          JourneyService.removeUser(journey, input.nodeId, input.userName);
          return `Removed user "${input.userName}" from node "${input.nodeId}" in ${input.path}`;
        })
      ),
  });

  const PLAN_READY_ONLY = ['PLAN_READY'] as const;

  return [
    withMeta(readJourneyTool, {
      stages: [WILDCARD_STAGE],
      gate: { satisfies: 'has_journey', markers: ['nodes', 'edges'] },
    }),
    withMeta(createJourneyTool, {
      stages: PLAN_READY_ONLY,
      categories: ['architect'],
      gate: { satisfies: 'has_journey', markers: ['created journey'] },
      instruction:
        'After creating a journey, immediately follow up with agent and tool mapping: ' +
        '1) Discover registered marketplace agents and available tools. ' +
        '2) For each agent node, find the best matching agent or tool by name/description. ' +
        '3) If a match exists, map it to the node. ' +
        '4) If no match exists, create a new agent and then map it. ' +
        'A node can have either an agent mapping or a tool mapping, not both.',
    }),
    withMeta(addJourneyNode, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(updateJourneyNode, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(removeJourneyNode, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(addJourneyEdge, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(updateJourneyEdge, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(removeJourneyEdge, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(deleteJourneyTool, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(clearJourneyTool, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(approveJourneyNode, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(mapJourneyAgent, {
      stages: PLAN_READY_ONLY,
      categories: ['architect'],
      instruction:
        "Map a registered agent to a journey agent node (type 'agent'). " +
        'Step and phase nodes cannot receive mappings. ' +
        'Verify the agent exists in the marketplace before mapping. ' +
        'If no matching agent exists, create one first, then map it.',
    }),
    withMeta(removeJourneyAgentMapping, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(mapJourneyTool, {
      stages: PLAN_READY_ONLY,
      categories: ['architect'],
      instruction:
        "Map an MCP tool to a journey agent node (type 'agent'). " +
        'Step and phase nodes cannot receive mappings. ' +
        'Verify the tool exists in the marketplace before mapping. ' +
        'A node can have either an agent mapping or a tool mapping, not both.',
    }),
    withMeta(removeJourneyToolMapping, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(addJourneyUser, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
    withMeta(removeJourneyUser, { stages: PLAN_READY_ONLY, categories: ['architect'] }),
  ];
}
