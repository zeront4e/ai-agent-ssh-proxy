import { createElement } from "react";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawnSync } from "node:child_process";
import { render } from "ink";
import {
  API_HOST,
  API_PORT,
  MAX_INTENT_LENGTH,
  MAX_PENDING_APPROVALS,
  MAX_SUMMARY_LENGTH,
  REQUEST_LIMIT,
  TOKEN_REQUEST_MAX_GLOBAL,
  TOKEN_REQUEST_MAX_PER_DEVICE,
  TOKEN_REQUEST_WINDOW_MS,
} from "./src/config.ts";
import {
  checkIdentityFiles,
  checkKnownHosts,
  loadDevices,
  publicDevice
} from "./src/devices.ts";
import { loadSettings } from "./src/settings.ts";
import { ProxyStore, type Grant } from "./src/store.ts";
import {
  TransferError,
  validateRemotePath
} from "./src/transfer.ts";
import { App } from "./src/tui/App.tsx";

// ============================================================
// CONTROL SURFACE REQUIREMENT
// ============================================================

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error("Please start ai-agent-ssh-proxy from an interactive terminal.");
  process.exit(1);
}

// ============================================================
// STARTUP
// ============================================================

const devices = await loadDevices();
const settings = loadSettings();

// sshpass is only needed by password-auth devices. Key-auth devices
// spawn ssh/scp directly.
if (devices.some(device => device.auth === "password")) {
  const sshpassCheck = spawnSync("sshpass", ["-V"], { stdio: "ignore" });

  if (sshpassCheck.error || sshpassCheck.status !== 0) {
    console.error(
      "sshpass is required for password-auth devices. Install it with: sudo apt install sshpass"
    );
    process.exit(1);
  }
}

// scp is optional: streaming uploads fall back to a binary ssh stream
// when it is missing or fails. (`scp` has no -V flag, so existence is
// checked via spawn error only.)
const scpCheck = spawnSync("scp", ["-h"], { stdio: "ignore" });
const scpAvailable = !scpCheck.error;

await checkKnownHosts(devices);
await checkIdentityFiles(devices);

const store = new ProxyStore(devices, settings, { scpAvailable });

// ============================================================
// HTTP HELPERS
// ============================================================

/**
 * SECURE filter choke point: every HTTP response passes through the
 * store's secret registry, so in-memory passwords / key passphrases can
 * never be echoed back - even if a remote command prints them.
 */
function respond(
  res: ServerResponse,
  status: number,
  data: unknown
): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });

  res.end(JSON.stringify(store.scrubValue(data)));
}

async function readBody(
  req: IncomingMessage,
  limit = REQUEST_LIMIT
): Promise<any> {
  let body = "";
  let bytes = 0;

  for await (const chunk of req) {
    bytes += Buffer.byteLength(chunk as Buffer);

    if (bytes > limit) {
      throw new Error("Request too large.");
    }

    body += chunk.toString();
  }

  return JSON.parse(body);
}

// ============================================================
// APPROVAL CONTEXT VALIDATION
// ============================================================

type PromptField =
  | { ok: true; value: string }
  | { ok: false; error: string };

function parsePromptField(
  raw: unknown,
  field: "summary" | "intent",
  required: boolean
): PromptField {
  const max = field === "summary" ? MAX_SUMMARY_LENGTH : MAX_INTENT_LENGTH;

  if (raw === undefined || raw === null) {
    if (required) {
      return {
        ok: false,
        error:
          `Missing "${field}". Provide a concise "${field}" for the human ` +
          "approval prompt in the ai-agent-ssh-proxy TUI."
      };
    }
    return { ok: true, value: "" };
  }

  if (typeof raw !== "string") {
    return { ok: false, error: `"${field}" must be a string.` };
  }

  if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/.test(raw)) {
    return { ok: false, error: `"${field}" contains control characters.` };
  }

  const value = raw.replace(/\s+/g, " ").trim();

  if (!value) {
    if (required) {
      return {
        ok: false,
        error:
          `Missing "${field}". Provide a concise "${field}" for the human ` +
          "approval prompt in the ai-agent-ssh-proxy TUI."
      };
    }
    return { ok: true, value: "" };
  }

  const length = Array.from(value).length;

  if (length > max) {
    return {
      ok: false,
      error: `"${field}" is too long (${length}/${max} characters). Keep it concise.`
    };
  }

  return { ok: true, value };
}

function parseApprovalContext(
  body: any,
  required: boolean
):
  | { ok: true; summary: string; intent: string }
  | { ok: false; error: string } {
  const summary = parsePromptField(body?.summary, "summary", required);
  if (!summary.ok) return summary;

  const intent = parsePromptField(body?.intent, "intent", required);
  if (!intent.ok) return intent;

  return { ok: true, summary: summary.value, intent: intent.value };
}

