import { access, readFile, stat } from "node:fs/promises";
import { CONFIG_PATH, DEFAULT_KNOWN_HOSTS } from "./config.ts";
import type { AuthKind, DeviceIdentity } from "./types.ts";
import { expandHome } from "./util.ts";

export function validateDevice(entry: unknown, index: number): DeviceIdentity {
  const raw = (entry ?? {}) as Record<string, unknown>;

  const label =
    typeof raw.name === "string" && raw.name.length > 0
      ? raw.name
      : `devices[${index}]`;

  const host = raw.host;
  const username = raw.username;
  const port = raw.port;
  const name = raw.name;

  if (
    typeof host !== "string" ||
    host.length === 0 ||
    !/^[a-zA-Z0-9._:-]+$/.test(host)
  ) {
    throw new Error(`Invalid or missing "host" for ${label}.`);
  }

  if (
    typeof username !== "string" ||
    username.length === 0 ||
    !/^[a-zA-Z0-9_.-]+[$]?$/.test(username)
  ) {
    throw new Error(`Invalid or missing "username" for ${label}.`);
  }

  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error(
      `Invalid or missing "port" for ${label} (integer 1-65535).`,
    );
  }

  if (
    raw.sshPassword !== undefined ||
    raw.sudoPassword !== undefined ||
    raw.keyPassphrase !== undefined
  ) {
    console.warn(
      `Ignoring credentials for ${label} in the config file: ` +
        "credentials are entered in the ai-agent-ssh-proxy TUI.",
    );
  }

  let auth: AuthKind = "password";

  if (raw.auth !== undefined) {
    if (raw.auth !== "password" && raw.auth !== "key") {
      throw new Error(
        `Invalid "auth" for ${label} (expected "password" or "key").`,
      );
    }

    auth = raw.auth;
  }

  let identityFile: string | null = null;

  if (raw.identityFile !== undefined) {
    if (typeof raw.identityFile !== "string" || raw.identityFile.length === 0) {
      throw new Error(`Invalid "identityFile" for ${label}.`);
    }

    identityFile = expandHome(raw.identityFile);
  }

  if (auth === "key" && !identityFile) {
    throw new Error(
      `Missing "identityFile" for ${label} (required when "auth" is "key").`,
    );
  }

  let alias: string | null = null;

  if (name !== undefined) {
    if (typeof name !== "string" || !/^[a-zA-Z0-9_-]+$/.test(name)) {
      throw new Error(
        `Invalid "name" for ${label} (letters, digits, - and _ only).`,
      );
    }

    alias = name;
  }

  let knownHosts: string;

  if (raw.knownHosts === undefined) {
    knownHosts = DEFAULT_KNOWN_HOSTS;
  } else {
    if (typeof raw.knownHosts !== "string" || raw.knownHosts.length === 0) {
      throw new Error(`Invalid "knownHosts" for ${label}.`);
    }

    knownHosts = expandHome(raw.knownHosts);
  }

  return {
    key: alias ?? `${username}@${host}:${port}`,
    name: alias,
    host,
    username,
    port,
    knownHosts,
    auth,
    identityFile,
  };
}

export async function loadDevices(
  configPath = CONFIG_PATH,
): Promise<DeviceIdentity[]> {
  let raw: string;

  try {
    raw = await readFile(configPath, "utf8");
  } catch {
    throw new Error(
      `Device config not found: ${configPath}\n` +
        `Copy the example and fill it in:\n` +
        `  cp devices.example.json ${configPath}\n` +
        `  chmod 600 ${configPath}`,
    );
  }

  return parseDevices(raw, configPath);
}

function parseDevices(raw: string, configPath: string): DeviceIdentity[] {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Device config is not valid JSON: ${configPath}`);
  }

  const list = (parsed as { devices?: unknown } | null)?.devices;

  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(
      `Device config must contain a non-empty "devices" array: ${configPath}`,
    );
  }

  const devices = list.map((entry, index) => validateDevice(entry, index));

  const keys = new Set<string>();

  for (const device of devices) {
    if (keys.has(device.key)) {
      throw new Error(`Duplicate device: ${device.key}`);
    }

    keys.add(device.key);
  }

  return devices;
}

export async function checkKnownHosts(
  devices: DeviceIdentity[],
): Promise<void> {
  for (const device of devices) {
    try {
      await access(device.knownHosts);
    } catch {
      throw new Error(
        `SSH known_hosts file not found for ${device.key}: ${device.knownHosts}\n` +
          "Connect manually and verify the host fingerprint first.",
      );
    }
  }
}

/** Key-auth devices: the private key file must exist before startup. */
export async function checkIdentityFiles(
  devices: DeviceIdentity[],
): Promise<void> {
  for (const device of devices) {
    if (device.auth !== "key" || !device.identityFile) continue;

    let info;
    try {
      info = await stat(device.identityFile);
    } catch {
      throw new Error(
        `SSH private key not found for ${device.key}: ${device.identityFile}`,
      );
    }

    if (info.isDirectory()) {
      throw new Error(
        `SSH private key for ${device.key} is a directory: ${device.identityFile}`,
      );
    }

    if ((info.mode & 0o077) !== 0) {
      console.warn(
        `Private key for ${device.key} is readable by group/others ` +
          `(${device.identityFile}); recommend chmod 600.`,
      );
    }
  }
}

export function publicDevice(device: DeviceIdentity) {
  return {
    key: device.key,
    name: device.name,
    host: device.host,
    username: device.username,
    port: device.port,
    status: "connected" as const,
  };
}
