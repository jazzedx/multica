import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { z, ZodError } from "zod";
import { WebSocketServer, WebSocket } from "ws";
import {
  contractChangeAckRequestSchema,
  dispatchBlockers,
  finalizeWishPlan,
  parseBlueprint,
  repoProbeRequestSchema,
  wishPlanRequestSchema,
  type ContractRecord,
  type WishBlueprint,
} from "../model.ts";
import { isMulticaConfigured, isMulticaDispatchConfigured, loadConfig, type BridgeConfig } from "./config.ts";
import { EventTail } from "./event-tail.ts";
import { ContractExecutor } from "./executor.ts";
import { MulticaApiError, MulticaClient } from "./multica.ts";
import {
  createPlanner,
  LocalWishPlanner,
  PlannerError,
  type WishPlanner,
} from "./planner.ts";
import { listRepoFiles } from "./repo-files.ts";
import { probeRepo } from "./repo-probe.ts";
import { BridgeStore } from "./store.ts";

const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const WS_HEARTBEAT_INTERVAL_MS = 25_000;
const BRIDGE_TOKEN_HEADER = "x-omac-bridge-token";
const ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
  "text/plain",
  "text/markdown",
]);

const hitlSchema = z.object({
  contractId: z.string().min(1),
  taskId: z.string().min(1),
  message: z.string().trim().min(1).max(20_000),
});
const refreshSchema = z.object({ contractId: z.string().min(1).optional() });
const dispatchSchema = z.object({
  blueprint: z.unknown(),
  parentIssueId: z.string().trim().max(200).optional(),
  projectId: z.string().trim().max(200).optional(),
});
const attachmentSchema = z.object({
  name: z.string().min(1).max(200),
  mimeType: z.string(),
  data: z.string(),
});

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

export function isOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) return true;
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:") && isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

