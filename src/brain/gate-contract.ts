/**
 * Gate contract — types, defaults, and Hub fetcher for workflow gate names.
 *
 * The Integration Hub is the single authority for gate definitions.  Construct
 * fetches the contract at startup via ``GET /workflow/graph`` and extracts
 * gate names and stage-gate mappings.  If the Hub is unreachable the extension
 * falls back to {@link DEFAULT_GATE_CONTRACT}.
 *
 * @module brain/gate-contract
 */

import { hubFetch } from '../transport/hub-fetch';

/** Gate and stage-gate information extracted from the Hub's workflow graph. */
export interface GateContract {
  /** Gate name → metadata. Keys are the canonical gate identifiers. */
  readonly gates: Readonly<Record<string, { readonly guidance: string }>>;
  /** Stage name → gate names required to enter that stage. */
  readonly stageGates: Readonly<Record<string, readonly string[]>>;
}

/** Resolved gate names extracted from a {@link GateContract}. */
export interface GateNames {
  readonly planGate: string;
  readonly journeyGate: string;
  readonly saveGate: string;
}

/**
 * Fallback contract matching the Hub's current gate definitions.
 * Used when the Hub is unreachable at startup so the extension
 * degrades gracefully to its previous hardcoded behavior.
 */
export const DEFAULT_GATE_CONTRACT: GateContract = {
  gates: {
    has_plan: { guidance: 'Create a plan to satisfy this requirement.' },
    has_journey: { guidance: 'Create a journey visualization to satisfy this requirement.' },
    is_saved: { guidance: 'Save the project to satisfy this requirement.' },
  },
  stageGates: {
    PLAN_READY: ['has_plan'],
    APPROVED: ['is_saved', 'has_journey'],
  },
};

const DEFAULT_GATE_NAMES: GateNames = {
  planGate: 'has_plan',
  journeyGate: 'has_journey',
  saveGate: 'is_saved',
};

/** Maps each gate role to the canonical gate key expected from the Hub. */
const ROLE_TO_GATE_KEY: Readonly<Record<keyof GateNames, string>> = {
  planGate: 'has_plan',
  journeyGate: 'has_journey',
  saveGate: 'is_saved',
};

/**
 * Extract well-known gate name strings from a contract.
 *
 * Uses exact key lookup against the Hub's canonical gate names.
 * Falls back to {@link DEFAULT_GATE_NAMES} when a gate is absent.
 */
export function gateNames(contract: GateContract): GateNames {
  const keys = new Set(Object.keys(contract.gates));
  return {
    planGate: keys.has(ROLE_TO_GATE_KEY.planGate) ? ROLE_TO_GATE_KEY.planGate : DEFAULT_GATE_NAMES.planGate,
    journeyGate: keys.has(ROLE_TO_GATE_KEY.journeyGate) ? ROLE_TO_GATE_KEY.journeyGate : DEFAULT_GATE_NAMES.journeyGate,
    saveGate: keys.has(ROLE_TO_GATE_KEY.saveGate) ? ROLE_TO_GATE_KEY.saveGate : DEFAULT_GATE_NAMES.saveGate,
  };
}

const GRAPH_PATH = '/workflow/graph';

/**
 * Fetch the gate contract from the Integration Hub's workflow graph endpoint.
 *
 * @param backendUrl - Base URL of the Integration Hub (from ``.construct``)
 * @returns The Hub's gate contract, or {@link DEFAULT_GATE_CONTRACT} on failure
 */
export async function fetchGateContract(backendUrl: string): Promise<GateContract> {
  try {
    const resp = await hubFetch(`${backendUrl}${GRAPH_PATH}`);
    if (!resp.ok) {
      return DEFAULT_GATE_CONTRACT;
    }
    const body = (await resp.json()) as Record<string, unknown>;
    const gateGuidance = body.gate_guidance as
      | Record<string, { guidance: string }>
      | undefined;
    const stageGates = body.stage_gates as
      | Record<string, string[]>
      | undefined;
    if (!gateGuidance || !stageGates) {
      return DEFAULT_GATE_CONTRACT;
    }
    return { gates: gateGuidance, stageGates };
  } catch {
    return DEFAULT_GATE_CONTRACT;
  }
}
