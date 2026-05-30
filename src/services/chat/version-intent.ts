/**
 * Version intent detection for plan version selection.
 *
 * Parses natural-language user messages to detect whether the user wants to
 * execute a specific historical plan version, and resolves it to a concrete
 * 1-based version number to pass as `target_plan_version` in the request body.
 *
 * @module services/chat/version-intent
 */

/** Result when a version execution intent is detected. */
export interface VersionIntent {
  /** 1-based plan version number to send as `target_plan_version`. */
  targetPlanVersion: number;
  /** The workflow id that owns the versioned plan. */
  workflowId: string;
}

/**
 * Detects whether the user's message expresses intent to execute a specific
 * plan version and resolves it to a concrete version number.
 *
 * Returns `null` when no version-specific intent is detected — the caller
 * should proceed with the default (latest) plan.
 *
 * @param text - Raw user message text
 * @param workflowId - Active workflow id for this session (required to build the intent)
 * @param currentPlanVersion - The most recently received plan_version for this session
 * @returns Resolved intent or null
 */
export function detectVersionIntent(
  text: string,
  workflowId: string | undefined,
  currentPlanVersion: number | undefined,
): VersionIntent | null {
  if (!workflowId) {
    return null;
  }

  const lower = text.toLowerCase();

  // ── Explicit "execute/run version N" or "execute/run vN" ──────────────────
  // e.g. "execute v1", "run version 2", "execute plan version 3"
  const explicitMatch =
    /(?:execute|run|use|pick|select)\s+(?:plan\s+)?(?:version\s+|v)(\d+)/i.exec(text);
  if (explicitMatch) {
    const v = parseInt(explicitMatch[1]!, 10);
    if (v >= 1) {
      return { targetPlanVersion: v, workflowId };
    }
  }

  // ── "the Nth one" — ordinal references ────────────────────────────────────
  // e.g. "execute the first one", "run the second one"
  const ORDINALS: Record<string, number> = {
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5,
    sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  };
  for (const [word, n] of Object.entries(ORDINALS)) {
    if (
      lower.includes(word) &&
      /(?:execute|run|use|pick|select|go with|try)\b/.test(lower)
    ) {
      return { targetPlanVersion: n, workflowId };
    }
  }

  // ── Relative "previous / older / prior / last" ────────────────────────────
  // e.g. "execute the previous one", "run the older one", "use the prior plan"
  if (
    /(?:execute|run|use|pick|select|go with|try)\b/.test(lower) &&
    /\b(?:previous|prior|older|earlier|before|last)\b/.test(lower)
  ) {
    if (currentPlanVersion !== undefined && currentPlanVersion > 1) {
      return { targetPlanVersion: currentPlanVersion - 1, workflowId };
    }
    // If we're already at v1 or unknown, fall through (no valid prior version)
    return null;
  }

  // ── "the original" / "the first" (without ordinal word) ───────────────────
  if (
    /(?:execute|run|use|pick|select|go with|try)\b/.test(lower) &&
    /\b(?:original|initial|beginning|start|earliest)\b/.test(lower)
  ) {
    return { targetPlanVersion: 1, workflowId };
  }

  return null;
}
