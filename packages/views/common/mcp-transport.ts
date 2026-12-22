import type { RelayAdapter } from "@multica/core/types/workspace";

export const adapterLabels: Record<RelayAdapter, string> = {
  ones: "ONES",
  "ones-wiki": "ONES Wiki",
  confluence: "Confluence",
  sonarqube: "SonarQube",
  devops: "DevOps",
  rbt: "RBT",
  nexus: "Nexus",
};

/** User-facing protocol names shared by every MCP inventory and editor. */
export function mcpTransportLabel(transport: string): string {
  const normalized = transport.trim().toLowerCase();
  switch (normalized) {
    case "local":
    case "stdio":
      return "STDIO";
    case "remote":
    case "http":
    case "streamable-http":
      return "Streamable HTTP";
    case "relay-adapter":
      return "Relay adapter";
    case "sse":
      return "SSE";
    default:
      return transport.trim() || "Unknown";
  }
}
