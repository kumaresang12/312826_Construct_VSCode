/**
 * Journey domain service.
 * Encapsulates business logic for manipulating Journey models.
 * @module journey/service
 */

import { JourneyDomainError, JourneyErrorCode } from "./errors";
import type { Journey, JourneyNode, JourneyEdge } from "./schema";

/** Prefix for auto-generated edge IDs. */
const EDGE_ID_PREFIX = "e-";

/**
 * Asserts that a node with the given ID exists in the journey.
 *
 * @param journey - Journey graph to search
 * @param nodeId - Node ID to look up
 * @returns The matching node
 * @throws {JourneyDomainError} with available node IDs and a retry prompt
 */
export function assertNodeExists(journey: Journey, nodeId: string): JourneyNode {
  const node = journey.nodes.find((n) => n.id === nodeId);
  if (!node) {
    const available = journey.nodes.map((n) => n.id).join(", ");
    throw new JourneyDomainError(
      JourneyErrorCode.NODE_NOT_FOUND,
      `Node "${nodeId}" not found in journey. Available node IDs: [${available}]. ` +
      `Use read_file to read the .journey file, find the correct ID, and retry.`,
    );
  }
  return node;
}

/**
 * Asserts that a node exists and is of type `"agent"`.
 * Only agent nodes can receive agent/tool mappings.
 *
 * @param journey - Journey graph to search
 * @param nodeId - Node ID to look up
 * @returns The matching agent node
 * @throws {JourneyDomainError} If the node does not exist or is not an agent node
 */
export function assertAgentNode(journey: Journey, nodeId: string): JourneyNode {
  const node = assertNodeExists(journey, nodeId);
  if (node.type !== "agent") {
    const agentNodes = journey.nodes.filter((n) => n.type === "agent").map((n) => n.id);
    throw new JourneyDomainError(
      JourneyErrorCode.INVALID_NODE_TYPE,
      `Node "${nodeId}" is of type "${node.type}", but only "agent" nodes can receive mappings. ` +
      `Available agent node IDs: [${agentNodes.join(", ")}].`,
    );
  }
  return node;
}

/**
 * Asserts that an edge with the given ID exists in the journey.
 *
 * @param journey - Journey graph to search
 * @param edgeId - Edge ID to look up
 * @returns The index of the matching edge
 * @throws {JourneyDomainError} with available edge IDs and a retry prompt
 */
export function assertEdgeExists(journey: Journey, edgeId: string): number {
  const idx = journey.edges.findIndex((e) => e.id === edgeId);
  if (idx === -1) {
    const available = journey.edges.map((e) => e.id).join(", ");
    throw new JourneyDomainError(
      JourneyErrorCode.EDGE_NOT_FOUND,
      `Edge "${edgeId}" not found in journey. Available edge IDs: [${available}]. ` +
      `Use read_file to read the .journey file, find the correct ID, and retry.`,
    );
  }
  return idx;
}

/**
 * Validates journey-level invariants (unique node IDs, valid edge references).
 *
 * @param journey - Journey graph to validate
 * @throws {JourneyDomainError} If any invariant is violated
 */
export function validateJourney(journey: Journey): void {
  if (journey.nodes.length === 0) {
    throw new JourneyDomainError(
      JourneyErrorCode.EMPTY_JOURNEY,
      "Journey must have at least one node. " +
      "Pass nodes and edges in the create_journey call — do not create an empty journey and add nodes later.",
    );
  }

  const nodeIds = new Set<string>();
  for (const node of journey.nodes) {
    if (nodeIds.has(node.id)) {
      throw new JourneyDomainError(
        JourneyErrorCode.DUPLICATE_NODE_ID,
        `Duplicate node ID "${node.id}". Every node must have a unique ID.`,
      );
    }
    nodeIds.add(node.id);
  }

  for (const edge of journey.edges) {
    assertNodeExists(journey, edge.source);
    assertNodeExists(journey, edge.target);
  }
}

/**
 * Adds a node to the journey, optionally auto-connecting it from the previous node.
 *
 * @param journey - Journey graph to mutate
 * @param node - Node to append
 * @param autoConnect - Whether to create a flow edge from the previous node
 * @throws {JourneyDomainError} If a node with the same ID already exists
 */
export function addNode(journey: Journey, node: JourneyNode, autoConnect?: boolean): void {
  if (journey.nodes.some((n) => n.id === node.id)) {
    throw new JourneyDomainError(JourneyErrorCode.DUPLICATE_NODE_ID, `Node "${node.id}" already exists`);
  }

  journey.nodes.push(node);

  if (autoConnect && journey.nodes.length > 1) {
    const prev = journey.nodes[journey.nodes.length - 2];
    journey.edges.push({
      id: `${EDGE_ID_PREFIX}${prev.id}-${node.id}`,
      source: prev.id,
      target: node.id,
    });
  }
}

/**
 * Merges partial data into an existing node's data object.
 *
 * @param journey - Journey graph to mutate
 * @param nodeId - Target node ID
 * @param data - Partial fields to merge into `node.data`
 * @throws {JourneyDomainError} If the node does not exist
 */
