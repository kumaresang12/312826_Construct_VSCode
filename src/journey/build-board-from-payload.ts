/**
 * Converts an IH v3/v4 execution_payload into a Board document.
 *
 * The board represents the same workflow data as the `.journey` file but
 * structured as a collapsible kanban board:
 *
 *   Phase (row)
 *     └── SubPhase (column)
 *           └── Activity (card)
 *
 * Supports both 2-level payloads (phase → step) and 3-level payloads
 * (phase → subPhase → step). In the 2-level case, each phase gets a single
 * synthetic sub-phase that contains all its steps.
 *
 * Field compatibility:
 *   - stepNumber / step_number
 *   - stepName   / step_name
 *   - stepDescription / step_description
 *   - primaryAgent.agentCard.name (v4) → agentName (v3 fallback)
 *   - primaryAgent.runtime.type   (v4) → agentType  (v3 fallback)
 *   - primaryTool.tool_name (v4) → toolName (v3 fallback)
 *
 * @module journey/build-board-from-payload
 */

import type { Board, BoardActivity, BoardAgent, BoardPhase, BoardSubPhase } from './board-schema';

// ---------------------------------------------------------------------------
// Internal shape mirroring from-execution-payload.ts
// ---------------------------------------------------------------------------

interface AgentMeta {
  agentId?: string;
  agentName?: string;
  agentType?: string;
  agentCard?: { name?: string };
  runtime?: { type?: string };
  provider?: string;
  skills?: Array<{ id?: string; name?: string } | string>;
}

interface SecondaryAgentEntry {
  agent?: AgentMeta;
  score?: number;
  justification?: string;
}

interface ToolMeta {
  toolName?: string;
  tool_name?: string;
}

interface MatchEntry {
  phase?: string;
  subPhase?: string;
  stepNumber?: string;
  step_number?: string;
  stepName?: string;
  step_name?: string;
  stepDescription?: string;
  step_description?: string;
  skills?: string[];
  inferredSkills?: string[];
  primaryAgent?: AgentMeta | null;
  primaryTool?: ToolMeta | null;
  matchedAgentId?: string;
  matchedAgentName?: string;
  agentMetadata?: AgentMeta;
  secondaryAgents?: SecondaryAgentEntry[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolveAgent(match: MatchEntry): BoardAgent | undefined {
  const src = match.primaryAgent ?? match.agentMetadata;
  const agentId = src?.agentId ?? match.matchedAgentId;
  if (!agentId && !src?.agentCard?.name && !src?.agentName && !match.matchedAgentName) {
    return undefined;
  }
  return {
    agentId,
    agentName: src?.agentCard?.name ?? src?.agentName ?? match.matchedAgentName,
    agentType: src?.runtime?.type ?? src?.agentType,
  };
}

function resolveToolName(tool: ToolMeta | null | undefined): string | undefined {
  if (!tool) {
    return undefined;
  }
  return tool.tool_name ?? tool.toolName;
}

function resolveSkillNames(
  skills: Array<{ id?: string; name?: string } | string> | undefined
): string[] {
  if (!skills) {
    return [];
  }
  return skills.map((s) => (typeof s === 'string' ? s : (s.name ?? s.id ?? ''))).filter(Boolean);
}

function toActivity(match: MatchEntry, globalIdx: number): BoardActivity {
  const rawStep = String(match.stepNumber ?? match.step_number ?? '').trim();

  const alternateAgents = (match.secondaryAgents ?? [])
    .filter((s) => s.agent?.agentId)
    .map((s) => ({
      agentId: s.agent!.agentId!,
      agentName: s.agent!.agentCard?.name ?? s.agent!.agentName,
      provider: s.agent!.provider,
      skills: resolveSkillNames(s.agent!.skills),
      score: s.score,
      justification: s.justification,
    }));

  return {
    id: `step-${globalIdx + 1}`,
    stepNumber: rawStep || undefined,
    name: (match.stepName ?? match.step_name ?? 'Unnamed Activity') as string,
    description: ((match.stepDescription ?? match.step_description ?? '') as string) || undefined,
    status: 'yet_to_start',
    skills: (match.skills ?? match.inferredSkills ?? []) as string[],
    agent: resolveAgent(match),
    toolName: resolveToolName(match.primaryTool),
    alternateAgents: alternateAgents.length > 0 ? alternateAgents : undefined,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Builds a {@link Board} from an execution_payload received via the
 * `execution_payload_ready` SSE event.
 *
 * @param workflowId - Used in the board's workflowId field
 * @param payload    - The raw execution_payload dict
 * @param title      - Optional human-readable title (derived from the journey slug)
 * @param description - Optional description line for the board
 * @returns A valid Board document ready to be serialised to `.board` JSON
 */
export function buildBoardFromPayload(
  workflowId: string,
  payload: Record<string, unknown>,
  title?: string,
  description?: string,
  planVersion?: number
): Board {
  const rawMatches = payload['matches'];
  const matches: MatchEntry[] = Array.isArray(rawMatches) ? (rawMatches as MatchEntry[]) : [];

  const hasSubPhases = matches.some((m) => typeof m.subPhase === 'string' && m.subPhase);

  // ── 1. Group: phase → subPhase → [matches] ─────────────────────────────
  const phaseOrder: string[] = [];
  const phaseSubPhases = new Map<string, string[]>();
  const subKey = (phase: string, sub: string) => `${phase}||${sub}`;
  const subMatches = new Map<string, Array<{ match: MatchEntry; globalIdx: number }>>();

  matches.forEach((match, i) => {
    const phaseName = (match.phase ?? '') || 'Ungrouped';
    const subName = hasSubPhases ? (match.subPhase ?? '') || 'General' : '__flat__';

    if (!phaseSubPhases.has(phaseName)) {
      phaseSubPhases.set(phaseName, []);
      phaseOrder.push(phaseName);
    }
    const subList = phaseSubPhases.get(phaseName)!;
    if (!subList.includes(subName)) {
      subList.push(subName);
    }

    const key = subKey(phaseName, subName);
    if (!subMatches.has(key)) {
      subMatches.set(key, []);
    }
    subMatches.get(key)!.push({ match, globalIdx: i });
  });

  // ── 2. Build board phases ───────────────────────────────────────────────
  const phases: BoardPhase[] = phaseOrder.map((phaseName, phaseIdx) => {
    const subList = phaseSubPhases.get(phaseName) ?? [];

    const subPhases: BoardSubPhase[] = subList.map((subName, subIdx) => {
      const entries = subMatches.get(subKey(phaseName, subName)) ?? [];
      const activities: BoardActivity[] = entries.map(({ match, globalIdx }) =>
        toActivity(match, globalIdx)
      );

      // For 2-level payloads, suppress the synthetic '__flat__' sub-phase name.
      const displaySubName = subName === '__flat__' ? phaseName : subName;

      return {
        id: `subphase-${phaseIdx + 1}-${subIdx + 1}`,
        name: displaySubName,
        status: 'yet_to_start' as const,
        activities,
      };
    });

    return {
      id: `phase-${phaseIdx + 1}`,
      name: phaseName,
      status: 'yet_to_start' as const,
      subPhases,
    };
  });

  return {
    version: 1,
    workflowId,
    planVersion,
    title: title ?? `Workflow ${workflowId}`,
    description: description || undefined,
    createdAt: new Date().toISOString(),
    phases,
  };
}
