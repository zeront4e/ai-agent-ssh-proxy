import { spawn, type ChildProcess } from "node:child_process";
import { COMMAND_TIMEOUT, OUTPUT_LIMIT } from "./config.ts";
import type { AuthMaterial, DeviceIdentity } from "./types.ts";

export interface ExecutionResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RemoteOptions {
  outputLimit?: number;
  timeoutMs?: number;
  /** Send SSH keepalive pings so a dead link is noticed quickly. */
  keepalive?: boolean;
}

export function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

/**
 * Shared ssh client options. Works for both `ssh` and `scp -O` (same
 * -o flags). `-F /dev/null` ignores the user's ~/.ssh/config so a local
 * config cannot weaken host-key checking or authentication settings.
 */
export function sshOptions(
  device: DeviceIdentity,
  auth: AuthMaterial,
  keepalive: boolean,
): string[] {
  const base = [
    "-F",
    "/dev/null",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    `UserKnownHostsFile=${device.knownHosts}`,
    "-o",
    "ConnectTimeout=10",
    "-o",
    "LogLevel=ERROR",
  ];

  if (auth.kind === "password") {
    base.push(
      "-o",
      "PreferredAuthentications=password",
      "-o",
      "PubkeyAuthentication=no",
      "-o",
      "NumberOfPasswordPrompts=1",
    );
  } else {
    base.push(
      "-o",
      "PreferredAuthentications=publickey",
      "-o",
      "PasswordAuthentication=no",
      "-o",
      "PubkeyAuthentication=yes",
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      `IdentityFile=${auth.identityFile}`,
      // NumberOfPasswordPrompts also gates passphrase prompts, so an
      // askpass helper needs 1. Without a helper, 0 fails fast.
      "-o",
      auth.askpassPath
        ? "NumberOfPasswordPrompts=1"
        : "NumberOfPasswordPrompts=0",
    );

    // BatchMode disables ALL prompts, including the SSH_ASKPASS
    // passphrase prompt - so only set it when no askpass helper is in
    // play. With an askpass helper, PasswordAuthentication=no plus the
    // publickey-only preference already prevent password fallbacks.

    if (!auth.askpassPath) {
      base.push("-o", "BatchMode=yes");
    }
  }

  if (keepalive) {
    base.push("-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4");
  }

  return base;
}

/** Kill a spawned child and its whole process group (sshpass spawns
 *  ssh as a grandchild. Killing only the parent would orphan it). */
export function killTree(child: ChildProcess): void {
  if (child.pid) {
    try {
      process.kill(-child.pid, "SIGKILL");
      return;
    } catch {
      // Fall through to killing just the child.
    }
  }
  child.kill("SIGKILL");
}

/** Extra environment for key spawns that need an askpass helper. */
export function sshEnv(auth: AuthMaterial): NodeJS.ProcessEnv | undefined {
  if (auth.kind !== "key" || !auth.askpassPath) return undefined;
  return {
    ...process.env,
    SSH_ASKPASS: auth.askpassPath,
    SSH_ASKPASS_REQUIRE: "force",
    DISPLAY: process.env.DISPLAY || "127.0.0.1:0",
  };
}

function collect(
  child: ChildProcess,
  auth: AuthMaterial,
  sudoPassword: string | null,
  privileged: boolean,
  outputLimit: number,
  timeoutMs: number,
): Promise<ExecutionResult> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let totalOutput = 0;
    let finished = false;

    // The child may exit before consuming stdin / fd 3. The writes then
    // fail with EPIPE. Swallow it - the close event already reports the
    // real outcome (exit code).
    child.stdin?.on("error", () => {});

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

    child.on("error", fail);

    if (!child.stdout || !child.stderr || !child.stdin) {
      killTree(child);

      fail(new Error("SSH stdio streams unavailable."));

      return;
    }

    child.stdout.on("data", (chunk: Buffer) => {
      totalOutput += chunk.length;

      if (totalOutput > outputLimit) {
        killTree(child);

        fail(new Error("Output limit exceeded."));

        return;
      }

      stdout += chunk.toString();
    });

    child.stderr.on("data", (chunk: Buffer) => {
      totalOutput += chunk.length;

      if (totalOutput > outputLimit) {
        killTree(child);

        fail(new Error("Output limit exceeded."));

        return;
      }

      stderr += chunk.toString();
    });

    if (auth.kind === "password") {
      // FD 3: SSH password, consumed by sshpass.
      const passwordPipe = child.stdio[3] as NodeJS.WritableStream | null;

      if (!passwordPipe) {
        killTree(child);

        fail(new Error("SSH password pipe unavailable."));

        return;
      }

      passwordPipe.on("error", () => {});
      passwordPipe.end(auth.password + "\n");
    }

    // stdin: sudo reads its password from this pipe.
    // The remote command receives EOF after sudo consumes it.
    if (privileged && sudoPassword) {
      child.stdin.end(sudoPassword + "\n");
    } else {
      child.stdin.end();
    }

    child.on("close", (code) => {
      if (finished) return;

      finished = true;

      cleanup();

      resolve({
        code: code ?? 1,
        stdout,
        stderr,
      });
    });
  });
}

export async function executeRemote(
  device: DeviceIdentity,
  auth: AuthMaterial,
  sudoPassword: string | null,
  command: string,
  privileged: boolean,
  options: RemoteOptions = {},
): Promise<ExecutionResult> {
  if (auth.kind === "password" && !auth.password) {
    return Promise.reject(new Error(`Device ${device.key} is not connected.`));
  }

  if (auth.kind === "key" && !auth.identityFile) {
    return Promise.reject(new Error(`Device ${device.key} is not connected.`));
  }

  // sudo -k does not reliably invalidate the timestamp in non-tty
  // sessions, so `sudo -S` may not read the password line at all and
  // it would leak into the remote command's stdin. Probe first and
  // only feed the password when sudo will actually consume it.
  let feedPassword = !privileged || !sudoPassword;
  if (privileged && sudoPassword) {
    const probe = await runRemote(device, auth, null, "sudo -n true", false, {
      keepalive: options.keepalive,
    });
    feedPassword = probe.code !== 0;
  }

  return runRemote(
    device,
    auth,
    feedPassword ? sudoPassword : null,
    command,
    privileged,
    options,
  );
}

async function runRemote(
  device: DeviceIdentity,
  auth: AuthMaterial,
  sudoPassword: string | null,
  command: string,
  privileged: boolean,
  options: RemoteOptions = {},
): Promise<ExecutionResult> {
  const outputLimit = options.outputLimit ?? OUTPUT_LIMIT;

  const timeoutMs = options.timeoutMs ?? COMMAND_TIMEOUT;

  const remoteShell = `bash -lc ${shellQuote(command)}`;

  const remoteCommand = privileged
    ? `sudo -k && sudo -S -p '' -- ${remoteShell}`
    : remoteShell;

  const sshArgs = [
    "-T",
    "-p",
    String(device.port),
    ...sshOptions(device, auth, options.keepalive ?? false),
    `${device.username}@${device.host}`,
    remoteCommand,
  ];

  if (auth.kind === "password") {
    const child = spawn("sshpass", ["-d", "3", "ssh", ...sshArgs], {
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      detached: true,
    });

    return collect(
      child,
      auth,
      sudoPassword,
      privileged,
      outputLimit,
      timeoutMs,
    );
  }

  const child = spawn("ssh", sshArgs, {
    stdio: ["pipe", "pipe", "pipe"],
    env: sshEnv(auth),
    detached: true,
  });

  return collect(child, auth, sudoPassword, privileged, outputLimit, timeoutMs);
}
