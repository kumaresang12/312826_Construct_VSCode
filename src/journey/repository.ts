/**
 * Journey repository port — abstraction for journey persistence.
 * Pure domain; no VSCode imports.
 *
 * @module journey/repository
 */

import type { Journey } from "./schema";

/**
 * Port for reading and writing journey files.
 * Implementations use VSCode workspace APIs (see io.ts).
 */
export interface JourneyRepository {
  /**
   * Reads and parses a journey from the given URI.
   * @param uri - Absolute URI of the .journey file
   * @returns Parsed and validated Journey
   * @throws {ToolError} If the file cannot be read, parsed, or validated
   */
  read(uri: string): Promise<Journey>;

  /**
   * Writes a journey to the given URI.
   * @param uri - Absolute URI of the .journey file
   * @param journey - Journey graph to serialize
   */
  write(uri: string, journey: Journey): Promise<void>;
}
