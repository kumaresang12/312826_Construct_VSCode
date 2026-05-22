/**
 * Converts an IH v3 execution_payload into a Journey document.
 *
 * The execution_payload is produced by WorkflowMatchingService and arrives
 * via the `execution_payload_ready` SSE event. Each entry in `matches[]`
 * maps to one `journeyStep` node; sequential edges connect the steps.
 *
 * @module journey/from-execution-payload
 */

import type { Journey, JourneyEdge, JourneyNode } from './schema';

// ---------------------------------------------------------------------------
// Helper function to get the appropriate icon for an agent
// ---------------------------------------------------------------------------

function getAgentIcon(agentId?: string): string {
  if (!agentId) { return 'codicon-hubot'; }
  if (agentId.startsWith('planner-gwp-'))  { return 'codicon-list-tree'; }
  if (agentId.startsWith('codegen-gwp-'))  { return 'codicon-file-code'; }
  if (agentId.startsWith('builder-gwp-'))  { return 'codicon-package'; }
  if (agentId.startsWith('tester-gwp-'))   { return 'codicon-beaker'; }
  return 'codicon-hubot';
}

// ---------------------------------------------------------------------------
// Internal types for execution_payload match entries
// ---------------------------------------------------------------------------

interface AgentMeta {
  agentId?: string;
  // v3 flat fields
  agentName?: string;
  agentType?: string;
  provider?: string;
  description?: string;
  namespace?: string;
  // v4 nested fields
  agentCard?: { name?: string };
  runtime?: { type?: string };
}

interface ToolMeta {
  toolName?: string; // v3
  tool_name?: string; // v4
  description?: string;
  score?: number;
}

interface MatchEntry {
  // Step identity
  phase?: string;
  subPhase?: string; // v4 sub-phase within a phase
  stepNumber?: string;
  step_number?: string; // renamed by workflow_plan_parser
  stepName?: string;
  step_name?: string; // renamed by workflow_plan_parser
  stepDescription?: string;
  step_description?: string; // renamed by workflow_plan_parser
  // Skills & matching metadata
  skills?: string[];
  inferredSkills?: string[];
  justification?: string;
  dependsOn?: string[];
  isParallelizable?: boolean;
  // v3/v4 single-shot fields
  primaryAgent?: AgentMeta;
  primaryTool?: ToolMeta | null;
  // v2 hybrid legacy fields (may also appear in v3 execution events)
  matchedAgentId?: string;
  matchedAgentName?: string;
  agentMetadata?: AgentMeta;
}

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

/**
 * Build a {@link Journey} from an execution_payload received via
 * `execution_payload_ready` SSE event.
 *
 * Node structure produced (3-level hierarchy):
 * - One `journeyStep` without `phase` or `subPhase` per unique phase → `phaseNode` (teal header).
 * - One `journeyStep` with `subPhase` but no `phase` per unique sub-phase → `subPhaseNode` (grey header).
 * - One `journeyStep` with `phase` per match → `stepNode` (activity card).
 * - One `agent` node per match that has a `primaryAgent` → `agentLogical` (circular) node.
 *
 * Edge structure:
 * - Phase headers chain vertically: phase-1 → subphase-1-1 → subphase-1-2 → phase-2 → …
 * - Each sub-phase fans right to its step nodes.
 * - Each step with an agent gets an edge step → agent.
 *
 * Backward-compatible: if no `subPhase` field is present the output degrades
 * gracefully to the old 2-level phase → step structure.
 *
 * @param workflowId - Used as the Journey name and for file naming
 * @param payload - The `execution_payload` dict from the SSE event data
 * @returns A valid Journey document
 */
export function buildJourneyFromPayload(
  workflowId: string,
  payload: Record<string, unknown>,
  title?: string
): Journey {
  const rawMatches = payload['matches'];
  const matches: MatchEntry[] = Array.isArray(rawMatches) ? (rawMatches as MatchEntry[]) : [];

  const hasSubPhases = matches.some((m) => m.subPhase);

  if (hasSubPhases) {
    return buildJourneyThreeLevel(workflowId, matches, title);
  }
  return buildJourneyTwoLevel(workflowId, matches, title);
}

// ---------------------------------------------------------------------------
// 2-level builder (legacy: phase → step)
// ---------------------------------------------------------------------------

function resolveAgentMeta(match: MatchEntry): {
  agentId: string | undefined;
  agentName: string | undefined;
  agentType: string | undefined;
  provider: string | undefined;
  description: string | undefined;
  namespace: string | undefined;
} {
  const agentSrc: AgentMeta | undefined = match.primaryAgent ?? match.agentMetadata;
  return {
    agentId: agentSrc?.agentId ?? match.matchedAgentId,
    // v4: agentCard.name, v3: agentName, legacy: matchedAgentName
    agentName: agentSrc?.agentCard?.name ?? agentSrc?.agentName ?? match.matchedAgentName,
    // v4: runtime.type, v3: agentType
    agentType: agentSrc?.runtime?.type ?? agentSrc?.agentType,
    provider: agentSrc?.provider,
    description: agentSrc?.description,
    namespace: agentSrc?.namespace,
  };
}

