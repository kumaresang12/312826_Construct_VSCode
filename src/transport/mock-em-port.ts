/**
 * Mock Enterprise Memory port for Ask Mode frontend development.
 *
 * Implements the same EnterpriseMemoryPort interface as the real EM adapter so
 * the turn-orchestrator can swap it in without any other changes.
 *
 * How retrieval works (no Milvus, no HTTP calls):
 *   1. Tokenise the user question into keywords (stop-words removed).
 *   2. Walk every step in every Method One JSON file under `dataDir`.
 *   3. Score each step: +2 if a keyword appears in the stepName, +1 for
 *      stepDescription. Steps with score > 0 are candidate chunks.
 *   4. Return the top-K candidates sorted by descending score.
 *
 * This mirrors what the real EM service does via Milvus vector search, just
 * with BM25-style keyword scoring instead of dense embeddings.
 *
 * Usage:
 *   const port = new MockEnterpriseMemoryPort(dataDir);
 *   const chunks = await port.search('SAP architecture phases', 5);
 *
 * Replace with a real EnterpriseMemoryPort implementation once EM is
 * accessible in the dev environment.
 *
 * @module transport/mock-em-port
 */

import * as fs from 'fs';
import * as path from 'path';
import type { EMChunk, EnterpriseMemoryPort } from '../brain/ports';

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

interface MethodOneStep {
  phase: string;
  stepNumber: number;
  stepName: string;
  stepDescription: string;
}

// ---------------------------------------------------------------------------
// Tokenisation
// ---------------------------------------------------------------------------

/**
 * Words that carry no discriminative signal and would inflate scores for every
 * chunk.  Kept short — the goal is speed, not NLP precision.
 */
const STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'in',
  'on',
  'at',
  'to',
  'for',
  'of',
  'with',
  'by',
  'from',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'this',
  'that',
  'what',
  'how',
  'do',
  'does',
  'can',
  'i',
  'we',
  'you',
  'tell',
  'me',
  'about',
  'give',
  'show',
  'list',
  'get',
  'want',
  'need',
  'will',
  'would',
  'could',
  'should',
  'its',
  'it',
  'my',
  'our',
  'their',
  'have',
  'has',
  'had',
  'not',
  'no',
  'any',
  'some',
  'all',
  'when',
  'where',
]);

/** Max chars of stepDescription to include in a chunk (context-window budget). */
const DESCRIPTION_MAX_CHARS = 400;

/**
 * Splits `text` into lowercase alpha-numeric tokens after removing stop words
 * and tokens shorter than 3 characters.
 */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/**
 * BM25-inspired keyword score for one Method One step.
 *
 * Weights:
 *   +3  keyword appears in stepName (exact word boundary)
 *   +2  keyword appears anywhere in stepName (substring)
 *   +1  keyword appears in stepDescription
 */
function scoreStep(keywords: string[], step: MethodOneStep): number {
  if (keywords.length === 0) return 0;

  const nameLower = step.stepName.toLowerCase();
  const descLower = step.stepDescription.toLowerCase();

  let score = 0;
  for (const kw of keywords) {
    const nameWordBoundary = new RegExp(`\\b${kw}\\b`).test(nameLower);
    if (nameWordBoundary) {
      score += 3;
    } else if (nameLower.includes(kw)) {
      score += 2;
    } else if (descLower.includes(kw)) {
      score += 1;
    }
  }
  return score;
}

// ---------------------------------------------------------------------------
// MockEnterpriseMemoryPort
// ---------------------------------------------------------------------------

/**
 * Development mock for the Enterprise Memory retrieval port.
 *
 * Loads all `*.json` files from `dataDir` (Method One plans), scores each step
 * against the user's question, and returns the top-K most relevant chunks.
 *
 * The returned {@link EMChunk} objects are fed into {@link MockAskModelPort} as
 * grounding context so the mock "LLM" can produce answers rooted in real
 * Method One knowledge — not fabricated facts.
 */
export class MockEnterpriseMemoryPort implements EnterpriseMemoryPort {
  constructor(private readonly dataDir: string) {}

  async search(query: string, topK = 5): Promise<EMChunk[]> {
    const keywords = tokenize(query);

    // No useful tokens → return empty (caller will use fallback answer)
    if (keywords.length === 0) {
      return [];
    }

    let files: string[];
    try {
      files = fs.readdirSync(this.dataDir).filter((f) => f.endsWith('.json'));
    } catch {
      // dataDir not accessible (e.g. running in a test environment without the
      // data folder mounted) — degrade gracefully to empty results.
      return [];
    }

    const candidates: EMChunk[] = [];

    for (const file of files) {
      const source = file.replace('.json', '');
      let steps: MethodOneStep[];

      try {
        const raw = fs.readFileSync(path.join(this.dataDir, file), 'utf-8');
        steps = JSON.parse(raw) as MethodOneStep[];
      } catch {
        // Malformed JSON — skip this file silently.
        continue;
      }

      for (const step of steps) {
        const score = scoreStep(keywords, step);
        if (score > 0) {
          candidates.push({
            source,
            phase: step.phase,
            stepName: step.stepName,
            stepDescription: step.stepDescription.slice(0, DESCRIPTION_MAX_CHARS),
            score,
          });
        }
      }
    }

    // Sort descending by score, return top-K
    return candidates.sort((a, b) => b.score - a.score).slice(0, topK);
  }
}
