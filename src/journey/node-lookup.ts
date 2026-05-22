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