// ============================================================
// STREAMING FILE TRANSFER ROUTES
// ============================================================

/** Approval context for streaming routes comes from headers, since the
 *  upload body is raw bytes, not JSON. */
function parseHeaderApproval(
  req: IncomingMessage
):
  | { ok: true; summary: string; intent: string }
  | { ok: false; error: string } {
  const summary = parsePromptField(req.headers["x-summary"], "summary", true);
  if (!summary.ok) return summary;
  const intent = parsePromptField(req.headers["x-intent"], "intent", true);
  if (!intent.ok) return intent;
  return { ok: true, summary: summary.value, intent: intent.value };
}

async function handleStreamUploadRoute(
  res: ServerResponse,
  grant: Grant,
  req: IncomingMessage,
  privileged: boolean,
  summary: string,
  intent: string
): Promise<void> {
  const parsedPath = validateRemotePath(req.headers["x-remote-path"]);
  if (!parsedPath.ok) {
    respond(res, 400, { error: parsedPath.error });
    return;
  }
  const remotePath = parsedPath.path;

  let sha256: string | undefined;
  if (req.headers["x-sha256"] !== undefined) {
    if (
      typeof req.headers["x-sha256"] !== "string" ||
      !/^[0-9a-fA-F]{64}$/.test(req.headers["x-sha256"])
    ) {
      respond(res, 400, { error: '"x-sha256" must be a 64-character hex string.' });
      return;
    }
    sha256 = req.headers["x-sha256"].toLowerCase();
  }

  if (!store.isConnected(grant.device.key)) {
    respond(res, 403, { error: "Device is not connected." });
    return;
  }

  if (privileged) {
    const decision = await store.requestSudoApproval(
      grant.device.key,
      `files-stream upload ${remotePath}`,
      summary,
      intent
    );
    if (decision === "deny") {
      respond(res, 403, { error: "Command denied or approval timed out." });
      req.destroy();
      return;
    }
  }

  try {
    const staged = await store.stageStream(req);
    const outcome = await store.handleStreamUpload({
      key: grant.device.key,
      path: remotePath,
      stagingFile: staged.file,
      bytes: staged.bytes,
      sha256,
      privileged
    });
    respond(res, 200, outcome);
  } catch (error) {
    if (error instanceof TransferError) {
      respond(res, error.status, { error: error.message });
      return;
    }
    respond(res, 500, {
      error: error instanceof Error ? error.message : "Stream upload failed."
    });
  }
}

async function handleStreamDownloadRoute(
  res: ServerResponse,
  grant: Grant,
  req: IncomingMessage,
  privileged: boolean,
  summary: string,
  intent: string
): Promise<void> {
  if (!isJsonRequest(req)) {
    respond(res, 415, { error: "Content-Type must be application/json." });
    return;
  }

  let body: any;
  try {
    body = await readBody(req);
  } catch {
    respond(res, 400, { error: "Invalid request body." });
    return;
  }

  const parsedPath = validateRemotePath(body?.path);
  if (!parsedPath.ok) {
    respond(res, 400, { error: parsedPath.error });
    return;
  }

  let offset = 0;
  if (body?.offset !== undefined) {
    if (
      typeof body.offset !== "number" ||
      !Number.isSafeInteger(body.offset) ||
      body.offset < 0
    ) {
      respond(res, 400, { error: '"offset" must be a non-negative integer.' });
      return;
    }
    offset = body.offset;
  }

  if (!store.isConnected(grant.device.key)) {
    respond(res, 403, { error: "Device is not connected." });
    return;
  }

  if (privileged) {
    const decision = await store.requestSudoApproval(
      grant.device.key,
      `files-stream download ${parsedPath.path}`,
      summary,
      intent
    );
    if (decision === "deny") {
      respond(res, 403, { error: "Command denied or approval timed out." });
      return;
    }
  }

  try {
    await store.handleStreamDownload(
      {
        key: grant.device.key,
        path: parsedPath.path,
        offset,
        privileged
      },
      res
    );
  } catch (error) {
    if (!res.headersSent) {
      if (error instanceof TransferError) {
        respond(res, error.status, { error: error.message });
        return;
      }
      respond(res, 500, {
        error: error instanceof Error ? error.message : "Stream download failed."
      });
    }
  }
}

// ============================================================
// HTTP API
// ============================================================

// Sliding-window rate limiting for the public /token/request route.
const tokenRequestLog = new Map<string, number[]>();