export function updateNode(journey: Journey, nodeId: string, data: Record<string, unknown>): void {
  const node = assertNodeExists(journey, nodeId);
  Object.assign(node.data, data);
}

/**
 * Removes a node and any edges connected to it.
 *
 * @param journey - Journey graph to mutate
 * @param nodeId - Node ID to remove
 * @throws {JourneyDomainError} If the node does not exist
 */
export function removeNode(journey: Journey, nodeId: string): void {
  const node = assertNodeExists(journey, nodeId);
  journey.nodes.splice(journey.nodes.indexOf(node), 1);
  journey.edges = journey.edges.filter(
    (e) => e.source !== nodeId && e.target !== nodeId,
  );
}

/**
 * Adds a new flow edge between existing nodes.
 *
 * @param journey - Journey graph to mutate
 * @param input - Edge fields used to construct the new edge
 * @throws {JourneyDomainError} If source/target nodes are missing or edge already exists
 */
export function addEdge(journey: Journey, input: {
  source: string;
  target: string;
  label?: string;
  condition?: string;
}): void {
  assertNodeExists(journey, input.source);
  assertNodeExists(journey, input.target);

  const edgeId = `${EDGE_ID_PREFIX}${input.source}-${input.target}`;
  if (journey.edges.some((e) => e.id === edgeId)) {
    throw new JourneyDomainError(JourneyErrorCode.DUPLICATE_EDGE_ID, `Edge "${edgeId}" already exists`);
  }

  const edge: JourneyEdge = {
    id: edgeId,
    source: input.source,
    target: input.target,
    ...(input.label && { label: input.label }),
    ...(input.condition && { condition: input.condition }),
  };

  journey.edges.push(edge);
}

/**
 * Updates mutable fields on an existing edge.
 *
 * @param journey - Journey graph to mutate
 * @param input - Edge update payload
 * @throws {JourneyDomainError} If the edge does not exist
 */
export function updateEdge(journey: Journey, input: {
  edgeId: string;
  label?: string;
  condition?: string;
}): void {
  const idx = assertEdgeExists(journey, input.edgeId);
  const edge = journey.edges[idx];

  if (input.label !== undefined) {
    edge.label = input.label;
  }
  if (input.condition !== undefined) {
    edge.condition = input.condition;
  }
}

/**
 * Removes an edge by ID.
 *
 * @param journey - Journey graph to mutate
 * @param edgeId - Edge ID to remove
 * @throws {JourneyDomainError} If the edge does not exist
 */
export function removeEdge(journey: Journey, edgeId: string): void {
  const idx = assertEdgeExists(journey, edgeId);
  journey.edges.splice(idx, 1);
}

/**
 * Clears all nodes and edges from a journey.
 *
 * @param journey - Journey graph to mutate
 */
export function clearJourney(journey: Journey): void {
  journey.nodes = [];
  journey.edges = [];
}

// ── Configuration panel parity functions ──────────────────────────

/** Creates an ISO 8601 timestamp for history entries. */
function nowTimestamp(): string {
  return new Date().toISOString();
}

/**
 * Appends a history entry to a journeyStep node's history array.
 * Initializes the array if it does not exist.
 *
 * @param journey - Journey graph to mutate
 * @param nodeId - Target node ID
 * @param event - Description of the event
 * @throws {JourneyDomainError} If the node does not exist
 */
export function addHistoryEntry(
  journey: Journey,
  nodeId: string,
  event: string,
): void {
  const node = assertNodeExists(journey, nodeId);
  const data = node.data as Record<string, unknown>;
  if (!Array.isArray(data.history)) {
    data.history = [];
  }
  (data.history as { timestamp: string; event: string }[]).push({
    timestamp: nowTimestamp(),
    event,
  });
}

/**
 * Sets a node's status to "approved" and logs a history entry.
 *
 * @param journey - Journey graph to mutate
 * @param nodeId - Target step node ID
 * @throws {JourneyDomainError} If the node does not exist or is already approved
 */
export function approveStep(journey: Journey, nodeId: string): void {
  const node = assertNodeExists(journey, nodeId);
  const data = node.data as Record<string, unknown>;
  if (data.status === "approved") {
    throw new JourneyDomainError(JourneyErrorCode.INVALID_STATE, `Node "${nodeId}" is already approved`);
  }
  data.status = "approved";
  addHistoryEntry(journey, nodeId, "Step approved");
}

/**
 * Sets or replaces the agentMapping on an agent node and logs a history entry.
 *
 * @param journey - Journey graph to mutate
 * @param nodeId - Target agent node ID
 * @param mapping - Agent mapping fields (agentId required)
 * @throws {JourneyDomainError} If the node does not exist or is not an agent node
 */
export function mapAgent(
  journey: Journey,
  nodeId: string,
  mapping: {
    agentId: string;
    agentName?: string;
    category?: string;
    provider?: string;
    model?: string;
    cost?: string;
    rating?: number;
    about?: string;
  },
): void {
  const node = assertAgentNode(journey, nodeId);
  const data = node.data as Record<string, unknown>;
  data.agentMapping = { ...mapping };
  const name = mapping.agentName ?? mapping.agentId;
  addHistoryEntry(journey, nodeId, `Agent "${name}" mapped`);
}

