/**
 * Polls Hub REST endpoints for execution status and updates journey node
 * statuses in open `.journey` documents.
 *
 * Compatible with future Temporal durability — uses polling, not push.
 *
 * @module services/execution-watcher
 */

import { hubFetch } from '../transport/hub-fetch';

const POLL_INTERVAL_MS = 2_000;

type HubStatus = "running" | "completed" | "failed" | "pending" | "cancelled";

const TERMINAL_STATUSES: ReadonlySet<string> = new Set<HubStatus>(["completed", "failed", "cancelled"]);

/** Maps Hub execution status values to journey node status values. */
const STATUS_MAP: Readonly<Record<HubStatus, string>> = {
  running: "in_progress",
  completed: "completed",
  failed: "failed",
  pending: "pending",
  cancelled: "cancelled",
};

function mapHubActivityStatus(hubStatus: string): string {
  return STATUS_MAP[hubStatus as HubStatus] ?? hubStatus;
}

interface ActivityStatusResponse {
  status: string;
  result?: string | null;
  error?: string | null;
}

interface ExecutionStatusResponse {
  execution_id: string;
  workflow: string;
  journey_name: string;
  status: string;
  activities: Record<string, ActivityStatusResponse>;
}

/** Output captured from a terminal activity. */
interface ActivityOutput {
  result?: string;
  error?: string;
}

interface WatchEntry {
  timer: ReturnType<typeof setInterval>;
  /** Last activity statuses successfully persisted to journey documents. */
  previousStatuses: Map<string, string>;
  /** Node IDs whose output has already been persisted (write-once guard). */
  persistedOutputs: Set<string>;
  /** True until the first successful poll — triggers stale data cleanup. */
  fresh: boolean;
}

/** Minimal node shape needed for status updates. */
export interface JourneyDocumentNode {
  id: string;
  data: Record<string, unknown>;
}

/** A parsed journey document with its editor URI. */
export interface JourneyDocument {
  uri: string;
  content: { name: string; nodes: JourneyDocumentNode[] };
}

/** Port for reading and writing journey documents (implemented by the host layer). */
export interface JourneyDocumentPort {
  /** Returns parsed journey documents whose file name matches the journey extension. */
  getOpenJourneys(): JourneyDocument[];
  /**
   * Writes updated JSON content back to the document at the given URI.
   *
   * @param uri - Document URI to write.
   * @param content - Serializable journey payload (typically `doc.content`).
   * @returns Resolves when persistence completes.
   * @throws If the write fails (caller may retry on the next poll).
   */
  writeJourney(uri: string, content: unknown): Promise<void>;
}

/**
 * Watches running workflow executions by polling the Hub REST API and
 * writing updated node statuses back into open `.journey` documents.
 */
export class ExecutionWatcher {
  private readonly watches = new Map<string, WatchEntry>();

  constructor(private readonly documentPort: JourneyDocumentPort) {}

  /**
   * Begin polling for a specific execution. If `executionId` is already
   * watched, this is a no-op.
   *
   * @param statusUrl - Full URL for the execution status endpoint (returned by the Hub tool)
   * @param executionId - ID returned by `run_journey_agent` (used as dedup key)
   * @param journeyName - Journey file name (without extension) to update
   */
  startWatching(
    statusUrl: string,
    executionId: string,
    journeyName: string,
  ): void {
    if (this.watches.has(executionId)) {
      return;
    }

    const entry: WatchEntry = {
      timer: setInterval(
        () => void this.poll(statusUrl, executionId, journeyName),
        POLL_INTERVAL_MS,
      ),
      previousStatuses: new Map(),
      persistedOutputs: new Set(),
      fresh: true,
    };
    this.watches.set(executionId, entry);

    void this.poll(statusUrl, executionId, journeyName);
  }

  /** Stops all active polling timers and clears the watch registry. */
  stopAll(): void {
    for (const entry of this.watches.values()) {
      clearInterval(entry.timer);
    }
    this.watches.clear();
  }

  /** Disposes this watcher, stopping all active polls. Safe to call multiple times. */
  dispose(): void {
    this.stopAll();
  }

