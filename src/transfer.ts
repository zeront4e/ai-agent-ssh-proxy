import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream, rmSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_UPLOAD_TOTAL,
  OUTPUT_LIMIT,
  TRANSFER_TIMEOUT_BASE,
  TRANSFER_TIMEOUT_MAX_EXTRA,
  TRANSFER_TIMEOUT_PER_MB,
} from "./config.ts";
import {
  executeRemote,
  killTree,
  shellQuote,
  sshEnv,
  sshOptions,
  type ExecutionResult,
} from "./remote.ts";
import type { AuthMaterial, DeviceIdentity } from "./types.ts";

const REMOTE_USER_TMP = ".ai-agent-ssh-proxy-tmp";
const REMOTE_INCOMING = ".ai-agent-ssh-proxy-incoming";

export type Via = "scp" | "ssh";

/**
 * Error carrying an HTTP status so the API layer can map it directly.
 * `code` marks failure modes that must not trigger the scp → base64
 * fallback (e.g. "dest-is-directory").
 */
export class TransferError extends Error {
  constructor(
    message: string,
    readonly status: number = 500,
    readonly code?: string,
  ) {
    super(message);
    this.name = "TransferError";
  }
}

export interface TransferCredentials {
  device: DeviceIdentity;
  auth: AuthMaterial;
  sudoPassword: string | null;
}

export interface UploadFinished {
  kind: "upload-finished";
  device: string;
  path: string;
  bytes: number;
  via: Via;
}

// ------------------------------------------------------------
// Small helpers
// ------------------------------------------------------------

function transferTimeout(bytes: number): number {
  const extra = Math.min(
    TRANSFER_TIMEOUT_MAX_EXTRA,
    Math.ceil(bytes / (1024 * 1024)) * TRANSFER_TIMEOUT_PER_MB,
  );

  return TRANSFER_TIMEOUT_BASE + extra;
}

/** Decoded-byte estimate from a base64 length (may overestimate). */
export function validateRemotePath(
  raw: unknown,
): { ok: true; path: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || raw.length === 0) {
    return {
      ok: false,
      error:
        'Missing "path". It must be a remote file path, e.g. "~/upload/data.bin".',
    };
  }

  if (raw.length > 512) {
    return { ok: false, error: '"path" is too long (max 512 characters).' };
  }

  if (/[\x00-\x1F\x7F]/.test(raw)) {
    return { ok: false, error: '"path" contains control characters.' };
  }

  if (raw.endsWith("/")) {
    return {
      ok: false,
      error: '"path" must point to a file, not a directory (no trailing "/").',
    };
  }

  return { ok: true, path: raw };
}

// ------------------------------------------------------------
// Remote shell scripts
//
// Each transfer runs as ONE remote command (one SSH handshake).
// All untrusted values are shell-quoted. Numeric values are
// validated integers injected directly.
// ------------------------------------------------------------

const TILDE_EXPAND =
  'case "$p" in "~") p="$HOME";; "~/"*) p="$HOME/${p#\\~/}";; esac';

function resolveRemotePathScript(path: string, mkdirParent: boolean): string {
  const parts = [
    `p=${shellQuote(path)}`,
    TILDE_EXPAND,
    'rp=$(realpath -m -- "$p") || exit 1',
    'if [ -d "$rp" ]; then echo "ai-agent-ssh-proxy: destination is a directory: $rp" >&2; exit 6; fi',
  ];

  if (mkdirParent) {
    parts.push('mkdir -p -- "$(dirname -- "$rp")" || exit 2');
  }

  parts.push("printf '%s' \"$rp\"");

  return parts.join("; ");
}

function sudoMoveScript(dest: string, remoteStaging: string): string {
  const parent = dest.slice(0, dest.lastIndexOf("/")) || "/";

  return [
    `if [ -d ${shellQuote(dest)} ]; then echo "ai-agent-ssh-proxy: destination is a directory: ${dest}" >&2; exit 6; fi`,
    `mkdir -p -- ${shellQuote(parent)} || exit 2`,
    `if cp -- ${shellQuote(remoteStaging)} ${shellQuote(dest)}; then rm -f -- ${shellQuote(remoteStaging)}; else exit 3; fi`,
  ].join("; ");
}

