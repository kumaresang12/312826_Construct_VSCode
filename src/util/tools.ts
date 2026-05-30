/**
 * Generic name-extraction helpers for items with a `name` property.
 * No domain-specific imports — used by brain and services.
 * @module util/tools
 */

/**
 * Extracts names from items with a `name` property into a set for fast lookup.
 *
 * @param items - Array of items with a string `name` property
 * @returns Set of name strings
 */
export function collectNamesFromTools<T extends { name: string }>(
  items: readonly T[],
): Set<string> {
  return new Set(items.map((t) => t.name));
}