  private stopWatching(executionId: string): void {
    const entry = this.watches.get(executionId);
    if (entry) {
      clearInterval(entry.timer);
      this.watches.delete(executionId);
    }
  }

  private async poll(
    statusUrl: string,
    executionId: string,
    journeyName: string,
  ): Promise<void> {
    const entry = this.watches.get(executionId);
    if (!entry) {
      return;
    }

    if (entry.fresh) {
      await this.clearExecutionState(journeyName);
      entry.fresh = false;
    }

    let data: ExecutionStatusResponse;
    try {
      const resp = await hubFetch(statusUrl);
      if (!resp.ok) {
        return;
      }
      data = (await resp.json()) as ExecutionStatusResponse;
    } catch {
      return;
    }

    const changed = new Map<string, string>();
    const outputs = new Map<string, ActivityOutput>();
    for (const [nodeId, info] of Object.entries(data.activities)) {
      const mapped = mapHubActivityStatus(info.status);
      if (entry.previousStatuses.get(nodeId) !== mapped) {
        changed.set(nodeId, mapped);
      }
      if (TERMINAL_STATUSES.has(info.status) && !entry.persistedOutputs.has(nodeId)) {
        const output: ActivityOutput = {};
        if (info.result) {
          output.result = info.result;
        }
        if (info.error) {
          output.error = info.error;
        }
        if (output.result || output.error) {
          outputs.set(nodeId, output);
        }
      }
    }

    if (changed.size > 0 || outputs.size > 0) {
      try {
        const reconciled = await this.updateJourneyDocuments(journeyName, changed, outputs);
        for (const [nodeId, mapped] of changed) {
          if (reconciled.has(nodeId)) {
            entry.previousStatuses.set(nodeId, mapped);
          }
        }
        for (const nodeId of outputs.keys()) {
          if (reconciled.has(nodeId)) {
            entry.persistedOutputs.add(nodeId);
          }
        }
      } catch {
        // Leave previousStatuses unchanged so the next poll retries persistence.
      }
    }

    if (TERMINAL_STATUSES.has(data.status)) {
      this.stopWatching(executionId);
    }
  }

  /**
   * Removes `executionOutput` and `executionError` from every node in
   * matching journey documents so a new execution starts with a clean slate.
   */
  private async clearExecutionState(journeyName: string): Promise<void> {
    for (const doc of this.documentPort.getOpenJourneys()) {
      if (doc.content.name !== journeyName) {
        continue;
      }

      let modified = false;
      for (const node of doc.content.nodes) {
        if (node.data.executionOutput !== undefined) {
          delete node.data.executionOutput;
          modified = true;
        }
        if (node.data.executionError !== undefined) {
          delete node.data.executionError;
          modified = true;
        }
      }

      if (modified) {
        await this.documentPort.writeJourney(doc.uri, doc.content);
      }
    }
  }

  /**
   * Applies status and output updates to open journey documents with the given name.
   *
   * @returns Node IDs that were reconciled (already matched or written). Empty
   * when no matching journey is open — callers should not advance `previousStatuses`
   * for those nodes until a document is available.
   */
  private async updateJourneyDocuments(
    journeyName: string,
    changes: Map<string, string>,
    outputs: Map<string, ActivityOutput>,
  ): Promise<ReadonlySet<string>> {
    const reconciled = new Set<string>();

    for (const doc of this.documentPort.getOpenJourneys()) {
      if (doc.content.name !== journeyName) {
        continue;
      }

      let modified = false;
      for (const node of doc.content.nodes) {
        const newStatus = changes.get(node.id);
        if (newStatus !== undefined && node.data.status !== newStatus) {
          node.data.status = newStatus;
          modified = true;
        }

        const output = outputs.get(node.id);
        if (output) {
          if (output.result) {
            node.data.executionOutput = output.result;
            modified = true;
          }
          if (output.error) {
            node.data.executionError = output.error;
            modified = true;
          }
        }

        if (newStatus !== undefined || output) {
          reconciled.add(node.id);
        }
      }

      if (modified) {
        await this.documentPort.writeJourney(doc.uri, doc.content);
      }
    }

    return reconciled;
  }
}
