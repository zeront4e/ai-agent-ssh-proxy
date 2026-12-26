import { homedir } from "node:os";
import { join } from "node:path";

export const API_HOST = "127.0.0.1";

/** Parse a positive-integer environment variable, falling back when unset/invalid. */
function envPositiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export const API_PORT = (() => {
  const port = envPositiveInt("AI_AGENT_SSH_PROXY_PORT", 8787);
  return port <= 65535 ? port : 8787;
})();

export const REQUEST_LIMIT = 16 * 1024;
export const OUTPUT_LIMIT = 1024 * 1024;
export const COMMAND_TIMEOUT = 60_000;

// File transfer (streaming, /files-stream and /files-stream-sudo)
export const MAX_UPLOAD_TOTAL = 512 * 1024 * 1024;

export const TRANSFER_TIMEOUT_BASE = 60_000;
export const TRANSFER_TIMEOUT_PER_MB = 30_000;
export const TRANSFER_TIMEOUT_MAX_EXTRA = 600_000;
export const APPROVAL_TIMEOUT = 60_000;
export const TOKEN_REQUEST_TIMEOUT = envPositiveInt(
  "AI_AGENT_SSH_PROXY_TOKEN_TIMEOUT_MS",
  120_000,
);

// Issued (active) tokens expire when the agent has not used them for
// this long. 0 disables idle expiry. Configured in whole minutes.
const tokenIdleMinutes = Number(
  process.env.AI_AGENT_SSH_PROXY_TOKEN_IDLE_MINUTES,
);
export const TOKEN_IDLE_TIMEOUT_MS =
  Number.isFinite(tokenIdleMinutes) && tokenIdleMinutes >= 0
    ? tokenIdleMinutes * 60_000
    : 30 * 60_000;

export const DEFAULT_KNOWN_HOSTS = join(homedir(), ".ssh", "known_hosts");

export const CONFIG_PATH =
  process.env.AI_AGENT_SSH_PROXY_CONFIG ??
  join(homedir(), ".config", "ai-agent-ssh-proxy", "devices.json");

export const SETTINGS_PATH =
  process.env.AI_AGENT_SSH_PROXY_SETTINGS ??
  join(homedir(), ".config", "ai-agent-ssh-proxy", "settings.json");

export const MAX_SUMMARY_LENGTH = 160;
export const MAX_INTENT_LENGTH = 400;

// Rate limiting for the public /token/request route.
export const TOKEN_REQUEST_WINDOW_MS = 60_000;
export const TOKEN_REQUEST_MAX_PER_DEVICE = 10;
export const TOKEN_REQUEST_MAX_GLOBAL = 30;
export const MAX_PENDING_APPROVALS = 20;
