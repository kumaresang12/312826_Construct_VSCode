/**
 * Centralized file-type registry for extension-based routing.
 *
 * Maps file extensions to open commands and dedicated tool constraints,
 * replacing scattered `.endsWith()` and regex checks across tool handlers.
 *
 * @module tools/filesystem/file-types
 */

import { JOURNEY_EXTENSION } from '../../journey/schema';

interface FileTypeEntry {
  readonly extensions: readonly string[];
  readonly openCommand?: string;
  readonly openArgs?: readonly string[];
  readonly dedicatedDeleteTool?: string;
}

const FILE_TYPES: readonly FileTypeEntry[] = [
  {
    extensions: [JOURNEY_EXTENSION],
    openCommand: 'vscode.openWith',
    openArgs: ['construct.journey'],
    dedicatedDeleteTool: 'delete_journey',
  },
  {
    extensions: ['.md', '.markdown'],
    // No openCommand: .md files are written silently to disk.
    // They must not override the active .board editor.
  },
];

/**
 * Finds the file-type entry matching the given path by extension.
 *
 * @param path - File path to match against registered extensions
 * @returns The matching entry, or undefined if no extension matches
 */
export function findFileType(path: string): FileTypeEntry | undefined {
  const lower = path.toLowerCase();
  return FILE_TYPES.find((ft) => ft.extensions.some((ext) => lower.endsWith(ext)));
}

/**
 * Returns the name of a dedicated delete tool for this file type, if one exists.
 *
 * @param path - File path to check
 * @returns The dedicated tool name (e.g. "delete_journey"), or undefined
 */
export function hasDedicatedDeleteTool(path: string): string | undefined {
  return findFileType(path)?.dedicatedDeleteTool;
}