function tokenRequestAllowed(deviceQuery: string): boolean {
  const now = Date.now();
  const cutoff = now - TOKEN_REQUEST_WINDOW_MS;
  // Prune fully-expired keys so arbitrary device strings from callers
  // cannot grow this map without bound.
  for (const [key, hits] of tokenRequestLog) {
    if (!hits.some((time) => time > cutoff)) tokenRequestLog.delete(key);
  }
  const keys = [deviceQuery, "__global__"];
  for (const key of keys) {
    const hits = (tokenRequestLog.get(key) ?? []).filter(time => time > cutoff);
    const limit = key === "__global__" ? TOKEN_REQUEST_MAX_GLOBAL : TOKEN_REQUEST_MAX_PER_DEVICE;
    if (hits.length >= limit) return false;
    tokenRequestLog.set(key, hits);
  }
  for (const key of keys) tokenRequestLog.get(key)?.push(now);
  return true;
}

/**
 * Reject browser cross-origin callers. The API is a loopback tool for
 * local processes (curl / the skill helper), which send no Origin or
 * Referer. A web page in another origin must not be able to drive the
 * public routes via a simple cross-origin request or DNS rebinding.
 */
function isLoopbackOrigin(value: string | string[] | undefined): boolean {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return true;
  try {
    const url = new URL(raw);
    return (
      url.protocol === "http:" &&
      /^(127\.0\.0\.1|localhost)(?::(\d+))?$/.test(url.hostname + (url.port ? `:${url.port}` : "")) &&
      (!url.port || Number(url.port) === API_PORT)
    );
  } catch {
    return false;
  }
}

/** JSON-body routes must declare JSON, so a simple cross-origin form
 *  POST (text/plain) cannot smuggle a JSON payload past the browser. */
function isJsonRequest(req: IncomingMessage): boolean {
  const contentType = req.headers["content-type"];
  if (typeof contentType !== "string") return false;
  return contentType.split(";")[0].trim().toLowerCase() === "application/json";
}

