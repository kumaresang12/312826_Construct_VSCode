/**
 * Hierarchical layout engine for the journey view.
 *
 * Classifies nodes into three tiers (phase / step / agent) based on
 * the graph topology and the `phase` data field.
 *
 * Layout direction:
 *   - Phases stack vertically in a left column.
 *   - Steps flow top-to-bottom to the right of their parent phase.
 *   - Parallel (fork) steps sit side-by-side at the same Y level.
 *   - Agents stack vertically to the right of their parent step.
 *
 * Detects parallel fork/join patterns and inserts synthetic diamond
 * join nodes where parallel branches converge.
 *
 * No dagre dependency — positions are computed manually.
 */

import { type Edge, type Node } from '@xyflow/react';

const PHASE_WIDTH = 220;
const PHASE_HEIGHT = 56;
const STEP_WIDTH = 200;
const STEP_HEIGHT = 44;
const AGENT_HEIGHT = 48;
const CIRCULAR_NODE_WIDTH = 220;
const JOIN_DIAMOND_SIZE = 16;

const PHASE_GAP_Y = 120;
const PHASE_TO_STEP_GAP_X = 100;
const STEP_ROW_GAP_Y = 40;
const PARALLEL_STEP_GAP_X = 80;
const STEP_TO_AGENT_GAP_X = 80;
const AGENT_GAP_Y = 16;
const JOIN_DIAMOND_GAP_Y = 24;
const OTHER_NODE_GAP_Y = 40;

// ── 3-level layout (phase → subPhase → step → agent) ───────────────────────
const SUBPHASE_WIDTH = 188;
const SUBPHASE_HEIGHT = 48;
const PHASE_TO_SUBPHASE_GAP_X = 80;
const SUBPHASE_TO_STEP_GAP_X = 80;
const SUBPHASE_GAP_Y = 32; // vertical gap between sub-phases within a phase
const INTER_PHASE_GAP_Y = 60; // vertical gap between phases
const STEP_IN_SUBPHASE_GAP_Y = 24; // vertical gap between steps within a sub-phase

/** Initial X and Y offset (px) for the layout origin. */
const LAYOUT_ORIGIN_X = 40;
const LAYOUT_ORIGIN_Y = 40;

/** Source and target handle positions for an edge. */
export type HandlePair = { sourceHandle: string; targetHandle: string };

/** Layout bucket for node classification (phase / step / agent tiers). */
export type NodeBucket = 'phase' | 'step' | 'agent';

/** Edge handle assignments by (sourceType, targetType). Lookup order: exact, source→*, *→target, default. */
const EDGE_HANDLE_MAP: Record<string, HandlePair> = {
  'phaseNode→phaseNode': { sourceHandle: 'bottom', targetHandle: 'top' },
  'phaseNode→stepNode': { sourceHandle: 'right', targetHandle: 'left' },
  'stepNode→stepNode': { sourceHandle: 'bottom', targetHandle: 'top' },
  'stepNode→agentLogical': { sourceHandle: 'right', targetHandle: 'left' },
  'stepNode→toolNode': { sourceHandle: 'right', targetHandle: 'left' },
  'joinDiamond→*': { sourceHandle: 'bottom', targetHandle: 'top' },
  '*→joinDiamond': { sourceHandle: 'bottom', targetHandle: 'top' },
};

const DEFAULT_HANDLES: HandlePair = { sourceHandle: 'right', targetHandle: 'left' };

/**
 * Resolves edge handle positions from source and target node types.
 * Lookup order: exact source→target, then source→*, then *→target, then default.
 *
 * @param sourceType - Node type of the edge source
 * @param targetType - Node type of the edge target
 * @returns Handle pair for source and target
 */
function resolveEdgeHandles(sourceType: string, targetType: string): HandlePair {
  const exact = EDGE_HANDLE_MAP[`${sourceType}→${targetType}`];
  if (exact) {
    return exact;
  }
  const sourceWild = EDGE_HANDLE_MAP[`${sourceType}→*`];
  if (sourceWild) {
    return sourceWild;
  }
  const targetWild = EDGE_HANDLE_MAP[`*→${targetType}`];
  if (targetWild) {
    return targetWild;
  }
  return DEFAULT_HANDLES;
}

/** Node type to layout bucket. Used for classifying nodes into phase/step/agent tiers. */
const NODE_BUCKETS: Record<string, NodeBucket> = {
  phaseNode: 'phase',
  stepNode: 'step',
  agentLogical: 'agent',
  toolNode: 'agent',
};

/** Result of classifying nodes into layout tiers. */
interface ClassifiedGraph {
  phaseIds: Set<string>;
  stepIds: Set<string>;
  agentIds: Set<string>;
  phaseChildren: Map<string, string[]>;
  stepAgents: Map<string, string[]>;
  phaseOrder: string[];
  otherNodes: string[];
}