function resolveToolName(tool: ToolMeta | null | undefined): string | undefined {
  if (!tool) {
    return undefined;
  }
  return tool.tool_name ?? tool.toolName;
}

function buildJourneyTwoLevel(workflowId: string, matches: MatchEntry[], title?: string): Journey {
  // ── Group matches by phase (preserving first-seen order) ─────────────────
  const phaseOrder: string[] = [];
  const phaseToMatches = new Map<string, Array<{ match: MatchEntry; idx: number }>>();

  matches.forEach((match, i) => {
    const phaseName = match.phase ?? '';
    if (!phaseToMatches.has(phaseName)) {
      phaseToMatches.set(phaseName, []);
      phaseOrder.push(phaseName);
    }
    phaseToMatches.get(phaseName)!.push({ match, idx: i });
  });

  // ── Build all node and edge arrays ────────────────────────────────────────
  const phaseNodes: JourneyNode[] = [];
  const stepNodes: JourneyNode[] = [];
  const agentNodes: JourneyNode[] = [];
  const toolNodes: JourneyNode[] = [];
  const phaseChainEdges: JourneyEdge[] = [];
  const phaseStepEdges: JourneyEdge[] = [];
  const agentEdges: JourneyEdge[] = [];
  const toolEdges: JourneyEdge[] = [];

  phaseOrder.forEach((phaseName, phaseIdx) => {
    const phaseId = `phase-${phaseIdx + 1}`;

    if (phaseName) {
      phaseNodes.push({
        id: phaseId,
        type: 'journeyStep',
        data: { stepName: phaseName, status: 'pending' },
      });
      if (phaseIdx > 0) {
        phaseChainEdges.push({
          id: `e-phase-${phaseIdx}-phase-${phaseIdx + 1}`,
          source: `phase-${phaseIdx}`,
          target: phaseId,
        });
      }
    }

    phaseToMatches.get(phaseName)!.forEach(({ match, idx }) => {
      const { agentId, agentName, agentType, provider, description, namespace } = resolveAgentMeta(match);
      const stepId = `step-${idx + 1}`;
      const nodeData: JourneyNode['data'] = {
        phase: phaseName || undefined,
        stepNumber: match.stepNumber ?? match.step_number,
        stepName: match.stepName ?? match.step_name,
        stepDescription: match.stepDescription ?? match.step_description,
        status: 'pending',
        inferredSkills: match.skills ?? match.inferredSkills,
      };

      if (agentId) {
        (nodeData as Record<string, unknown>)['agentMapping'] = {
          agentId,
          agentName,
          namespace,
          category: agentType,
          provider,
          about: description,
        };
      }

      stepNodes.push({ id: stepId, type: 'journeyStep', data: nodeData });

      if (phaseName) {
        phaseStepEdges.push({ id: `e-${phaseId}-${stepId}`, source: phaseId, target: stepId });
      }

      if (agentId) {
        const agentNodeId = `agent-${idx + 1}`;
        agentNodes.push({
          id: agentNodeId,
          type: 'agent',
          data: {
            label: agentName ?? agentId ?? 'Agent',
            description,
            icon: getAgentIcon(agentId),
            agentType,
            agentMapping: {
              agentId,
              agentName,
              namespace,
              category: agentType,
              provider,
              about: description,
            },
          },
        });
        agentEdges.push({ id: `e-${stepId}-${agentNodeId}`, source: stepId, target: agentNodeId });
      }

      const toolName = resolveToolName(match.primaryTool);
      if (!agentId && toolName) {
        const tool = match.primaryTool!;
        const toolNodeId = `tool-${idx + 1}`;
        toolNodes.push({
          id: toolNodeId,
          type: 'tool',
          data: {
            label: toolName,
            description: tool.description,
            icon: 'codicon-tools',
            toolName,
            score: tool.score,
          },
        });
        toolEdges.push({ id: `e-${stepId}-${toolNodeId}`, source: stepId, target: toolNodeId });
      }
    });
  });

  return {
    name: title ?? `Workflow ${workflowId}`,
    workflowId,
    nodes: [...phaseNodes, ...stepNodes, ...agentNodes, ...toolNodes],
    edges: [...phaseChainEdges, ...phaseStepEdges, ...agentEdges, ...toolEdges],
  };
}

// ---------------------------------------------------------------------------
// 3-level builder (v4: phase → subPhase → step)
// ---------------------------------------------------------------------------

