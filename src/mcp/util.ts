/**
 * Utility functions for MCP integration.
 *
 * @module mcp/util
 */

import type Anthropic from "@anthropic-ai/sdk";

/**
 * Formats the namespaced tool name for MCP tools.
 * Used by the tool bridge and chat provider to ensure consistent naming.
 *
 * @param serverName - MCP server name
 * @param toolName - Tool name within the server
 * @returns Namespaced tool name (e.g. `mcp__myServer__myTool`)
 */
export function formatMcpToolName(serverName: string, toolName: string): string {
  return `mcp__${serverName}__${toolName}`;
}

/**
 * Converts MCP message format to Anthropic API format.
 *
 * Extracts text content from MCP message arrays; non-text blocks (images, audio,
 * etc.) are replaced with placeholder strings like `[image]` or `[audio]`.
 * Unknown roles default to `"user"`.
 *
 * @param messages - Raw MCP messages with role and content
 * @returns MessageParam array suitable for Anthropic SDK
 */
export function mapMcpMessagesToAnthropic(
  messages: { role: string; content: unknown }[],
): Anthropic.MessageParam[] {
  const isTextBlock = (value: unknown): value is { type: "text"; text: string } =>
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    (value as { type?: unknown }).type === "text" &&
    typeof (value as { text?: unknown }).text === "string";

  return messages.map((msg): Anthropic.MessageParam => {
    const role: "assistant" | "user" =
      msg.role === "assistant" ? "assistant" : "user";
    const content = msg.content;

    if (Array.isArray(content)) {
      const textParts = content
        .filter(isTextBlock)
        .map((block) => ({ type: "text" as const, text: block.text }));
      return { role, content: textParts };
    }

    if (typeof content === "object" && content !== null && "type" in content) {
      const c = content as { type: string; text?: string };
      if (c.type === "text") {
        return { role, content: c.text ?? "" };
      }
      return { role, content: `[${c.type}]` };
    }

    return { role, content: String(content) };
  });
}