/**
 * Classifies nodes into phase/step/agent buckets and builds adjacency structure.
 *
 * @param nodes - Graph nodes (types remapped by App)
 * @param edges - Graph edges
 * @returns Classified graph with phase order and child mappings
 */
function classifyNodes(nodes: Node[], edges: Edge[]): ClassifiedGraph {
  const outgoing = new Map<string, string[]>();
  for (const e of edges) {
    const list = outgoing.get(e.source) ?? [];
    list.push(e.target);
    outgoing.set(e.source, list);
  }

  const phaseIds = new Set<string>();
  const stepIds = new Set<string>();
  const agentIds = new Set<string>();
  const otherIds = new Set<string>();

  for (const n of nodes) {
    const bucket = NODE_BUCKETS[n.type ?? ''];
    if (bucket === 'phase') {
      phaseIds.add(n.id);
    } else if (bucket === 'step') {
      stepIds.add(n.id);
    } else if (bucket === 'agent') {
      agentIds.add(n.id);
    } else {
      otherIds.add(n.id);
    }
  }

  const phaseChildren = new Map<string, string[]>();
  for (const phaseId of phaseIds) {
    const children: string[] = [];
    for (const targetId of outgoing.get(phaseId) ?? []) {
      if (stepIds.has(targetId)) {
        children.push(targetId);
      }
    }
    phaseChildren.set(phaseId, children);
  }

  const stepAgents = new Map<string, string[]>();
  for (const stepId of stepIds) {
    const agents: string[] = [];
    for (const targetId of outgoing.get(stepId) ?? []) {
      if (agentIds.has(targetId)) {
        agents.push(targetId);
      }
    }
    stepAgents.set(stepId, agents);
  }

  // Build implicit phase edges from step→phase connections.
  // If step S belongs to phase P (via P→S edge) and S→P' exists, add P→P'.
  const stepOwner = new Map<string, string>();
  for (const [pid, children] of phaseChildren) {
    for (const sid of children) {
      stepOwner.set(sid, pid);
    }
  }
  const implicitPhaseEdges: Edge[] = [];
  for (const e of edges) {
    if (stepIds.has(e.source) && phaseIds.has(e.target)) {
      const ownerPhase = stepOwner.get(e.source);
      if (ownerPhase && ownerPhase !== e.target) {
        implicitPhaseEdges.push({
          id: `_implicit_${ownerPhase}_${e.target}`,
          source: ownerPhase,
          target: e.target,
        });
      }
    }
  }

  const phaseOrder = buildPhaseOrder(phaseIds, [...edges, ...implicitPhaseEdges]);

  return {
    phaseIds,
    stepIds,
    agentIds,
    phaseChildren,
    stepAgents,
    phaseOrder,
    otherNodes: [...otherIds],
  };
}

/**
 * Builds topological order of phases from flow edges.
 *
 * @param phaseIds - Set of phase node IDs
 * @param flowEdges - Flow edges
 * @returns Phase IDs in topological order
 */
function buildPhaseOrder(phaseIds: Set<string>, flowEdges: Edge[]): string[] {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const id of phaseIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }

  for (const e of flowEdges) {
    if (phaseIds.has(e.source) && phaseIds.has(e.target)) {
      adj.get(e.source)!.push(e.target);
      inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree) {
    if (deg === 0) {
      queue.push(id);
    }
  }

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    for (const next of adj.get(current) ?? []) {
      const newDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, newDeg);
      if (newDeg === 0) {
        queue.push(next);
      }
    }
  }

  for (const id of phaseIds) {
    if (!order.includes(id)) {
      order.push(id);
    }
  }

  return order;
}

/**
 * Groups steps into rows (levels) for vertical placement.
 * When no inter-step edges exist, each step gets its own row.
 * When inter-step edges exist, topological levels determine rows,
 * with fork targets sharing the same row.
 *
 * @param stepIds - Step node IDs to arrange
 * @param flowEdges - Flow edges
 * @param allStepIds - Set of all step IDs in the phase
 * @returns Rows of step IDs, one row per level
 */
