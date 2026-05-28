/**
 * MCP client manager: connects to stdio/HTTP servers, manages tool discovery.
 * Pure domain — communicates with host via McpHostCallbacks.
 *
 * @module mcp/client-manager
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  CreateMessageRequestSchema,
  ElicitRequestSchema,
  ListRootsRequestSchema,
  LoggingMessageNotificationSchema,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type {
  Tool,
  Resource,
  ResourceTemplate,
  Prompt,
} from "@modelcontextprotocol/sdk/types.js";
import type { McpServerConfig, McpHostCallbacks } from "./types";
import type { ToolActionRegistry } from "./tool-actions";
import { toolActionSchema } from "./tool-actions";
import { toErrorMessage } from "../util/errors";

const SERVER_NOT_CONNECTED = (serverName: string): string =>
  `MCP server "${serverName}" not connected`;

const CLIENT_NAME = "construct";
const CLIENT_VERSION = "0.1.0";

/** Internal state for a single connected MCP server. Not exposed. */
interface ManagedServer {
  /** The low-level MCP client instance. */
  readonly client: Client;
  /** List of tools discovered on this server. */
  tools: Tool[];
}

/**
 * Manages the lifecycle of MCP client connections.
 *
 * Handles transport creation (stdio/HTTP), capability negotiation, tool discovery,
 * and host callback registration (sampling, elicitation, roots, logging, list changes).
 * Communicates with the extension host exclusively through {@link McpHostCallbacks}.
 */
export class McpClientManager {
  private readonly servers = new Map<string, ManagedServer>();

  /**
   * Creates an MCP client manager with host callbacks and an optional tool action registry.
   *
   * @param callbacks        - Host implementation for sampling, elicitation, roots, logging
   * @param actionRegistry   - Optional registry of custom notification handlers for tool actions
   * @param getAuthHeaders   - Optional async function that returns auth headers to inject into
   *                           every HTTP MCP request (e.g. `{ Authorization: 'Bearer <jwt>' }`).
   *                           Called lazily on each request so tokens can be refreshed transparently.
   */
  constructor(
    private readonly callbacks: McpHostCallbacks,
    private readonly actionRegistry?: ToolActionRegistry,
    private readonly getAuthHeaders?: () => Promise<Record<string, string>>,
  ) {}

  private getRequiredServer(serverName: string): ManagedServer {
    const server = this.servers.get(serverName);
    if (!server) {
      throw new Error(SERVER_NOT_CONNECTED(serverName));
    }
    return server;
  }

  /**
   * Connects to all configured MCP servers in parallel.
   * Individual connection failures do not prevent other servers from connecting.
   *
   * @param configs - Server configurations from the `.construct` project file
   * @returns Array of servers that failed to connect, with their errors
   */
  async connectAll(
    configs: McpServerConfig[],
  ): Promise<{ name: string; error: Error }[]> {
    const results = await Promise.allSettled(
      configs.map((c) => this.connect(c)),
    );
    return results
      .map((result, i) =>
        result.status === "rejected"
          ? {
              name: configs[i].name,
              error:
                result.reason instanceof Error
                  ? result.reason
                  : new Error(toErrorMessage(result.reason)),
            }
          : null,
      )
      .filter((f): f is { name: string; error: Error } => f !== null);
  }

  /**
   * Connects to a single MCP server. If already connected, disconnects first.
   * Registers host callback handlers and discovers available tools.
   *
   * @param config - Server configuration (stdio or HTTP)
   */
  async connect(config: McpServerConfig): Promise<void> {
    if (this.servers.has(config.name)) {
      await this.disconnect(config.name);
    }

    const client = new Client(
      { name: CLIENT_NAME, version: CLIENT_VERSION },
      {
        capabilities: {
          sampling: {},
          elicitation: {},
          roots: { listChanged: true },
        },
      },
    );

    this.registerHandlers(client, config.name);

    const transport = this.createTransport(config);
    await client.connect(transport);

    const { tools } = await client.listTools();

    this.servers.set(config.name, { client, tools });
  }

