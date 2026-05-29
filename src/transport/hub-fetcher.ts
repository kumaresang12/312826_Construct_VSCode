/**
 * Generic Hub-backed cached fetcher factory.
 * Eliminates duplicated fetch/cache/fallback logic across stages and categories.
 *
 * @module transport/hub-fetcher
 */

import { hubFetch } from './hub-fetch';

/** Configuration for a Hub-backed cached fetcher. */
export interface HubFetcherConfig<T> {
  /** API path (e.g. `/workflow/stages`). */
  path: string;
  /** Validates and transforms the raw JSON response into the config type. Returns `undefined` on invalid shape. */
  validate: (body: Record<string, unknown>) => T | undefined;
  /** Fallback value used when the Hub is unreachable or returns an invalid response. */
  fallback: T;
  /** Human-readable label for log messages (e.g. "workflow stages"). */
  label: string;
}

/** Operations exposed by a Hub-backed cached fetcher. */
export interface HubFetcher<T> {
  /** Fetch from the Hub and cache. Returns cached value on subsequent calls. */
  fetch: (backendUrl: string) => Promise<T>;
  /** Return cached value, or fallback if not yet fetched. */
  getCached: () => T;
  /** Clear cache so the next fetch re-requests from the Hub. */
  clearCache: () => void;
}

/**
 * Creates a Hub-backed cached fetcher with standardized fetch, cache, fallback, and logging.
 *
 * @param config - Endpoint path, validator, fallback, and display label
 * @returns Fetcher with `fetch`, `getCached`, and `clearCache` operations
 */
export function createHubFetcher<T>(config: HubFetcherConfig<T>): HubFetcher<T> {
  const { path, validate, fallback, label } = config;
  let cached: T | undefined;

  const warnFallback = (reason: string) => {
    console.warn(`[Construct] ${reason}`);
    console.warn(`[Construct] Using compile-time ${label} fallback — Hub may be down`);
  };

  return {
    async fetch(backendUrl: string): Promise<T> {
      if (cached !== undefined) {return cached;}

      try {
        const resp = await hubFetch(`${backendUrl}${path}`);
        if (!resp.ok) {
          warnFallback(`Failed to fetch ${label}: ${resp.status}`);
          return fallback;
        }
        const body = (await resp.json()) as Record<string, unknown>;
        const result = validate(body);
        if (!result) {
          warnFallback(`Invalid ${label} response shape`);
          return fallback;
        }
        cached = result;
        return cached;
      } catch {
        warnFallback(`Could not reach Hub for ${label}`);
        return fallback;
      }
    },

    getCached(): T {
      return cached ?? fallback;
    },

    clearCache(): void {
      cached = undefined;
    },
  };
}