function analyseStepRows(
  stepIds: string[],
  flowEdges: Edge[],
  allStepIds: Set<string>
): string[][] {
  if (stepIds.length === 0) {
    return [];
  }

  const stepSet = new Set(stepIds);
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();

  for (const id of stepIds) {
    outgoing.set(id, []);
    incoming.set(id, []);
  }

  let hasInterStepEdges = false;
  for (const e of flowEdges) {
    if (stepSet.has(e.source) && stepSet.has(e.target)) {
      outgoing.get(e.source)!.push(e.target);
      incoming.get(e.target)!.push(e.source);
      hasInterStepEdges = true;
    }
  }

  if (!hasInterStepEdges) {
    return stepIds.map((id) => [id]);
  }

  const roots = stepIds.filter((id) => incoming.get(id)!.length === 0);
  if (roots.length === 0) {
    return [stepIds];
  }

  const rows: string[][] = [];
  const placed = new Set<string>();
  let current = roots;

  while (current.length > 0) {
    rows.push(current);
    for (const id of current) {
      placed.add(id);
    }

    const nextSet = new Set<string>();
    for (const id of current) {
      for (const t of outgoing.get(id) ?? []) {
        if (!placed.has(t) && allStepIds.has(t) && stepSet.has(t)) {
          const allSourcesPlaced = incoming.get(t)!.every((s) => placed.has(s));
          if (allSourcesPlaced) {
            nextSet.add(t);
          }
        }
      }
    }
    current = [...nextSet];
  }

  for (const id of stepIds) {
    if (!placed.has(id)) {
      rows.push([id]);
    }
  }

  return rows;
}

/**
 * Detects step nodes that have multiple incoming flow edges (join points).
 *
 * @param stepIds - Step node IDs to check
 * @param flowEdges - Flow edges
 * @returns Set of step IDs that are join points
 */
function detectJoinPoints(stepIds: string[], flowEdges: Edge[]): Set<string> {
  const stepSet = new Set(stepIds);
  const incomingCount = new Map<string, number>();

  for (const e of flowEdges) {
    if (stepSet.has(e.source) && stepSet.has(e.target)) {
      incomingCount.set(e.target, (incomingCount.get(e.target) ?? 0) + 1);
    }
  }

  const joins = new Set<string>();
  for (const [id, count] of incomingCount) {
    if (count > 1) {
      joins.add(id);
    }
  }
  return joins;
}

/**
 * 4-column hierarchical layout for journeys that contain sub-phases.
 *
 * Column order (left → right):
 *   Phase  |  SubPhase  |  Step  |  Agent
 *
 * - Phase nodes grow to span the full vertical extent of their sub-phases.
 * - Sub-phase nodes are vertically centred over their step children.
 * - All connections flow left → right via bracket edges (phase→sub-phase, sub-phase→step)
 *   or plain edges (step→agent).
 * - Chain edges (sub→sub, sub→phase, phase→first-sub) are replaced by
 *   synthetic fan edges so every phase box connects directly to all its sub-phases.
 *
 * @param nodes - Unpositioned ReactFlow nodes (types already remapped)
 * @param edges - Raw edges from the journey file
 * @returns Positioned nodes and processed edges
 */
