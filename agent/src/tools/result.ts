// MCP tool results, typed through the Agent SDK so the agent package needs no direct MCP SDK dependency.
import type { SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import type { Frame } from "@phonepilot/contracts";

export type CallToolResult = Awaited<ReturnType<SdkMcpToolDefinition["handler"]>>;
export type Content = CallToolResult["content"][number];

export const textBlock = (text: string): Content => ({ type: "text", text });

export function imageBlock(frame: Frame): Content {
  return { type: "image", data: Buffer.from(frame.jpeg).toString("base64"), mimeType: "image/jpeg" };
}

export const ok = (...content: Content[]): CallToolResult => ({ content });
export const fail = (message: string, ...more: Content[]): CallToolResult => ({ isError: true, content: [textBlock(message), ...more] });