  /**
   * Disconnects a server by name. No-op if the server is not connected.
   *
   * @param name - The name of the server to disconnect
   */
  async disconnect(name: string): Promise<void> {
    const server = this.servers.get(name);
    if (!server) {
      return;
    }
    await server.client.close();
    this.servers.delete(name);
  }

  /** Disconnects all connected servers. */
  async disconnectAll(): Promise<void> {
    await Promise.all(
      [...this.servers.keys()].map((name) => this.disconnect(name)),
    );
  }

  /**
   * Returns the low-level MCP `Client` for a server, or `undefined` if not connected.
   *
   * @param serverName - The name of the server
   * @returns The MCP client or undefined
   */
  getClient(serverName: string): Client | undefined {
    return this.servers.get(serverName)?.client;
  }

  /** Notifies all connected servers that the workspace roots have changed. */
  async notifyRootsChanged(): Promise<void> {
    await Promise.all(
      [...this.servers.values()].map((s) =>
        s.client.sendRootsListChanged().catch(() => {}),
      ),
    );
  }

  /**
   * Re-fetches tools from all connected MCP servers and updates the cache.
   * Call before each turn to pick up tools added since the initial connection
   * (e.g. proxy tools registered by late-arriving providers).
   */
  async refreshAllTools(): Promise<void> {
    await Promise.all(
      [...this.servers.keys()].map((name) => this.refreshTools(name)),
    );
  }

  /** Returns discovered tools for a specific server, or an empty array if not connected. */
  getServerTools(serverName: string): Tool[] {
    return this.servers.get(serverName)?.tools ?? [];
  }

  /** Returns all discovered tools across all connected servers. */
  getAllTools(): { serverName: string; tool: Tool }[] {
    const result: { serverName: string; tool: Tool }[] = [];
    for (const [serverName, server] of this.servers) {
      for (const tool of server.tools) {
        result.push({ serverName, tool });
      }
    }
    return result;
  }

  /**
   * Lists resources and resource templates from a specific server.
   * Returns empty arrays if the server is not connected or template listing fails.
   *
   * @param serverName - The name of the server
   * @returns Resources and templates from the server
   */
  async listResources(
    serverName: string,
  ): Promise<{ resources: Resource[]; templates: ResourceTemplate[] }> {
    const server = this.servers.get(serverName);
    if (!server) {
      return { resources: [], templates: [] };
    }
    const [resourceResult, templateResult] = await Promise.all([
      server.client.listResources(),
      server.client.listResourceTemplates().catch(() => ({
        resourceTemplates: [] as ResourceTemplate[],
      })),
    ]);
    return {
      resources: resourceResult.resources,
      templates: templateResult.resourceTemplates,
    };
  }

  /**
   * Reads a resource by URI from the specified server.
   *
   * @param serverName - The name of the server
   * @param uri - The URI of the resource to read
   * @returns Concatenated text content from the resource
   * @throws Error if the server is not connected
   */
  async readResource(
    serverName: string,
    uri: string,
  ): Promise<string> {
    const server = this.getRequiredServer(serverName);
    const result = await server.client.readResource({ uri });
    return result.contents
      .map((c) => ("text" in c ? c.text : `[blob: ${c.uri}]`))
      .join("\n");
  }

  /**
   * Lists prompts available on the specified server. Returns empty if not connected.
   *
   * @param serverName - The name of the server
   * @returns Array of prompts from the server
   */
  async listPrompts(
    serverName: string,
  ): Promise<Prompt[]> {
    const server = this.servers.get(serverName);
    if (!server) {
      return [];
    }
    const result = await server.client.listPrompts();
    return result.prompts;
  }

  /**
   * Retrieves a specific prompt by name from the specified server.
   *
   * @param serverName - The name of the server
   * @param name - The name of the prompt
   * @param args - Optional arguments for the prompt
   * @returns Prompt description and messages
   * @throws Error if the server is not connected
   */
  async getPrompt(
    serverName: string,
    name: string,
    args?: Record<string, string>,
  ): Promise<{ description?: string; messages: { role: string; content: unknown }[] }> {
    const server = this.getRequiredServer(serverName);
    const result = await server.client.getPrompt({ name, arguments: args });
    return {
      description: result.description,
      messages: result.messages,
    };
  }