function layoutThreeLevel(nodes: Node[], edges: Edge[]): { nodes: Node[]; edges: Edge[] } {
  const nodeMap = new Map<string, Node>();
  for (const n of nodes) {
    nodeMap.set(n.id, n);
  }

  // ── 1. Classify ──────────────────────────────────────────────────────────
  const truePhaseIds = new Set<string>();
  const subPhaseIds = new Set<string>();
  const stepIds = new Set<string>();
  const agentIds = new Set<string>();

  for (const n of nodes) {
    if (n.type === 'phaseNode') {
      if (n.data.subPhase && !n.data.phase) {
        subPhaseIds.add(n.id);
      } else {
        truePhaseIds.add(n.id);
      }
    } else if (n.type === 'stepNode') {
      stepIds.add(n.id);
    } else if (n.type === 'agentLogical' || n.type === 'toolNode') {
      agentIds.add(n.id);
    }
  }

  // ── 2. Outgoing adjacency ─────────────────────────────────────────────────
  const outMap = new Map<string, string[]>();
  for (const e of edges) {
    if (!outMap.has(e.source)) {
      outMap.set(e.source, []);
    }
    outMap.get(e.source)!.push(e.target);
  }

  // ── 3. Helpers ────────────────────────────────────────────────────────────

  // Pre-compute all steps that already have a real subphase→step edge.
  // These must never be claimed by the name-based fallback in stepsOf()
  // to prevent duplicate subphases with the same display name from stealing
  // each other's steps.
  const edgeLinkedStepIds = new Set<string>(
    [...subPhaseIds].flatMap((subId) =>
      (outMap.get(subId) ?? []).filter((id) => stepIds.has(id))
    )
  );

  /** Ordered sub-phases for a phase, following the chain edges. */
  const subPhasesOf = (phaseId: string): string[] => {
    const result: string[] = [];
    let cur = phaseId;
    const seen = new Set([cur]);
    while (true) {
      const next = (outMap.get(cur) ?? []).find((id) => subPhaseIds.has(id) && !seen.has(id));
      if (!next) {
        break;
      }
      result.push(next);
      seen.add(next);
      cur = next;
    }
    return result;
  };

  /** Topological order of true phases, following sub-phase chains. */
  const getPhaseOrder = (): string[] => {
    const isSuccessor = new Set<string>();
    for (const sub of subPhaseIds) {
      for (const next of outMap.get(sub) ?? []) {
        if (truePhaseIds.has(next)) {
          isSuccessor.add(next);
        }
      }
    }
    const roots = [...truePhaseIds].filter((id) => !isSuccessor.has(id));
    const order: string[] = [];
    const visited = new Set<string>();
    const visit = (pid: string) => {
      if (visited.has(pid)) {
        return;
      }
      visited.add(pid);
      order.push(pid);
      // Walk the sub-phase chain from this phase to find the next true phase.
      let cur = pid;
      const seen = new Set([cur]);
      while (true) {
        const nextSub = (outMap.get(cur) ?? []).find((id) => subPhaseIds.has(id) && !seen.has(id));
        if (!nextSub) {
          break;
        }
        seen.add(nextSub);
        cur = nextSub;
        const nextPhase = (outMap.get(nextSub) ?? []).find((id) => truePhaseIds.has(id));
        if (nextPhase) {
          visit(nextPhase);
          break;
        }
      }
    };
    roots.forEach(visit);
    for (const id of truePhaseIds) {
      if (!visited.has(id)) {
        order.push(id);
      }
    }
    return order;
  };

  // Preserve insertion order for stable step ordering within sub-phases.
  const nodeInsertOrder = new Map<string, number>();
  nodes.forEach((n, i) => nodeInsertOrder.set(n.id, i));

  const stepsOf = (subId: string): string[] => {
    const edgeLinked = (outMap.get(subId) ?? []).filter((id) => stepIds.has(id));

    // Fallback path: when backend provides correct step->subphase data but the explicit
    // subphase->step edge is absent, still attach the step under that subphase.
    // IMPORTANT: only apply to orphan steps (no subphase→step edge exists) to prevent
    // two subphases with the same display name from both claiming each other's steps.
    const subName = (nodeMap.get(subId)?.data as Record<string, unknown>)?.stepName;
    const dataLinked =
      typeof subName === 'string'
        ? nodes
            .filter((n) => {
              if (!stepIds.has(n.id)) {
                return false;
              }
              // Skip steps already owned by a real edge from any subphase.
              if (edgeLinkedStepIds.has(n.id)) {
                return false;
              }
              const data = (n.data as Record<string, unknown>) ?? {};
              return data.phase === subName;
            })
            .map((n) => n.id)
        : [];

    return [...new Set([...edgeLinked, ...dataLinked])].sort(
      (a, b) => (nodeInsertOrder.get(a) ?? 0) - (nodeInsertOrder.get(b) ?? 0)
    );
  };

  const agentsOf = (stepId: string): string[] =>
    (outMap.get(stepId) ?? []).filter((id) => agentIds.has(id));

  // ── 4. Column X positions ─────────────────────────────────────────────────
  const COL_PHASE = LAYOUT_ORIGIN_X;
  const COL_SUBPHASE = COL_PHASE + PHASE_WIDTH + PHASE_TO_SUBPHASE_GAP_X;
  const COL_STEP = COL_SUBPHASE + SUBPHASE_WIDTH + SUBPHASE_TO_STEP_GAP_X;
  const COL_AGENT = COL_STEP + STEP_WIDTH + STEP_TO_AGENT_GAP_X;

  // ── 5. Position nodes ─────────────────────────────────────────────────────
  const positioned: Node[] = [];
  const positionLookup = new Map<string, { x: number; y: number }>();
  let curY = LAYOUT_ORIGIN_Y;
  const orderedPhases = getPhaseOrder();

  for (const phaseId of orderedPhases) {
    const phaseStartY = curY;
    const subs = subPhasesOf(phaseId);

    if (subs.length === 0) {
      // Phase with no sub-phases — place compactly and move on.
      const pn = nodeMap.get(phaseId);
      if (pn) {
        positioned.push({
          ...pn,
          position: { x: COL_PHASE, y: curY },
          measured: { width: PHASE_WIDTH, height: PHASE_HEIGHT },
        });
        positionLookup.set(phaseId, { x: COL_PHASE, y: curY });
        curY += PHASE_HEIGHT + INTER_PHASE_GAP_Y;
      }
      continue;
    }

    for (let si = 0; si < subs.length; si++) {
      const subId = subs[si];
      const subStartY = curY;
      const steps = stepsOf(subId);

      for (const stepId of steps) {
        const agents = agentsOf(stepId);
        const totalAgentH =
          agents.length > 0 ? agents.length * AGENT_HEIGHT + (agents.length - 1) * AGENT_GAP_Y : 0;
        const rowH = Math.max(STEP_HEIGHT, totalAgentH);
        const stepPosY = curY + (rowH - STEP_HEIGHT) / 2;

        const sn = nodeMap.get(stepId);
        if (sn) {
          positioned.push({
            ...sn,
            position: { x: COL_STEP, y: stepPosY },
            measured: { width: STEP_WIDTH, height: STEP_HEIGHT },
          });
          positionLookup.set(stepId, { x: COL_STEP, y: stepPosY });
        }

        let agY = curY + (rowH - totalAgentH) / 2;
        for (const agId of agents) {
          const an = nodeMap.get(agId);
          if (an) {
            positioned.push({
              ...an,
              position: { x: COL_AGENT, y: agY },
              measured: { width: CIRCULAR_NODE_WIDTH, height: AGENT_HEIGHT },
            });
            positionLookup.set(agId, { x: COL_AGENT, y: agY });
            agY += AGENT_HEIGHT + AGENT_GAP_Y;
          }
        }
        curY += rowH + STEP_IN_SUBPHASE_GAP_Y;
      }

      // Sub-phase node: vertically centred over its steps.
      const subContentH = curY - subStartY - (steps.length > 0 ? STEP_IN_SUBPHASE_GAP_Y : 0);
      const subY = subStartY + Math.max(0, subContentH - SUBPHASE_HEIGHT) / 2;
      const subn = nodeMap.get(subId);
      if (subn) {
        positioned.push({
          ...subn,
          position: { x: COL_SUBPHASE, y: subY },
          measured: { width: SUBPHASE_WIDTH, height: SUBPHASE_HEIGHT },
        });
        positionLookup.set(subId, { x: COL_SUBPHASE, y: subY });
      }

      if (si < subs.length - 1) {
        curY += SUBPHASE_GAP_Y;
      }
    }

    // Phase node: grows to span the full vertical range of its sub-phases.
    const phaseH = Math.max(PHASE_HEIGHT, curY - phaseStartY);
    const pn = nodeMap.get(phaseId);
    if (pn) {
      positioned.push({
        ...pn,
        position: { x: COL_PHASE, y: phaseStartY },
        style: { ...((pn.style as Record<string, unknown>) ?? {}), height: phaseH },
        measured: { width: PHASE_WIDTH, height: phaseH },
      });
      positionLookup.set(phaseId, { x: COL_PHASE, y: phaseStartY });
    }

    curY += INTER_PHASE_GAP_Y;
  }

  // Any orphan nodes (not reached by the hierarchy) placed at the bottom.
  for (const n of nodes) {
    if (!positionLookup.has(n.id)) {
      positioned.push({
        ...n,
        position: { x: LAYOUT_ORIGIN_X, y: curY },
        measured: { width: STEP_WIDTH, height: STEP_HEIGHT },
      });
      curY += STEP_HEIGHT + STEP_IN_SUBPHASE_GAP_Y;
    }
  }

  // ── 6. Build edges ────────────────────────────────────────────────────────
  // Filter out all chain-navigation edges; replace with explicit fan edges.
  const hideEdgeIds = new Set<string>();
  for (const e of edges) {
    const srcIsSub = subPhaseIds.has(e.source);
    const srcIsPhase = truePhaseIds.has(e.source);
    const tgtIsSub = subPhaseIds.has(e.target);
    const tgtIsPhase = truePhaseIds.has(e.target);
    if (srcIsSub && (tgtIsSub || tgtIsPhase)) {
      hideEdgeIds.add(e.id);
    } // sub→sub / sub→phase
    if (srcIsPhase && tgtIsSub) {
      hideEdgeIds.add(e.id);
    } // phase→first-sub chain
  }

  // Synthetic fan edges: each phase → every one of its sub-phases.
  const syntheticEdges: Edge[] = [];
  const existingEdgePairs = new Set(edges.map((e) => `${e.source}->${e.target}`));
  for (const phaseId of orderedPhases) {
    for (const subId of subPhasesOf(phaseId)) {
      syntheticEdges.push({
        id: `_3l_fan_${phaseId}_${subId}`,
        source: phaseId,
        target: subId,
        sourceHandle: 'right',
        targetHandle: 'left',
        type: 'bracketEdge',
      });

      // If a step is data-linked to this subphase but missing the real edge,
      // add a synthetic bracket edge for accurate visual mapping.
      for (const stepId of stepsOf(subId)) {
        const pair = `${subId}->${stepId}`;
        if (!existingEdgePairs.has(pair)) {
          syntheticEdges.push({
            id: `_3l_data_${subId}_${stepId}`,
            source: subId,
            target: stepId,
            sourceHandle: 'right',
            targetHandle: 'left',
            type: 'bracketEdge',
          });
        }
      }
    }
  }

  // Remaining real edges get right→left handles; sub-phase→step edges use bracketEdge.
  const processedEdges = edges
    .filter((e) => !hideEdgeIds.has(e.id))
    .map((e) => ({
      ...e,
      sourceHandle: 'right',
      targetHandle: 'left',
      ...(subPhaseIds.has(e.source) && stepIds.has(e.target) ? { type: 'bracketEdge' } : {}),
    }));

  return { nodes: positioned, edges: [...processedEdges, ...syntheticEdges] };
}