function buildJourneyThreeLevel(
  workflowId: string,
  matches: MatchEntry[],
  title?: string
): Journey {
  // ── 3-level grouping (preserving insertion order) ─────────────────────────
  const phaseOrder: string[] = [];
  // phase → ordered subphase names
  const phaseSubPhases = new Map<string, string[]>();
  // subphase key → ordered match entries
  const subPhaseKey = (phase: string, sub: string) => `${phase}||${sub}`;
  const subPhaseMatches = new Map<string, Array<{ match: MatchEntry; idx: number }>>();

  matches.forEach((match, i) => {
    const phaseName = match.phase ?? '';
    const subName = match.subPhase ?? '';

    if (!phaseSubPhases.has(phaseName)) {
      phaseSubPhases.set(phaseName, []);
      phaseOrder.push(phaseName);
    }

    const subList = phaseSubPhases.get(phaseName)!;
    if (!subList.includes(subName)) {
      subList.push(subName);
    }

    const key = subPhaseKey(phaseName, subName);
    if (!subPhaseMatches.has(key)) {
      subPhaseMatches.set(key, []);
    }
    subPhaseMatches.get(key)!.push({ match, idx: i });
  });

  // ── Build nodes and edges ─────────────────────────────────────────────────
  const phaseNodes: JourneyNode[] = [];
  const subPhaseNodes: JourneyNode[] = [];
  const stepNodes: JourneyNode[] = [];
  const agentNodes: JourneyNode[] = [];
  const toolNodes: JourneyNode[] = [];
  const chainEdges: JourneyEdge[] = []; // vertical: phase→subphase, subphase→subphase, subphase→phase
  const subPhaseStepEdges: JourneyEdge[] = [];
  const agentEdges: JourneyEdge[] = [];
  const toolEdges: JourneyEdge[] = [];

  // Track the "last node in the vertical chain" to connect phases and sub-phases
  let lastChainId: string | null = null;

  phaseOrder.forEach((phaseName, phaseIdx) => {
    const phaseId = `phase-${phaseIdx + 1}`;

    // Phase header node — no phase/subPhase fields → phaseNode
    if (phaseName) {
      phaseNodes.push({
        id: phaseId,
        type: 'journeyStep',
        data: { stepName: phaseName, status: 'pending' },
      });
    }

    // Chain previous tail → this phase
    if (lastChainId && phaseName) {
      chainEdges.push({
        id: `e-chain-${lastChainId}-${phaseId}`,
        source: lastChainId,
        target: phaseId,
      });
    }
    if (phaseName) {
      lastChainId = phaseId;
    }

    const subList = phaseSubPhases.get(phaseName) ?? [];
    subList.forEach((subName, subIdx) => {
      const subId = `subphase-${phaseIdx + 1}-${subIdx + 1}`;

      // Sub-phase header node — has subPhase but no phase → subPhaseNode
      subPhaseNodes.push({
        id: subId,
        type: 'journeyStep',
        data: { subPhase: subName, stepName: subName, status: 'pending' },
      });

      // Chain previous tail → this subphase
      if (lastChainId) {
        chainEdges.push({
          id: `e-chain-${lastChainId}-${subId}`,
          source: lastChainId,
          target: subId,
        });
      }
      lastChainId = subId;

      // Step nodes belonging to this subphase
      const key = subPhaseKey(phaseName, subName);
      (subPhaseMatches.get(key) ?? []).forEach(({ match, idx }) => {
        const { agentId, agentName, agentType, provider, description } = resolveAgentMeta(match);
        const stepId = `step-${idx + 1}`;

        const nodeData: JourneyNode['data'] = {
          // In 3-level journeys, step parent must reference subphase stepName.
          phase: subName || undefined,
          subPhase: subName || undefined,
          stepNumber: match.stepNumber ?? match.step_number,
          stepName: match.stepName ?? match.step_name,
          stepDescription: match.stepDescription ?? match.step_description,
          status: 'pending',
          inferredSkills: match.skills ?? match.inferredSkills,
        };

        if (agentId) {
          (nodeData as Record<string, unknown>)['agentMapping'] = {
            agentId,
            agentName,
            category: agentType,
            provider,
            about: description,
          };
        }

        stepNodes.push({ id: stepId, type: 'journeyStep', data: nodeData });

        // SubPhase → Step edge
        subPhaseStepEdges.push({ id: `e-${subId}-${stepId}`, source: subId, target: stepId });

        if (agentId) {
          const agentNodeId = `agent-${idx + 1}`;
          agentNodes.push({
            id: agentNodeId,
            type: 'agent',
            data: {
              label: agentName ?? agentId ?? 'Agent',
              description,
              icon: 'codicon-hubot',
              agentType,
              agentMapping: {
                agentId,
                agentName,
                category: agentType,
                provider,
                about: description,
              },
            },
          });
          agentEdges.push({
            id: `e-${stepId}-${agentNodeId}`,
            source: stepId,
            target: agentNodeId,
          });
        }

        const toolName = resolveToolName(match.primaryTool);
        if (!agentId && toolName) {
          const tool = match.primaryTool!;
          const toolNodeId = `tool-${idx + 1}`;
          toolNodes.push({
            id: toolNodeId,
            type: 'tool',
            data: {
              label: toolName,
              description: tool.description,
              icon: 'codicon-tools',
              toolName,
              score: tool.score,
            },
          });
          toolEdges.push({ id: `e-${stepId}-${toolNodeId}`, source: stepId, target: toolNodeId });
        }
      });
    });
  });

  return {
    name: title ?? `Workflow ${workflowId}`,
    workflowId,
    nodes: [...phaseNodes, ...subPhaseNodes, ...stepNodes, ...agentNodes, ...toolNodes],
    edges: [...chainEdges, ...subPhaseStepEdges, ...agentEdges, ...toolEdges],
  };
}
