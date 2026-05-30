/**
 * Dynamic agent category fetcher.
 *
 * Fetches the canonical category list from the Integration Hub's
 * `GET /agents/categories` endpoint and caches it in memory.
 * Falls back to compile-time defaults when the Hub is unreachable.
 *
 * @module transport/categories
 */

import { AGENT_CATEGORIES } from '../brain/types';
import { createHubFetcher } from './hub-fetcher';

/** Agent category configuration fetched from the Hub's `/agents/categories` endpoint. */
export interface AgentCategoriesConfig {
  /** Sorted list of agent category identifiers (e.g. `["architect", "coder", ...]`). */
  categories: readonly string[];
}

const fetcher = createHubFetcher<AgentCategoriesConfig>({
  path: '/agents/categories',
  label: 'agent categories',
  fallback: { categories: AGENT_CATEGORIES },
  validate: (body) => {
    const categories = body.categories;
    if (
      !Array.isArray(categories) ||
      !categories.every((c) => typeof c === 'string')
    ) {
      return undefined;
    }
    return { categories };
  },
});

export const fetchAgentCategories = fetcher.fetch;
export const getCachedCategories = fetcher.getCached;
export const clearCategoriesCache = fetcher.clearCache;
