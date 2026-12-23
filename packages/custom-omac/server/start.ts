import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.ts";
import { createBridgeServer } from "./http.ts";

const workspaceDir = fileURLToPath(new URL("../../../", import.meta.url));
const config = loadConfig({ ...process.env, OMAC_WORKSPACE_DIR: process.env.OMAC_WORKSPACE_DIR ?? workspaceDir });
const bridge = createBridgeServer(config);
try {
  const url = await bridge.listen();
  console.log(`OMAC bridge listening at ${url}`);
  console.log(`Workspace: ${config.workspaceDir}`);
  console.log(`WebSocket state: ${url.replace(/^http/, "ws")}/ws`);
} catch (error) {
  await bridge.close();
  console.error(error);
  process.exitCode = 1;
}

async function shutdown(): Promise<void> {
  await bridge.close();
  process.exit(0);
}
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