// WebSocket handshakes cannot set headers from the browser, so the same token
// is also accepted as a query parameter on the upgrade request.
function isTokenValid(req: http.IncomingMessage, url: URL, expected: string | undefined): boolean {
  if (!expected) return true;
  const header = req.headers[BRIDGE_TOKEN_HEADER];
  const fromHeader = typeof header === "string" ? header : undefined;
  return (fromHeader ?? url.searchParams.get("token") ?? "") === expected;
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const contentType = req.headers["content-type"];
  if (contentType && !contentType.toLowerCase().startsWith("application/json")) {
    req.resume();
    throw new HttpError(415, "Expected application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let failure: HttpError | undefined;
  for await (const chunk of req) {
    if (failure) continue;
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_JSON_BYTES) {
      failure = new HttpError(413, "JSON body exceeds 2MB");
      chunks.length = 0;
    } else {
      chunks.push(buffer);
    }
  }
  if (failure) throw failure;
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  value: unknown,
  origin?: string,
): void {
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

function errorStatus(error: unknown): number {
  if (error instanceof HttpError) return error.status;
  if (error instanceof ZodError) return 400;
  if (error instanceof PlannerError) return error.code === "timeout" ? 504 : 502;
  if (error instanceof MulticaApiError) return 502;
  return 500;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function contractFromBlueprint(
  blueprint: WishBlueprint,
  store: BridgeStore,
  multica: boolean,
  parentIssueId?: string,
  projectId?: string,
): ContractRecord {
  const id = randomUUID();
  return {
    id,
    version: blueprint.version,
    wish: blueprint.wish,
    ...(parentIssueId ? { parentIssueId } : {}),
    ...(projectId ? { projectId } : {}),
    attachments: blueprint.attachments,
    openQuestions: blueprint.openQuestions,
    conflicts: blueprint.conflicts,
    ...(blueprint.sourceRequirement ? { sourceRequirement: blueprint.sourceRequirement } : {}),
    createdAt: Date.now(),
    contractPath: store.contractPath(id),
    execution: "not_configured",
    sync: multica ? "pending" : "disabled",
    tasks: blueprint.tasks.map((task) => ({
      ...task,
      stage: "ready",
      acceptance: task.acceptance.map((text) => ({ text, status: "pending" })),
      logs: [],
    })),
  };
}

function safeFilename(name: string): string {
  const basename = path.basename(name).replace(/[^A-Za-z0-9._-]/g, "_");
  const withoutDots = basename.replace(/^\.+/, "").slice(0, 120);
  return withoutDots || "attachment";
}

function decodeBase64(data: string): Buffer {
  if (
    data.length === 0 ||
    data.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
  ) {
    throw new HttpError(400, "Attachment data must be valid base64");
  }
  const decoded = Buffer.from(data, "base64");
  if (decoded.length > MAX_ATTACHMENT_BYTES) throw new HttpError(413, "Attachment exceeds 2MB");
  return decoded;
}

export interface BridgeServerOptions {
  store?: BridgeStore;
  multica?: MulticaClient | null;
  executor?: ContractExecutor | null;
  planner?: WishPlanner | null;
  watchEvents?: boolean;
}

export interface RunningBridge {
  server: http.Server;
  store: BridgeStore;
  baseUrl?: string;
  listen: (port?: number, host?: string) => Promise<string>;
  close: () => Promise<void>;
}

export function createBridgeServer(
  config: BridgeConfig = loadConfig(),
  options: BridgeServerOptions = {},
): RunningBridge {
  if (!isLoopbackHostname(config.host)) throw new Error("OMAC bridge must bind to a loopback host");
  const store = options.store ?? new BridgeStore(config.omacDir);
  const planner = options.planner === undefined
    ? createPlanner(config)
    : (options.planner ?? undefined);
  const localPlanner = new LocalWishPlanner(config);
  const multica = options.multica === undefined
    ? isMulticaConfigured(config)
      ? new MulticaClient(config)
      : undefined
    : (options.multica ?? undefined);
  const builtinDispatch = isMulticaDispatchConfigured(config);
  let notifications: Promise<void> = Promise.resolve();
  let synchronizations: Promise<void> = Promise.resolve();
  const startedAt = Date.now();
  const wss = new WebSocketServer({ noServer: true });
  const wsHeartbeats = new Set<ReturnType<typeof setInterval>>();

  const broadcast = (): void => {
    notifications = notifications.then(async () => {
      const state = await store.getState();
      const message = JSON.stringify({ type: "state", state });
      for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN) client.send(message);
      }
    }).catch(() => undefined);
  };

  const executor = options.executor === undefined
    ? new ContractExecutor(config, {
        onLog: async (contractId, level, line) => {
          await store.updateContract(contractId, (contract) => {
            const task = contract.tasks.find((item) => item.role === "Orchestrator") ?? contract.tasks[0];
            if (task) task.logs = [...task.logs, { ts: Date.now(), level, line }].slice(-1_000);
            return contract;
          });
          broadcast();
        },
        onStatus: async (contractId, execution) => {
          await store.updateContract(contractId, (contract) => ({ ...contract, execution }));
          broadcast();
        },
      })
    : (options.executor ?? undefined);

  const saveSyncProgress = async (progress: ContractRecord): Promise<void> => {
    await store.updateContract(progress.id, (current) => ({
      ...current,
      sync: progress.sync,
      syncError: progress.syncError,
      tasks: current.tasks.map((task) => {
        const synced = progress.tasks.find((candidate) => candidate.id === task.id);
        return synced
          ? { ...task, issueId: synced.issueId, issueIdentifier: synced.issueIdentifier }
          : task;
      }),
    }));
    broadcast();
  };

  const queueSynchronization = (input: ContractRecord): void => {
    if (!multica) return;
    synchronizations = synchronizations.then(async () => {
      try {
        const synced = await multica.syncContract(input, saveSyncProgress);
        await saveSyncProgress(synced);
      } catch (error) {
        await store.updateContract(input.id, (current) => ({
          ...current,
          sync: "failed",
          syncError: errorMessage(error),
          ...(builtinDispatch && current.execution === "started"
            ? { execution: "failed" as const }
            : {}),
        }));
        broadcast();
      }
    }).catch(() => undefined);
  };

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const requestUrl = new URL(req.url ?? "/", "http://localhost");
    if (!isOriginAllowed(origin, config.allowedOrigins)) {
      sendJson(res, 403, { error: "Origin is not allowed" });
      return;
    }
    if (!isTokenValid(req, requestUrl, config.bridgeToken)) {
      sendJson(res, 401, { error: "Bridge token is invalid or missing" });
      return;
    }
    if (req.method === "OPTIONS") {
      if (origin) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
      }
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-OMAC-Bridge-Token");
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const url = requestUrl;
      const pathname = url.pathname;
      if (pathname === "/api/health") {
        if (req.method !== "GET") throw new HttpError(405, "Method not allowed");
        sendJson(res, 200, {
          ok: true,
          multica: Boolean(multica),
          executor: Boolean(config.omacBin) || builtinDispatch,
          startedAt,
          uptimeMs: Date.now() - startedAt,
          runtime: process.version,
        }, origin);
        return;
      }
      if (pathname === "/api/state") {
        if (req.method !== "GET") throw new HttpError(405, "Method not allowed");
        sendJson(res, 200, await store.getState(), origin);
        return;
      }
      if (pathname === "/api/repo/files") {
        if (req.method !== "GET") throw new HttpError(405, "Method not allowed");
        sendJson(res, 200, { files: await listRepoFiles(config.workspaceDir) }, origin);
        return;
      }
      if (pathname === "/api/repo/probe") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        const input = repoProbeRequestSchema.parse(await readJson(req));
        sendJson(res, 200, await probeRepo(config.workspaceDir, input.terms), origin);
        return;
      }
      if (pathname === "/api/contracts/requirement/ack") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        const input = contractChangeAckRequestSchema.parse(await readJson(req));
        const state = await store.getState();
        const existing = state.contracts.find((contract) => contract.id === input.contractId);
        if (!existing) throw new HttpError(404, `Contract not found: ${input.contractId}`);
        if (!existing.sourceRequirement) {
          throw new HttpError(400, "Contract has no captured requirement snapshot");
        }
        const contract = await store.updateContract(input.contractId, (current) => ({
          ...current,
          changeAck: { fingerprint: input.fingerprint, acknowledgedAt: Date.now() },
        }));
        broadcast();
        sendJson(res, 200, { contract }, origin);
        return;
      }
      if (pathname === "/api/wish/plan") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        const input = wishPlanRequestSchema.parse(await readJson(req));
        const draft = await (planner ?? localPlanner).plan(input);
        const result = finalizeWishPlan(input, draft, planner ? "model" : "local");
        sendJson(res, 200, result, origin);
        return;
      }
      if (pathname === "/api/wish/dispatch") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        const body = await readJson(req);
        const wrapped = body !== null
          && typeof body === "object"
          && !Array.isArray(body)
          && "blueprint" in body;
        const parsedBody = wrapped ? dispatchSchema.parse(body) : undefined;
        const blueprintInput = parsedBody ? parsedBody.blueprint : body;
        let blueprint: WishBlueprint;
        try {
          blueprint = parseBlueprint(blueprintInput);
        } catch (error) {
          throw new HttpError(400, errorMessage(error));
        }
        const blockers = dispatchBlockers(blueprint);
        if (blockers.length > 0) {
          throw new HttpError(400, `仍有阻塞项，不能派发：${blockers.join("；")}`);
        }
        const parentIssueId = parsedBody?.parentIssueId || config.multicaParentIssueId;
        const projectId = parsedBody?.projectId?.trim() || undefined;
        let contract = contractFromBlueprint(blueprint, store, Boolean(multica), parentIssueId, projectId);
        await store.saveContract(contract);
        const execution = executor?.dispatch(contract) ?? "not_configured";
        contract = await store.updateContract(contract.id, (current) => ({ ...current, execution }));
        queueSynchronization(contract);
        broadcast();
        sendJson(res, 200, { contract }, origin);
        return;
      }
      if (pathname === "/api/runtime/hitl") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        const input = hitlSchema.parse(await readJson(req));
        const state = await store.getState();
        const contract = state.contracts.find((item) => item.id === input.contractId);
        if (!contract) throw new HttpError(404, `Contract not found: ${input.contractId}`);
        if (!contract.tasks.some((task) => task.id === input.taskId)) {
          throw new HttpError(404, `Task not found: ${input.taskId}`);
        }
        await store.appendHitl({ type: "hitl", ts: Date.now(), ...input });
        await store.updateContract(input.contractId, (current) => {
          const task = current.tasks.find((item) => item.id === input.taskId)!;
          task.logs = [
            ...task.logs,
            { ts: Date.now(), level: "human" as const, line: input.message },
          ].slice(-1_000);
          return current;
        });
        broadcast();
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (pathname === "/api/multica/refresh") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        if (!multica) throw new HttpError(503, "Multica is not configured");
        const input = refreshSchema.parse(await readJson(req));
        const state = await store.getState();
        const contracts = input.contractId
          ? state.contracts.filter((contract) => contract.id === input.contractId)
          : state.contracts;
        if (input.contractId && contracts.length === 0) {
          throw new HttpError(404, `Contract not found: ${input.contractId}`);
        }
        for (const current of contracts) {
          try {
            // A contract saved before Multica was configured has no issue links
            // yet; refreshing it must create and link the issues instead of
            // refusing the whole refresh.
            const refreshed = current.tasks.some((task) => !task.issueId)
              ? await multica.syncContract(current, saveSyncProgress)
              : await multica.refreshContract(current);
            await store.updateContract(current.id, (latest) => ({
              ...latest,
              sync: refreshed.sync,
              syncError: refreshed.syncError,
              ...(builtinDispatch && latest.execution === "not_configured"
                ? { execution: "started" as const }
                : {}),
              tasks: latest.tasks.map((task) => {
                const synced = refreshed.tasks.find((candidate) => candidate.id === task.id);
                if (!synced) return task;
                return {
                  ...task,
                  stage: synced.stage,
                  ...(synced.issueId ? { issueId: synced.issueId } : {}),
                  ...(synced.issueIdentifier ? { issueIdentifier: synced.issueIdentifier } : {}),
                };
              }),
            }));
          } catch (error) {
            await store.updateContract(current.id, (value) => ({
              ...value,
              sync: "failed",
              syncError: errorMessage(error),
            }));
            broadcast();
            throw new HttpError(502, errorMessage(error));
          }
        }
        broadcast();
        sendJson(res, 200, await store.getState(), origin);
        return;
      }
      if (pathname === "/api/attachments") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        const input = attachmentSchema.parse(await readJson(req));
        if (!ALLOWED_MIME_TYPES.has(input.mimeType)) {
          throw new HttpError(415, "Attachment MIME type is not allowed");
        }
        const bytes = decodeBase64(input.data);
        const directory = path.join(config.omacDir, "attachments");
        await mkdir(directory, { recursive: true });
        const storedName = `${randomUUID()}-${safeFilename(input.name)}`;
        await writeFile(path.join(directory, storedName), bytes, { flag: "wx" });
        const relative = path.relative(config.workspaceDir, path.join(directory, storedName));
        const attachmentPath = relative.startsWith("..") || path.isAbsolute(relative)
          ? path.join(directory, storedName)
          : relative.split(path.sep).join("/");
        sendJson(res, 200, {
          attachment: {
            kind: "upload",
            name: input.name,
            mimeType: input.mimeType,
            path: attachmentPath,
          },
        }, origin);
        return;
      }
      throw new HttpError(404, "Not found");
    } catch (error) {
      const status = errorStatus(error);
      sendJson(res, status, { error: errorMessage(error) }, origin);
    }
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (
      (url.pathname !== "/ws" && url.pathname !== "/api/ws") ||
      !isOriginAllowed(req.headers.origin, config.allowedOrigins) ||
      !isTokenValid(req, url, config.bridgeToken)
    ) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (client) => wss.emit("connection", client, req));
  });
  wss.on("connection", (client) => {
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) {
        client.terminate();
        return;
      }
      alive = false;
      try {
        client.ping();
      } catch {
        client.terminate();
      }
    }, WS_HEARTBEAT_INTERVAL_MS);
    heartbeat.unref?.();
    wsHeartbeats.add(heartbeat);
    const stopHeartbeat = () => {
      clearInterval(heartbeat);
      wsHeartbeats.delete(heartbeat);
    };
    client.on("pong", () => {
      alive = true;
    });
    client.on("message", (data) => {
      alive = true;
      try {
        const message = JSON.parse(String(data)) as { type?: unknown } | null;
        if (message?.type === "ping" && client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({ type: "pong" }));
        }
      } catch {
        // Ignore malformed client frames; the protocol heartbeat handles dead sockets.
      }
    });
    client.on("close", stopHeartbeat);
    client.on("error", stopHeartbeat);
    void store.getState().then((state) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify({ type: "state", state }));
      }
    }).catch(() => undefined);
  });

  const tail = new EventTail(config.omacDir, store, { multica, onChange: broadcast });
  let started = false;
  return {
    server,
    store,
    baseUrl: undefined,
    async listen(port = config.port, host = config.host) {
      if (!isLoopbackHostname(host)) throw new Error("OMAC bridge must bind to a loopback host");
      if (server.listening) throw new Error("OMAC bridge is already listening");
      if (options.watchEvents !== false && !started) {
        await tail.start();
        started = true;
      }
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, host, () => {
            server.off("error", reject);
            resolve();
          });
        });
      } catch (error) {
        if (started) {
          await tail.close();
          started = false;
        }
        throw error;
      }
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Failed to determine bridge address");
      const urlHost = host.includes(":") ? `[${host}]` : host;
      this.baseUrl = `http://${urlHost}:${address.port}`;
      return this.baseUrl;
    },
    async close() {
      if (started) {
        await tail.close();
        started = false;
      }
      for (const heartbeat of wsHeartbeats) clearInterval(heartbeat);
      wsHeartbeats.clear();
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      if (server.listening) {
        const closed = new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
        server.closeAllConnections();
        await closed;
      }
      await synchronizations;
      await notifications;
    },
  };
}