/**
 * Computes hierarchical positions for all nodes and assigns correct edge handles.
 *
 * Phases are placed in a vertical left column. Steps flow top-to-bottom to the
 * right of their parent phase. Parallel fork steps share the same Y level.
 * Agents stack vertically to the right of their parent step.
 *
 * Synthetic join-diamond nodes are inserted where parallel branches converge.
 *
 * @param nodes - Unpositioned nodes (types already remapped by App)
 * @param edges - Raw edges from the journey file
 * @returns Positioned nodes (including synthetic join diamonds) and edges with assigned handles
 */
export function getLayoutedElements(
  nodes: Node[],
  edges: Edge[]
): { nodes: Node[]; edges: Edge[] } {
  // Dispatch to 4-column layout when sub-phase nodes are present.
  if (nodes.some((n) => n.type === 'phaseNode' && n.data.subPhase && !n.data.phase)) {
    return layoutThreeLevel(nodes, edges);
  }

  const classified = classifyNodes(nodes, edges);
  const nodeMap = new Map<string, Node>();
  for (const n of nodes) {
    nodeMap.set(n.id, n);
  }

  const positioned: Node[] = [];
  const syntheticNodes: Node[] = [];
  const syntheticEdges: Edge[] = [];
  const reroutedEdgeIds = new Set<string>();

  const allStepIds = new Set<string>();
  for (const children of classified.phaseChildren.values()) {
    for (const c of children) {
      allStepIds.add(c);
    }
  }

  const nodeClassification = new Map<string, string>();
  for (const n of nodes) {
    nodeClassification.set(n.id, n.type ?? 'unknown');
  }

  let phaseY = LAYOUT_ORIGIN_Y;
  const startX = LAYOUT_ORIGIN_X;

  for (const phaseId of classified.phaseOrder) {
    const phaseNode = nodeMap.get(phaseId);
    if (!phaseNode) {
      continue;
    }

    const childStepIds = classified.phaseChildren.get(phaseId) ?? [];
    const stepRows = analyseStepRows(childStepIds, edges, allStepIds);
    const joinPoints = detectJoinPoints(childStepIds, edges);

    const stepAreaX = startX + PHASE_WIDTH + PHASE_TO_STEP_GAP_X;
    let stepY = phaseY;
    let prevRowCenterX = stepAreaX + STEP_WIDTH / 2;

    for (let rowIdx = 0; rowIdx < stepRows.length; rowIdx++) {
      const row = stepRows[rowIdx];
      const joinStepsInRow = row.filter((id) => joinPoints.has(id));

      if (joinStepsInRow.length > 0 && rowIdx > 0) {
        for (const joinStepId of joinStepsInRow) {
          const joinId = `_join_${joinStepId}`;
          const diamondX = prevRowCenterX - JOIN_DIAMOND_SIZE / 2;

          syntheticNodes.push({
            id: joinId,
            type: 'joinDiamond',
            data: {},
            position: { x: diamondX, y: stepY },
          });

          nodeClassification.set(joinId, 'joinDiamond');

          const incomingToStep = edges.filter(
            (e) => e.target === joinStepId && allStepIds.has(e.source)
          );
          for (const e of incomingToStep) {
            syntheticEdges.push({
              id: `${e.id}_to_join`,
              source: e.source,
              target: joinId,
              sourceHandle: 'bottom',
              targetHandle: 'top',
            });
            reroutedEdgeIds.add(e.id);
          }
          syntheticEdges.push({
            id: `join_${joinId}_to_${joinStepId}`,
            source: joinId,
            target: joinStepId,
            sourceHandle: 'bottom',
            targetHandle: 'top',
          });
        }

        stepY += JOIN_DIAMOND_SIZE + JOIN_DIAMOND_GAP_Y;
      }

      // Compute the height each step's agent column needs
      let maxAgentColumnHeight = 0;
      for (const stepId of row) {
        const agents = classified.stepAgents.get(stepId) ?? [];
        if (agents.length > 0) {
          const colHeight = agents.length * AGENT_HEIGHT + (agents.length - 1) * AGENT_GAP_Y;
          maxAgentColumnHeight = Math.max(maxAgentColumnHeight, colHeight);
        }
      }

      // Row height accommodates both the step and the tallest agent column
      const rowHeight = Math.max(STEP_HEIGHT, maxAgentColumnHeight);

      let stepX = stepAreaX;

      for (const stepId of row) {
        const stepNode = nodeMap.get(stepId);
        if (!stepNode) {
          continue;
        }

        // Center the step vertically within the row
        const stepPosY = stepY + (rowHeight - STEP_HEIGHT) / 2;
        positioned.push({
          ...stepNode,
          position: { x: stepX, y: stepPosY },
          measured: { width: STEP_WIDTH, height: STEP_HEIGHT },
        });

        const agents = classified.stepAgents.get(stepId) ?? [];
        if (agents.length > 0) {
          const agentX = stepX + STEP_WIDTH + STEP_TO_AGENT_GAP_X;
          const totalAgentHeight = agents.length * AGENT_HEIGHT + (agents.length - 1) * AGENT_GAP_Y;

          // Center the agent column vertically within the row
          let agentY = stepY + (rowHeight - totalAgentHeight) / 2;

          for (const agentId of agents) {
            const agentNode = nodeMap.get(agentId);
            if (!agentNode) {
              continue;
            }

            positioned.push({
              ...agentNode,
              position: { x: agentX, y: agentY },
              measured: { width: CIRCULAR_NODE_WIDTH, height: AGENT_HEIGHT },
            });

            agentY += AGENT_HEIGHT + AGENT_GAP_Y;
          }
        }

        stepX += STEP_WIDTH + PARALLEL_STEP_GAP_X;
      }

      const rowWidth = row.length * STEP_WIDTH + (row.length - 1) * PARALLEL_STEP_GAP_X;
      prevRowCenterX = stepAreaX + rowWidth / 2;

      stepY += rowHeight + STEP_ROW_GAP_Y;
    }

    const totalStepAreaHeight = Math.max(PHASE_HEIGHT, stepY - phaseY - STEP_ROW_GAP_Y);
    const phasePosY = phaseY + (totalStepAreaHeight - PHASE_HEIGHT) / 2;

    positioned.push({
      ...phaseNode,
      position: { x: startX, y: phasePosY },
      measured: { width: PHASE_WIDTH, height: PHASE_HEIGHT },
    });

    phaseY += totalStepAreaHeight + PHASE_GAP_Y;
  }

  const positionLookup = new Map<string, { x: number; y: number }>();
  for (const p of positioned) {
    positionLookup.set(p.id, p.position);
  }
  for (const sn of syntheticNodes) {
    positionLookup.set(sn.id, sn.position);
  }

  const anchorOffsets = new Map<string, number>();
  let otherQueue = [...classified.otherNodes];
  let maxPasses = otherQueue.length + 1;

  while (otherQueue.length > 0 && maxPasses-- > 0) {
    const deferred: string[] = [];
    let progressed = false;

    for (const otherId of otherQueue) {
      const n = nodeMap.get(otherId);
      if (!n) {
        continue;
      }

      let anchorId: string | undefined;
      let anchorPos: { x: number; y: number } | undefined;
      let side: 'right' | 'left' = 'right';

      for (const e of edges) {
        if (e.target === otherId && positionLookup.has(e.source)) {
          anchorId = e.source;
          anchorPos = positionLookup.get(e.source)!;
          side = 'right';
          break;
        }
        if (e.source === otherId && positionLookup.has(e.target)) {
          anchorId = e.target;
          anchorPos = positionLookup.get(e.target)!;
          side = 'left';
          break;
        }
      }

      if (anchorId && anchorPos) {
        const yShift = anchorOffsets.get(`${anchorId}_${side}`) ?? 0;
        const pos =
          side === 'right'
            ? {
                x: anchorPos.x + STEP_WIDTH + STEP_TO_AGENT_GAP_X,
                y: anchorPos.y + yShift,
              }
            : {
                x: anchorPos.x - CIRCULAR_NODE_WIDTH - STEP_TO_AGENT_GAP_X,
                y: anchorPos.y + yShift,
              };

        positioned.push({
          ...n,
          position: pos,
          measured: { width: CIRCULAR_NODE_WIDTH, height: AGENT_HEIGHT },
        });
        positionLookup.set(n.id, pos);
        nodeClassification.set(n.id, n.type ?? 'unknown');
        anchorOffsets.set(`${anchorId}_${side}`, yShift + AGENT_HEIGHT + AGENT_GAP_Y);
        progressed = true;
      } else {
        deferred.push(otherId);
      }
    }

    if (!progressed) {
      break;
    }
    otherQueue = deferred;
  }

  let fallbackY = phaseY;
  for (const otherId of otherQueue) {
    const n = nodeMap.get(otherId);
    if (!n) {
      continue;
    }
    positioned.push({
      ...n,
      position: { x: LAYOUT_ORIGIN_X, y: fallbackY },
      measured: { width: CIRCULAR_NODE_WIDTH, height: AGENT_HEIGHT },
    });
    positionLookup.set(n.id, { x: LAYOUT_ORIGIN_X, y: fallbackY });
    nodeClassification.set(n.id, n.type ?? 'unknown');
    fallbackY += AGENT_HEIGHT + OTHER_NODE_GAP_Y;
  }

  // Place any nodes missed by the main layout (e.g. orphan steps only
  // reachable from other steps, and their agents). Multiple passes so
  // that a step placed in pass 1 can anchor its agents in pass 2.
  const positionedIds = new Set(positioned.map((n) => n.id));
  let orphanQueue = nodes.filter((n) => !positionedIds.has(n.id));
  let orphanPasses = orphanQueue.length + 1;

  while (orphanQueue.length > 0 && orphanPasses-- > 0) {
    const deferred: Node[] = [];
    let madeProgress = false;

    for (const n of orphanQueue) {
      const bucket = NODE_BUCKETS[n.type ?? ''];
      const w = bucket === 'step' ? STEP_WIDTH : CIRCULAR_NODE_WIDTH;
      const h = bucket === 'step' ? STEP_HEIGHT : AGENT_HEIGHT;

      let anchorId: string | undefined;
      let anchorPos: { x: number; y: number } | undefined;
      for (const e of edges) {
        if (e.target === n.id && positionLookup.has(e.source)) {
          anchorId = e.source;
          anchorPos = positionLookup.get(e.source)!;
          break;
        }
        if (e.source === n.id && positionLookup.has(e.target)) {
          anchorId = e.target;
          anchorPos = positionLookup.get(e.target)!;
          break;
        }
      }

      if (anchorId && anchorPos) {
        const anchorType = nodeClassification.get(anchorId) ?? 'unknown';
        const sameType =
          (bucket === 'step' && anchorType === 'stepNode') ||
          (bucket === 'step' && anchorType === 'phaseNode');

        const offsetKey = `${anchorId}_orphan`;
        const yShift = anchorOffsets.get(offsetKey) ?? 0;
        const pos = sameType
          ? { x: anchorPos.x, y: anchorPos.y + STEP_HEIGHT + STEP_ROW_GAP_Y + yShift }
          : { x: anchorPos.x + STEP_WIDTH + STEP_TO_AGENT_GAP_X, y: anchorPos.y + yShift };

        positioned.push({ ...n, position: pos, measured: { width: w, height: h } });
        positionLookup.set(n.id, pos);
        anchorOffsets.set(offsetKey, yShift + h + AGENT_GAP_Y);
        madeProgress = true;
      } else {
        deferred.push(n);
      }
    }

    if (!madeProgress) {
      for (const n of deferred) {
        const bucket = NODE_BUCKETS[n.type ?? ''];
        const w = bucket === 'step' ? STEP_WIDTH : CIRCULAR_NODE_WIDTH;
        const h = bucket === 'step' ? STEP_HEIGHT : AGENT_HEIGHT;
        positioned.push({
          ...n,
          position: { x: LAYOUT_ORIGIN_X, y: fallbackY },
          measured: { width: w, height: h },
        });
        positionLookup.set(n.id, { x: LAYOUT_ORIGIN_X, y: fallbackY });
        fallbackY += h + OTHER_NODE_GAP_Y;
      }
      break;
    }

    orphanQueue = deferred;
  }

  for (const sn of syntheticNodes) {
    positioned.push({
      ...sn,
      measured: { width: JOIN_DIAMOND_SIZE, height: JOIN_DIAMOND_SIZE },
    });
  }

  const EDGE_TYPE_OVERRIDES: Record<string, string> = {
    'phaseNode→stepNode': 'bracketEdge',
  };

  const processedEdges = edges
    .filter((e) => !reroutedEdgeIds.has(e.id))
    .map((e) => {
      const sourceType = nodeClassification.get(e.source) ?? 'unknown';
      const targetType = nodeClassification.get(e.target) ?? 'unknown';
      const { sourceHandle: defaultSource, targetHandle: defaultTarget } = resolveEdgeHandles(
        sourceType,
        targetType
      );
      const pairKey = `${sourceType}→${targetType}`;
      const typeOverride = EDGE_TYPE_OVERRIDES[pairKey];
      return {
        ...e,
        sourceHandle: e.sourceHandle ?? defaultSource,
        targetHandle: e.targetHandle ?? defaultTarget,
        ...(typeOverride ? { type: typeOverride } : {}),
      };
    });

  return {
    nodes: positioned,
    edges: [...processedEdges, ...syntheticEdges],
  };
}