// ------------------------------------------------------------
// Remote transports
// ------------------------------------------------------------

/**
 * Push a local file to the remote path with `scp -O` (old protocol,
 * needs no sftp-server on the remote). Password via sshpass on fd 3;
 * key auth spawns scp directly (BatchMode, askpass when needed).
 */
function scpPush(
  cred: TransferCredentials,
  localFile: string,
  remotePath: string,
  timeoutMs: number,
): Promise<ExecutionResult> {
  const device = cred.device;

  const scpArgs = [
    "-O",
    "-P",
    String(device.port),
    ...sshOptions(device, cred.auth, true),
    localFile,
    `${device.username}@${device.host}:${remotePath}`,
  ];

  return new Promise((resolve, reject) => {
    const child =
      cred.auth.kind === "password"
        ? spawn("sshpass", ["-d", "3", "scp", ...scpArgs], {
            stdio: ["ignore", "pipe", "pipe", "pipe"],
            detached: true,
          })
        : spawn("scp", scpArgs, {
            stdio: ["ignore", "pipe", "pipe"],
            env: sshEnv(cred.auth),
            detached: true,
          });

    let stdout = "";
    let stderr = "";
    let totalOutput = 0;
    let finished = false;

    const timeout = setTimeout(() => {
      killTree(child);
    }, timeoutMs);

    const cleanup = () => clearTimeout(timeout);

    const fail = (error: Error) => {
      if (finished) return;

      finished = true;

      cleanup();

      reject(error);
    };

    const out = child.stdout;
    const err = child.stderr;

    if (!out || !err) {
      killTree(child);

      fail(new Error("scp output streams unavailable."));

      return;
    }

    child.on("error", fail);

    const onData = (chunk: Buffer, target: "stdout" | "stderr") => {
      totalOutput += chunk.length;
      if (totalOutput > OUTPUT_LIMIT) {
        killTree(child);
        fail(new Error("Output limit exceeded."));
        return;
      }
      if (target === "stdout") stdout += chunk.toString();
      else stderr += chunk.toString();
    };

    out.on("data", (chunk: Buffer) => onData(chunk, "stdout"));

    err.on("data", (chunk: Buffer) => onData(chunk, "stderr"));

    if (cred.auth.kind === "password") {
      const passwordPipe = child.stdio[3] as NodeJS.WritableStream | null;

      if (!passwordPipe) {
        killTree(child);

        fail(new Error("SSH password pipe unavailable."));

        return;
      }

      passwordPipe.on("error", () => {});

      passwordPipe.end(cred.auth.password + "\n");
    }

    child.on("close", (code) => {
      if (finished) return;

      finished = true;

      cleanup();

      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function pushBinaryScript(path: string, tmpExpr: string): string {
  return [
    `p=${shellQuote(path)}`,
    TILDE_EXPAND,
    'rp=$(realpath -m -- "$p") || exit 1',
    'if [ -d "$rp" ]; then echo "ai-agent-ssh-proxy: destination is a directory: $rp" >&2; exit 6; fi',
    'mkdir -p -- "$(dirname -- "$rp")" || exit 2',
    `t=${tmpExpr}`,
    "trap 'rm -f -- \"$t\"' EXIT",
    'mkdir -p -- "$(dirname -- \"$t\")" || exit 3',
    'cat > "$t" || exit 4',
    'mv -- "$t" "$rp" || exit 5',
  ].join("; ");
}

/**
 * Push a raw binary file over ONE ssh session: the remote command writes
 * stdin to a temp file and moves it into place. For privileged transfers
 * the sudo password line is written to stdin first; `sudo -S` consumes
 * it and the remainder of the pipe (the payload) goes to `cat`.
 */
async function pushBinary(
  cred: TransferCredentials,
  binaryFile: string,
  script: string,
  privileged: boolean,
  timeoutMs: number,
): Promise<ExecutionResult> {
  // If sudo's timestamp is still cached, `sudo -S` never reads the
  // password line and it would leak into the payload via `cat`. Probe
  // first and only feed the password when sudo will actually consume it.
  let feedPassword = false;
  if (privileged && cred.sudoPassword) {
    const probe = await executeRemote(
      cred.device,
      cred.auth,
      null,
      "sudo -n true",
      false,
      { keepalive: true },
    );
    feedPassword = probe.code !== 0;
  }

  const device = cred.device;

  const remoteCommand = privileged
    ? `sudo -k && sudo -S -p '' -- bash -lc ${shellQuote(script)}`
    : `bash -lc ${shellQuote(script)}`;

  const sshArgs = [
    "-T",
    "-p",
    String(device.port),
    ...sshOptions(device, cred.auth, true),
    `${device.username}@${device.host}`,
    remoteCommand,
  ];

  return new Promise((resolve, reject) => {
    const child =
      cred.auth.kind === "password"
        ? spawn("sshpass", ["-d", "3", "ssh", ...sshArgs], {
            stdio: ["pipe", "pipe", "pipe", "pipe"],
            detached: true,
          })
        : spawn("ssh", sshArgs, {
            stdio: ["pipe", "pipe", "pipe"],
            env: sshEnv(cred.auth),
            detached: true,
          });

    let stdout = "";
    let stderr = "";
    let totalOutput = 0;
    let finished = false;

    child.stdin?.on("error", () => {});

    const stream = createReadStream(binaryFile);

    stream.on("error", () => {});

    const timeout = setTimeout(() => {
      killTree(child);
      stream.destroy();
    }, timeoutMs);

    const cleanup = () => clearTimeout(timeout);

    const fail = (error: Error) => {
      if (finished) return;

      finished = true;

      cleanup();

      stream.destroy();

      reject(error);
    };

    child.on("error", fail);

    child.stdout.on("data", (chunk: Buffer) => {
      totalOutput += chunk.length;

      if (totalOutput > OUTPUT_LIMIT) {
        killTree(child);

        fail(new Error("Output limit exceeded."));

        return;
      }

      stdout += chunk.toString();
    });

    child.stderr.on("data", (chunk: Buffer) => {
      totalOutput += chunk.length;

      if (totalOutput > OUTPUT_LIMIT) {
        killTree(child);

        fail(new Error("Output limit exceeded."));

        return;
      }

      stderr += chunk.toString();
    });

    if (cred.auth.kind === "password") {
      const passwordPipe = child.stdio[3] as NodeJS.WritableStream | null;

      if (!passwordPipe) {
        killTree(child);

        stream.destroy();

        fail(new Error("SSH password pipe unavailable."));

        return;
      }

      passwordPipe.on("error", () => {});

      passwordPipe.end(cred.auth.password + "\n");
    }

    if (privileged) {
      if (feedPassword) {
        child.stdin.write(cred.sudoPassword + "\n", () => {
          stream.pipe(child.stdin);
        });
      } else {
        // Cached sudo timestamp: no password line to feed, or `cat`
        // would write it into the file.
        stream.pipe(child.stdin);
      }
    } else {
      stream.pipe(child.stdin);
    }

    child.on("close", (code) => {
      if (finished) return;

      finished = true;

      cleanup();

      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
  }

  return hash.digest("hex");
}

async function resolveRemotePath(
  cred: TransferCredentials,
  path: string,
  mkdirParent: boolean,
): Promise<string> {
  const result = await executeRemote(
    cred.device,
    cred.auth,
    cred.sudoPassword,
    resolveRemotePathScript(path, mkdirParent),
    false,
    { keepalive: true },
  );

  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().slice(-300);

    const noFallback = result.code === 6;

    throw new TransferError(
      `Cannot prepare destination (exit ${result.code}): ${detail}`,
      409,
      noFallback ? "dest-is-directory" : undefined,
    );
  }

  const resolved = result.stdout.trim();

  if (!resolved) {
    throw new TransferError("Empty path-resolution response from the remote.");
  }

  return resolved;
}

// ------------------------------------------------------------
// Transfer manager
// ------------------------------------------------------------

export interface TransferManagerOptions {
  /** Whether local `scp` exists and should be tried first. */
  scpAvailable?: boolean;
  tmpDir?: string;
}

export class TransferManager {
  private readonly scpAvailable: boolean;
  private readonly homes = new Map<string, string>();
  private root: string | null = null;
  private rootPromise: Promise<string> | null = null;
  private readonly tmpDir: string;

  constructor(options: TransferManagerOptions = {}) {
    this.scpAvailable = options.scpAvailable ?? true;

    this.tmpDir = options.tmpDir ?? tmpdir();
  }

  private ensureRoot(): Promise<string> {
    this.rootPromise ??= mkdtemp(join(this.tmpDir, "ai-agent-ssh-proxy-")).then(
      (dir) => {
        this.root = dir;
        return dir;
      },
    );

    return this.rootPromise;
  }

  /** Push a local binary file with scp -O. Privileged uploads land in the
   *  device user's incoming dir first, then a sudo move places them. */
  private async scpUploadBinary(
    cred: TransferCredentials,
    path: string,
    binaryFile: string,
    privileged: boolean,
    timeoutMs: number,
  ): Promise<void> {
    if (privileged) {
      const home = await this.remoteHome(cred);

      const dest = await resolveRemotePath(cred, path, false);

      const remoteStaging = `${home}/${REMOTE_INCOMING}/up-${randomBytes(8).toString("hex")}`;

      const scpResult = await scpPush(
        cred,
        binaryFile,
        remoteStaging,
        timeoutMs,
      );

      if (scpResult.code !== 0) {
        throw new TransferError(
          `scp failed (exit ${scpResult.code}): ${trimTail(scpResult.stderr || scpResult.stdout)}`,
        );
      }

      const moveResult = await executeRemote(
        cred.device,
        cred.auth,
        cred.sudoPassword,
        sudoMoveScript(dest, remoteStaging),
        true,
        { timeoutMs, keepalive: true },
      );

      if (moveResult.code !== 0) {
        const detail = trimTail(moveResult.stderr || moveResult.stdout);

        const isDirectory = detail.includes("destination is a directory");

        throw new TransferError(
          `Move to destination failed (exit ${moveResult.code}): ${detail}`,
          409,
          isDirectory ? "dest-is-directory" : undefined,
        );
      }

      return;
    }

    const dest = await resolveRemotePath(cred, path, true);

    const scpResult = await scpPush(cred, binaryFile, dest, timeoutMs);

    if (scpResult.code !== 0) {
      throw new TransferError(
        `scp failed (exit ${scpResult.code}): ${trimTail(scpResult.stderr || scpResult.stdout)}`,
      );
    }
  }

  /** Stream a raw request body to a 0600 staging file (HTTP streaming). */
  async stageBinary(
    body: AsyncIterable<unknown>,
  ): Promise<{ file: string; bytes: number }> {
    const root = await this.ensureRoot();

    const file = join(root, `stream-${randomBytes(8).toString("hex")}.bin`);

    const out = createWriteStream(file, { mode: 0o600 });

    let bytes = 0;

    try {
      for await (const chunk of body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));

        bytes += buf.length;

        if (bytes > MAX_UPLOAD_TOTAL) {
          out.destroy();

          await rm(file, { force: true });

          throw new TransferError(
            `Upload exceeds the per-file limit (${MAX_UPLOAD_TOTAL} bytes).`,
            413,
          );
        }

        if (!out.write(buf)) {
          await new Promise<void>((resolve, reject) => {
            out.once("drain", resolve);
            out.once("error", reject);
          });
        }
      }

      await new Promise<void>((resolve, reject) => {
        out.end((err: Error | null | undefined) =>
          err ? reject(err) : resolve(),
        );
      });
    } catch (error) {
      out.destroy();

      await rm(file, { force: true });

      if (error instanceof TransferError) throw error;

      throw new TransferError("Failed to read the upload body.", 400);
    }
    return { file, bytes };
  }

  /** Finalize a streamed binary upload: scp first, ssh stream fallback. */
  async finalizeStreamUpload(
    cred: TransferCredentials,
    path: string,
    binaryFile: string,
    privileged: boolean,
    sha256: string | undefined,
    bytes: number,
  ): Promise<UploadFinished> {
    try {
      if (sha256 !== undefined) {
        const actual = await hashFile(binaryFile);

        if (actual !== sha256) {
          throw new TransferError(
            `sha256 mismatch: expected ${sha256}, got ${actual}.`,
            400,
          );
        }
      }

      const timeoutMs = transferTimeout(bytes);

      let via: Via | undefined;
      let sshError: TransferError | null = null;

      if (this.scpAvailable) {
        try {
          await this.scpUploadBinary(
            cred,
            path,
            binaryFile,
            privileged,
            timeoutMs,
          );

          via = "scp";
        } catch (error) {
          if (
            error instanceof TransferError &&
            error.code === "dest-is-directory"
          ) {
            throw error;
          }

          sshError =
            error instanceof TransferError
              ? error
              : new TransferError(
                  error instanceof Error
                    ? error.message
                    : "scp transfer failed.",
                );
        }
      }

      if (via === undefined) {
        const tmpExpr = privileged
          ? `"/tmp/.ai-agent-ssh-proxy-${randomBytes(8).toString("hex")}.bin"`
          : `"$HOME/${REMOTE_USER_TMP}/.ai-agent-ssh-proxy-${randomBytes(8).toString("hex")}.bin"`;

        const result = await pushBinary(
          cred,
          binaryFile,
          pushBinaryScript(path, tmpExpr),
          privileged,
          timeoutMs,
        );

        if (result.code !== 0) {
          const detail = trimTail(result.stderr || result.stdout);

          const suffix = sshError ? ` (scp attempt: ${sshError.message})` : "";

          throw new TransferError(
            `SSH transfer failed (exit ${result.code}): ${detail}${suffix}`,
          );
        }

        via = "ssh";
      }

      return {
        kind: "upload-finished",
        device: cred.device.key,
        path,
        bytes,
        via,
      };
    } finally {
      await rm(binaryFile, { force: true });
    }
  }

  /**
   * Stream a remote file slice as raw bytes to an HTTP response.
   * Headers are only sent once the remote produces its first byte, so a
   * missing/unreadable file still returns a JSON error instead.
   */
  async streamDownload(
    cred: TransferCredentials,
    params: { path: string; offset: number; privileged: boolean },
    res: ServerResponse,
  ): Promise<void> {
    // Same sudo-timestamp hazard as pushBinary: if the cache is valid,
    // `sudo -S` never reads the password line and it would sit on the
    // remote command's stdin. Probe first, feed only when needed.
    let feedPassword = false;
    if (params.privileged && cred.sudoPassword) {
      const probe = await executeRemote(
        cred.device,
        cred.auth,
        null,
        "sudo -n true",
        false,
        { keepalive: true },
      );
      feedPassword = probe.code !== 0;
    }

    const device = cred.device;

    const script = [
      `p=${shellQuote(params.path)}`,
      TILDE_EXPAND,
      `tail -c +${params.offset + 1} -- "$p"`,
    ].join("; ");

    const remoteCommand = params.privileged
      ? `sudo -k && sudo -S -p '' -- bash -lc ${shellQuote(script)}`
      : `bash -lc ${shellQuote(script)}`;

    const sshArgs = [
      "-T",
      "-p",
      String(device.port),
      ...sshOptions(device, cred.auth, true),
      `${device.username}@${device.host}`,
      remoteCommand,
    ];

    const child =
      cred.auth.kind === "password"
        ? spawn("sshpass", ["-d", "3", "ssh", ...sshArgs], {
            stdio: ["pipe", "pipe", "pipe", "pipe"],
            detached: true,
          })
        : spawn("ssh", sshArgs, {
            stdio: ["pipe", "pipe", "pipe"],
            env: sshEnv(cred.auth),
            detached: true,
          });

    let started = false;
    let stderr = "";

    const timeout = setTimeout(
      () => killTree(child),
      TRANSFER_TIMEOUT_BASE + TRANSFER_TIMEOUT_MAX_EXTRA,
    );

    child.stdin?.on("error", () => {});

    child.on("error", (error) => {
      clearTimeout(timeout);

      if (!started) {
        res.destroy(error instanceof Error ? error : new Error("SSH failed."));
      } else {
        res.destroy();
      }
    });

    child.stdout.on("data", (chunk) => {
      if (!started) {
        started = true;

        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Cache-Control": "no-store",
          "Content-Disposition": `attachment; filename="${(params.path.split("/").pop() ?? "download").replace(/[^A-Za-z0-9._-]/g, "_")}"`,
        });
      }

      if (!res.write(chunk as Buffer)) {
        child.stdout.pause();

        res.once("drain", () => child.stdout.resume());
      }
    });

    child.stderr.on("data", (chunk) => {
      if (stderr.length < 2048) stderr += chunk.toString();
    });

    if (cred.auth.kind === "password") {
      const passwordPipe = child.stdio[3] as NodeJS.WritableStream | null;

      if (!passwordPipe) {
        killTree(child);

        throw new TransferError("SSH password pipe unavailable.");
      }

      passwordPipe.on("error", () => {});

      passwordPipe.end(cred.auth.password + "\n");
    }

    if (params.privileged && feedPassword) {
      child.stdin.end(cred.sudoPassword + "\n");
    } else {
      child.stdin.end();
    }

    const code: number | null = await new Promise((resolve) => {
      child.on("close", resolve);
    });

    clearTimeout(timeout);

    if (!started) {
      if (code === 0) {
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Cache-Control": "no-store",
        });
        res.end();
        return;
      }

      throw new TransferError(
        code === 1
          ? `Remote file not found or unreadable: ${params.path}`
          : `Remote read failed (exit ${code ?? 1}): ${trimTail(stderr)}`,
        code === 1 ? 404 : 500,
      );
    }

    res.end();
  }

  /** Remove cached state for a device. */
  dropDevice(deviceKey: string): void {
    this.homes.delete(deviceKey);
  }

  /** Synchronous best-effort cleanup (used during shutdown). */
  cleanup(): void {
    if (this.root) {
      try {
        rmSync(this.root, { recursive: true, force: true });
      } catch {
        // Best effort.
      }
    }

    this.root = null;
    this.rootPromise = null;
  }

  /**
   * Remote $HOME of the device user, with the per-user incoming staging
   * directory created. Cached per device.
   */
  private async remoteHome(cred: TransferCredentials): Promise<string> {
    const key = cred.device.key;

    const cached = this.homes.get(key);

    if (cached) return cached;

    const result = await executeRemote(
      cred.device,
      cred.auth,
      cred.sudoPassword,
      `mkdir -p -- "$HOME/${REMOTE_INCOMING}" && printf '%s' "$HOME"`,
      false,
      { keepalive: true },
    );

    const home = result.stdout.trim();

    if (result.code !== 0 || !home) {
      throw new TransferError(
        `Cannot prepare the remote staging directory: ${trimTail(result.stderr || result.stdout)}`,
      );
    }

    this.homes.set(key, home);

    return home;
  }
}

function trimTail(value: string): string {
  const trimmed = value.trim();

  return trimmed.length > 300 ? trimmed.slice(-300) : trimmed;
}
