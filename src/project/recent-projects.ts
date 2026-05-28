/**
 * Recent projects persistence — read, track, and remove project entries
 * from VSCode global state.
 *
 * @module project/recent-projects
 */

import type * as vscode from 'vscode';

/** Shape of a recent project entry persisted in global state. */
export interface RecentProject {
  name: string;
  folderUri: string;
  backendUrl: string;
  lastOpened: string;
}

/** Global state key for the recent projects list. */
const RECENT_PROJECTS_KEY = 'construct.recentProjects';

/** Maximum number of recent projects to retain. */
const MAX_RECENT = 10;

/**
 * Reads the recent projects list from global state.
 *
 * @param state - Memento containing persisted recent projects
 * @returns Array of recent project entries (newest first)
 */
export function getRecentProjects(state: vscode.Memento): RecentProject[] {
  return state.get<RecentProject[]>(RECENT_PROJECTS_KEY, []);
}

/**
 * Adds or updates a project in the recent projects list.
 *
 * Moves the project to the top and trims the list to {@link MAX_RECENT} entries.
 *
 * @param state - Memento for persistence
 * @param name - Project display name
 * @param folderUri - Folder URI string
 * @param backendUrl - Backend API URL
 */
export async function trackProject(
  state: vscode.Memento,
  name: string,
  folderUri: string,
  backendUrl: string,
): Promise<void> {
  const recents = getRecentProjects(state).filter((p) => p.folderUri !== folderUri);
  recents.unshift({
    name,
    folderUri,
    backendUrl,
    lastOpened: new Date().toISOString(),
  });
  await state.update(RECENT_PROJECTS_KEY, recents.slice(0, MAX_RECENT));
}

/**
 * Removes a project from the recent projects list.
 *
 * @param state - Memento for persistence
 * @param folderUri - Folder URI string of the project to remove
 * @returns Updated list of recent projects
 */
export async function removeProject(
  state: vscode.Memento,
  folderUri: string,
): Promise<RecentProject[]> {
  const recents = getRecentProjects(state).filter((p) => p.folderUri !== folderUri);
  await state.update(RECENT_PROJECTS_KEY, recents);
  return recents;
}