/**
 * Removes the agentMapping from an agent node and logs a history entry.
 *
 * @param journey - Journey graph to mutate
 * @param nodeId - Target agent node ID
 * @throws {JourneyDomainError} If the node does not exist, is not an agent node, or has no agent mapping
 */
export function removeAgentMapping(journey: Journey, nodeId: string): void {
  const node = assertAgentNode(journey, nodeId);
  const data = node.data as Record<string, unknown>;
  if (!data.agentMapping) {
    throw new JourneyDomainError(JourneyErrorCode.NO_MAPPING, `Node "${nodeId}" has no agent mapping to remove`);
  }
  const prev = data.agentMapping as { agentName?: string; agentId?: string };
  const name = prev.agentName ?? prev.agentId ?? "unknown";
  delete data.agentMapping;
  addHistoryEntry(journey, nodeId, `Agent "${name}" mapping removed`);
}

/**
 * Sets or replaces the toolMapping on an agent node and logs a history entry.
 *
 * @param journey - Journey graph to mutate
 * @param nodeId - Target agent node ID
 * @param mapping - Tool mapping fields (toolId required)
 * @throws {JourneyDomainError} If the node does not exist or is not an agent node
 */
export function mapTool(
  journey: Journey,
  nodeId: string,
  mapping: {
    toolId: string;
    toolName?: string;
    serverName?: string;
    description?: string;
  },
): void {
  const node = assertAgentNode(journey, nodeId);
  const data = node.data as Record<string, unknown>;
  data.toolMapping = { ...mapping };
  const name = mapping.toolName ?? mapping.toolId;
  addHistoryEntry(journey, nodeId, `Tool "${name}" mapped`);
}

/**
 * Removes the toolMapping from an agent node and logs a history entry.
 *
 * @param journey - Journey graph to mutate
 * @param nodeId - Target agent node ID
 * @throws {JourneyDomainError} If the node does not exist, is not an agent node, or has no tool mapping
 */
export function removeToolMapping(journey: Journey, nodeId: string): void {
  const node = assertAgentNode(journey, nodeId);
  const data = node.data as Record<string, unknown>;
  if (!data.toolMapping) {
    throw new JourneyDomainError(JourneyErrorCode.NO_MAPPING, `Node "${nodeId}" has no tool mapping to remove`);
  }
  const prev = data.toolMapping as { toolName?: string; toolId?: string };
  const name = prev.toolName ?? prev.toolId ?? "unknown";
  delete data.toolMapping;
  addHistoryEntry(journey, nodeId, `Tool "${name}" mapping removed`);
}

/**
 * Appends a user to a node's assignedUsers array and logs a history entry.
 *
 * @param journey - Journey graph to mutate
 * @param nodeId - Target step node ID
 * @param user - User to add (name required)
 * @throws {JourneyDomainError} If the node does not exist or user is already assigned
 */
export function addUser(
  journey: Journey,
  nodeId: string,
  user: { name: string; email?: string; role?: string },
): void {
  const node = assertNodeExists(journey, nodeId);
  const data = node.data as Record<string, unknown>;
  if (!Array.isArray(data.assignedUsers)) {
    data.assignedUsers = [];
  }
  const users = data.assignedUsers as { name: string; email?: string; role?: string }[];
  if (users.some((u) => u.name === user.name)) {
    throw new JourneyDomainError(
      JourneyErrorCode.DUPLICATE_USER,
      `User "${user.name}" is already assigned to node "${nodeId}"`,
    );
  }
  users.push({ ...user });
  const roleStr = user.role ? ` as ${user.role}` : "";
  addHistoryEntry(journey, nodeId, `User "${user.name}" added${roleStr}`);
}

/**
 * Removes a user from a node's assignedUsers array by name and logs a history entry.
 *
 * @param journey - Journey graph to mutate
 * @param nodeId - Target step node ID
 * @param userName - Name of the user to remove
 * @throws {JourneyDomainError} If the node has no assigned users or user not found
 */
export function removeUser(
  journey: Journey,
  nodeId: string,
  userName: string,
): void {
  const node = assertNodeExists(journey, nodeId);
  const data = node.data as Record<string, unknown>;
  if (!Array.isArray(data.assignedUsers)) {
    throw new JourneyDomainError(JourneyErrorCode.USER_NOT_FOUND, `Node "${nodeId}" has no assigned users`);
  }
  const users = data.assignedUsers as { name: string }[];
  const idx = users.findIndex((u) => u.name === userName);
  if (idx === -1) {
    const available = users.map((u) => u.name).join(", ");
    throw new JourneyDomainError(
      JourneyErrorCode.USER_NOT_FOUND,
      `User "${userName}" not found on node "${nodeId}". Assigned users: [${available}]`,
    );
  }
  users.splice(idx, 1);
  addHistoryEntry(journey, nodeId, `User "${userName}" removed`);
}
