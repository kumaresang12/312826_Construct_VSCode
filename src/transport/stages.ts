/**
 * Dynamic workflow stage fetcher.
 *
 * Fetches the canonical stage list from the Integration Hub's
 * `GET /workflow/stages` endpoint and caches it in memory.
 * Falls back to compile-time defaults when the Hub is unreachable.
 *
 * @module transport/stages
 */

import { WORKFLOW_STAGES } from '../brain/types';
import { createHubFetcher } from './hub-fetcher';

/** Workflow stage configuration fetched from the Hub's `/workflow/stages` endpoint. */
export interface WorkflowStagesConfig {
  /** Ordered list of workflow stage identifiers (e.g. `["THINKING", "PLAN_READY", ...]`). */
  stages: readonly string[];
  /** The stage used for new projects or when no persisted stage exists. */
  defaultStage: string;
}

const fetcher = createHubFetcher<WorkflowStagesConfig>({
  path: '/workflow/stages',
  label: 'workflow stages',
  fallback: { stages: WORKFLOW_STAGES, defaultStage: WORKFLOW_STAGES[0] },
  validate: (body) => {
    const stages = body.stages;
    const defaultStage = body.default_stage;
    if (
      !Array.isArray(stages) ||
      !stages.every((s) => typeof s === 'string') ||
      typeof defaultStage !== 'string'
    ) {
      return undefined;
    }
    return { stages, defaultStage };
  },
});

export const fetchWorkflowStages = fetcher.fetch;
export const getCachedStages = fetcher.getCached;
export const clearStagesCache = fetcher.clearCache;