// Bound slowloris-style header stalls. requestTimeout stays disabled:
// legitimate uploads can run for minutes (512 MB, see transferTimeout).
const server = createServer({ headersTimeout: 30_000, requestTimeout: 0 }, async (req, res) => {
  // Loopback-only API: reject anything that does not address this host.
  const hostHeader = req.headers.host ?? "";
  const hostMatch = /^(127\.0\.0\.1|localhost)(?::(\d+))?$/.exec(hostHeader);
  if (!hostMatch || (hostMatch[2] !== undefined && Number(hostMatch[2]) !== API_PORT)) {
    respond(res, 400, { error: "Invalid Host header." });
    return;
  }

  if (!isLoopbackOrigin(req.headers.origin) || !isLoopbackOrigin(req.headers.referer)) {
    respond(res, 403, { error: "Cross-origin requests are not allowed." });
    return;
  }

  const path = (req.url ?? "/").split("?")[0];

  // ---- public routes ----

  if (path === "/devices") {
    if (req.method !== "POST") {
      respond(res, 405, { error: "Method not allowed" });
      return;
    }

    // Only connected devices are exposed to the API.
    respond(res, 200, {
      devices: store.connectedDevices().map(publicDevice)
    });
    return;
  }

  if (path === "/token/request") {
    if (req.method !== "POST") {
      respond(res, 405, { error: "Method not allowed" });
      return;
    }

    if (!isJsonRequest(req)) {
      respond(res, 415, { error: "Content-Type must be application/json." });
      return;
    }

    let body: any;

    try {
      body = await readBody(req);
    } catch {
      respond(res, 400, { error: "Invalid request body." });
      return;
    }

    const query = typeof body?.device === "string" ? body.device.trim() : "";

    if (!query) {
      respond(res, 400, { error: "Missing device." });
      return;
    }

    const context = parseApprovalContext(body, false);
    if (!context.ok) {
      respond(res, 400, { error: context.error });
      return;
    }

    if (!tokenRequestAllowed(query)) {
      respond(res, 429, { error: "Too many token requests. Try again shortly." });
      return;
    }

    if (store.pendingCount("token") >= MAX_PENDING_APPROVALS) {
      respond(res, 429, { error: "Too many pending approvals. Wait for a decision." });
      return;
    }

    const device = store.findDevice(query);

    // Disconnected devices are not exposed to the API.
    if (!device || !store.isConnected(device.key)) {
      respond(res, 404, { error: "Device not found." });
      return;
    }

    const summary = context.summary || `API access to ${device.key}`;
    const intent =
      context.intent ||
      `An agent requested a token for ${device.key} to run remote commands.`;

    const grant = store.requestTokenGrant(device, summary, intent);

    // The human decides in the TUI. This request does not wait.
    respond(res, 202, {
      token: grant.token,
      status: grant.status,
      device: publicDevice(device)
    });
    return;
  }

  // ---- authenticated routes ----

  if (
    path !== "/bash" &&
    path !== "/sudo-bash" &&
    path !== "/ping" &&
    path !== "/files-stream" &&
    path !== "/files-stream-sudo"
  ) {
    respond(res, 404, { error: "Endpoint not found" });
    return;
  }

  const grant = store.findGrant(req.headers.authorization ?? "");

  if (!grant) {
    respond(res, 401, { error: "Unauthorized" });
    return;
  }

  if (grant.status === "pending") {
    respond(res, 403, {
      error: "Token not approved yet.",
      status: grant.status
    });
    return;
  }

  if (grant.status !== "active") {
    respond(res, 403, {
      error: "Token was denied or expired.",
      status: grant.status
    });
    return;
  }

  if (path === "/ping") {
    respond(res, 200, {
      status: grant.status,
      device: publicDevice(grant.device)
    });
    return;
  }

  // ---- streaming file transfer (raw bytes, no base64/chunking) ----

  if (path === "/files-stream" || path === "/files-stream-sudo") {
    if (req.method !== "POST") {
      respond(res, 405, { error: "Method not allowed" });
      return;
    }
    const privileged = path === "/files-stream-sudo";
    let summary = "";
    let intent = "";
    if (privileged) {
      const context = parseHeaderApproval(req);
      if (!context.ok) {
        respond(res, 400, { error: context.error });
        return;
      }
      summary = context.summary;
      intent = context.intent;
    }
    // Uploads stream the request body and carry X-Remote-Path;
    // downloads take a small JSON body instead.
    if (req.headers["x-remote-path"] !== undefined) {
      await handleStreamUploadRoute(res, grant, req, privileged, summary, intent);
    } else {
      await handleStreamDownloadRoute(res, grant, req, privileged, summary, intent);
    }
    return;
  }

  if (req.method !== "POST") {
    respond(res, 405, { error: "Method not allowed" });
    return;
  }

  if (!isJsonRequest(req)) {
    respond(res, 415, { error: "Content-Type must be application/json." });
    return;
  }

  let body: any;

  try {
    body = await readBody(req);
  } catch {
    respond(res, 400, { error: "Invalid request body." });
    return;
  }

  const command = body?.command;

  if (
    typeof command !== "string" ||
    command.length === 0 ||
    command.length > REQUEST_LIMIT ||
    command.includes("\0")
  ) {
    respond(res, 400, { error: "Invalid command." });
    return;
  }

  const privileged = path === "/sudo-bash";
  const device = grant.device;

  let summary = "";
  let intent = "";

  if (privileged) {
    const context = parseApprovalContext(body, true);

    if (!context.ok) {
      respond(res, 400, { error: context.error });
      return;
    }

    summary = context.summary;
    intent = context.intent;
  }

  if (!store.isConnected(device.key)) {
    respond(res, 403, { error: "Device is not connected." });
    return;
  }

  try {
    if (privileged) {
      const decision = await store.requestSudoApproval(
        device.key,
        command,
        summary,
        intent
      );

      if (decision === "deny") {
        respond(res, 403, {
          error: "Command denied or approval timed out."
        });
        return;
      }
    }

    const result = await store.executeOnDevice(device.key, command, privileged);

    respond(res, 200, {
      device: device.key,
      code: result.code,
      stdout: result.stdout,
      stderr: result.stderr
    });
  } catch (error) {
    respond(res, 500, {
      error: error instanceof Error ? error.message : "Execution failed."
    });
  }
});

// ============================================================
// START SERVER + TUI
// ============================================================

server.maxConnections = 64;

server.on("error", (error: Error) => {
  console.error(`Failed to start API server: ${store.scrubText(error.message)}`);
  process.exit(1);
});

await new Promise<void>((resolve, reject) => {
  server.once("error", reject);
  server.listen(API_PORT, API_HOST, () => {
    server.off("error", reject);
    resolve();
  });
});

let shuttingDown = false;
let ink: ReturnType<typeof render> | null = null;

async function shutdown(code = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;

  store.shutdown();

  try {
    server.closeAllConnections?.();
  } catch {
    // Best effort.
  }

  server.close();

  try {
    ink?.unmount();
    await ink?.waitUntilExit();
  } catch {
    // Ignore teardown errors.
  }

  process.exit(code);
}

process.on("SIGINT", () => {
  void shutdown(0);
});

process.on("SIGTERM", () => {
  void shutdown(0);
});

ink = render(
  createElement(App, {
    store,
    apiHost: API_HOST,
    apiPort: API_PORT,
    onQuit: () => {
      void shutdown(0);
    }
  }),
  {
    exitOnCtrlC: false,
    alternateScreen: true
  }
);

ink.waitUntilExit().then(
  () => {
    if (!shuttingDown) void shutdown(0);
  },
  () => {
    if (!shuttingDown) void shutdown(1);
  }
);
