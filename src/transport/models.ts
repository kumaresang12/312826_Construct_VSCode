/**
 * Dynamic model fetcher.
 *
 * Fetches the available model list from the Integration Hub's
 * `GET /v1/models` endpoint and caches it in memory.
 * Falls back to compile-time defaults when the Hub is unreachable.
 *
 * @module transport/models
 */

import { PLACEHOLDER_MODEL } from './client';
import { hubFetch } from './hub-fetch';

/** Model descriptor returned by the Hub's `/models` endpoint. */
export interface ModelInfo {
  /** Model identifier passed to the Anthropic SDK (e.g. `claude-sonnet-4-20250514`). */
  id: string;
  /** Human-readable label shown in the model switcher UI. */
  label: string;
}

const MODELS_PATH = '/v1/models';

const FALLBACK: readonly ModelInfo[] = [{ id: PLACEHOLDER_MODEL, label: 'Integration Hub' }];

let cached: readonly ModelInfo[] | undefined;

/**
 * Fetch available models from the Hub and cache the result.
 * Returns the cached value on subsequent calls unless the cache is cleared.
 */
export async function fetchAvailableModels(backendUrl: string): Promise<readonly ModelInfo[]> {
  if (cached !== undefined) {
    return cached;
  }

  try {
    const resp = await hubFetch(`${backendUrl}${MODELS_PATH}`);
    if (!resp.ok) {
      console.warn(`[Construct] Failed to fetch models: ${resp.status}`);
      return FALLBACK;
    }
    const body = (await resp.json()) as Record<string, unknown>;
    // Support both custom { models: [...] } and OpenAI-compatible { data: [...] } shapes.
    const raw = Array.isArray(body.models)
      ? body.models
      : Array.isArray(body.data)
        ? body.data
        : null;
    if (!raw) {
      console.warn('[Construct] Invalid models response shape');
      return FALLBACK;
    }
    cached = raw.map((m: Record<string, unknown>) => ({
      id: typeof m.id === 'string' ? m.id : String(m.id ?? ''),
      // OpenAI model objects use only `id` (no `name`); fall back to id for the label.
      label:
        typeof m.name === 'string' ? m.name : typeof m.id === 'string' ? m.id : String(m.id ?? ''),
    }));
    return cached;
  } catch {
    console.warn('[Construct] Could not reach Hub for models, using defaults');
    return FALLBACK;
  }
}

/** Return the cached models, or the fallback if not yet fetched. */
export function getCachedModels(): readonly ModelInfo[] {
  return cached ?? FALLBACK;
}

/** Clear the cached models so the next call to {@link fetchAvailableModels} re-fetches. */
export function clearModelsCache(): void {
  cached = undefined;
}
