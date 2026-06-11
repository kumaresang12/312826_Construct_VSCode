/**
 * Journey node lookup utilities — parse journey JSON and extract node metadata.
 *
 * @module journey/node-lookup
 */

import { journeySchema } from "./schema";

/**
 * Parses journey JSON and finds a node by id.
 *
 * @param journeyText - Raw JSON string from the .journey file
 * @param nodeId - Node ID to look up
 * @returns Type and label for the node, or undefined if not found or invalid
 */
export function findNodeInJourney(
  journeyText: string,
  nodeId: string,
): { type: string; label?: string } | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(journeyText);
  } catch {
    return undefined;
  }
  const parsed = journeySchema.safeParse(raw);
  if (!parsed.success) {
    return undefined;
  }
  const node = parsed.data.nodes.find((n) => n.id === nodeId);
  if (!node) {
    return undefined;
  }
  const data = node.data as Record<string, unknown>;
  const label =
    (typeof data.stepName === "string" ? data.stepName : undefined) ??
    (typeof data.label === "string" ? data.label : undefined);
  return { type: node.type, label };
}

/** Normalises a raw step value: "6" → "Step: 6"; "Step: 6" is left as-is. */
function normaliseStepNumber(raw: string): string {
  return /^step\s*:/i.test(raw) ? raw : `Step: ${raw}`;
}

/**
 * Resolves the step number for a node in a journey document.
 *
 * Step nodes carry `stepNumber` directly. Agent and tool nodes do not — they are
 * linked to their step via an edge (`source: step-N`, `target: agent-N`/`tool-N`),
 * so when the node itself has no `stepNumber` we follow its incoming edge back to
 * the step node and read it from there.
 *
 * Parsed permissively (raw JSON, not the strict schema) so partial/in-progress
 * journey docs still resolve.
 *
 * @param journeyText - Raw JSON string from the .journey file
 * @param nodeId - Node ID to resolve (step, agent, or tool node)
 * @returns Normalised step number (e.g. "Step: 4"), or undefined if unresolved
 */
export function resolveStepNumberFromJourney(
  journeyText: string,
  nodeId: string,
): string | undefined {
  let doc: {
    nodes?: Array<{ id: string; data?: { stepNumber?: string } }>;
    edges?: Array<{ source: string; target: string }>;
  };
  try {
    doc = JSON.parse(journeyText);
  } catch {
    return undefined;
  }
  const nodes = doc.nodes ?? [];

  const direct = nodes.find((n) => n.id === nodeId)?.data?.stepNumber;
  if (direct) {
    return normaliseStepNumber(direct);
  }

  // Agent/tool nodes don't carry stepNumber — follow the incoming edge to the step.
  const stepNodeId = doc.edges?.find((e) => e.target === nodeId)?.source;
  const fromStep = stepNodeId
    ? nodes.find((n) => n.id === stepNodeId)?.data?.stepNumber
    : undefined;
  return fromStep ? normaliseStepNumber(fromStep) : undefined;
}