  /** Lists all prompts across all connected servers. Silently skips servers that error. */
  async listAllPrompts(): Promise<{ serverName: string; prompt: Prompt }[]> {
    return this.listAcrossServers(async (serverName, server) => {
      const { prompts } = await server.client.listPrompts();
      return prompts.map((prompt) => ({ serverName, prompt }));
    });
  }

  /** Lists all resources across all connected servers. Silently skips servers that error. */
  async listAllResources(): Promise<{ serverName: string; resource: Resource }[]> {
    return this.listAcrossServers(async (serverName, server) => {
      const { resources } = await server.client.listResources();
      return resources.map((resource) => ({ serverName, resource }));
    });
  }

  /**
   * Executes a listing operation across all connected servers.
   * Individual server failures are ignored so healthy servers still return data.
   *
   * @param operation - Async operation that maps one server to a list of items
   * @returns Flattened items from all successful server operations
   */
  private async listAcrossServers<T>(
    operation: (
      serverName: string,
      server: ManagedServer,
    ) => Promise<T[]>,
  ): Promise<T[]> {
    const entries = [...this.servers.entries()];
    const results = await Promise.allSettled(
      entries.map(([serverName, server]) => operation(serverName, server)),
    );
    return results
      .filter(
        (r): r is PromiseFulfilledResult<T[]> =>
          r.status === "fulfilled",
      )
      .flatMap((r) => r.value);
  }

  /** Creates the appropriate transport (stdio or HTTP) for the given config. */
  private createTransport(config: McpServerConfig) {
    if (config.transport === "stdio") {
      return new StdioClientTransport({
        command: config.command,
        args: config.args,
        env: config.env,
        cwd: config.cwd,
      });
    }

    // For HTTP transports, wrap `fetch` to inject dynamic auth headers on each request.
    // This allows Keycloak tokens to be refreshed transparently without reconnecting.
    const authFetch = this.getAuthHeaders
      ? async (
          url: string | URL | Request,
          init?: RequestInit,
        ): Promise<Response> => {
          const authHeaders = await this.getAuthHeaders!();
          const merged: Record<string, string> = { ...authHeaders };
          if (init?.headers) {
            const incoming = new Headers(init.headers);
            incoming.forEach((v, k) => { merged[k] = v; });
          }
          return fetch(url as string, { ...init, headers: merged });
        }
      : undefined;

    return new StreamableHTTPClientTransport(
      new URL(config.url),
      authFetch ? { fetch: authFetch } : undefined,
    );
  }

  /** Registers MCP request/notification handlers that delegate to host callbacks. */
  private registerHandlers(client: Client, serverName: string): void {
    client.setRequestHandler(
      CreateMessageRequestSchema,
      async (request) => this.callbacks.onSampling(request.params),
    );

    client.setRequestHandler(ElicitRequestSchema, async (request) =>
      this.callbacks.onElicitation(request.params),
    );

    client.setRequestHandler(ListRootsRequestSchema, async () => ({
      roots: this.callbacks.getRoots(),
    }));

    client.setNotificationHandler(
      LoggingMessageNotificationSchema,
      async (notification) => {
        this.callbacks.onLog(
          serverName,
          notification.params.level,
          notification.params.data,
        );
      },
    );

    client.setNotificationHandler(
      ToolListChangedNotificationSchema,
      async () => {
        await this.refreshTools(serverName);
      },
    );

    if (this.actionRegistry) {
      for (const method of this.actionRegistry.methods()) {
        client.setNotificationHandler(
          toolActionSchema(method),
          async (notification) => {
            this.callbacks.onToolAction(
              method,
              (notification.params as Record<string, unknown>) ?? {},
            );
          },
        );
      }
    }
  }

  /** Re-fetches the tool list from a server and notifies the host. */
  private async refreshTools(serverName: string): Promise<void> {
    const server = this.servers.get(serverName);
    if (!server) {
      return;
    }
    const { tools } = await server.client.listTools();
    server.tools = tools;
    this.callbacks.onToolsChanged();
  }
}
