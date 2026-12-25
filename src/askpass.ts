import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shellQuote } from "./remote.ts";

/**
 * Per-device SSH_ASKPASS helper for passphrase-protected private keys.
 *
 * The passphrase lives only in a 0600 file inside a 0700 temp dir. The
 * helper script just cats it when ssh asks. Both are removed on
 * disconnect / shutdown. The private key file itself is never copied,
 * read by this process, or written anywhere.
 */
export class AskpassManager {
  private readonly helpers = new Map<string, { dir: string; script: string }>();

  async create(deviceKey: string, passphrase: string): Promise<string> {
    await this.remove(deviceKey);
    const dir = await mkdtemp(join(tmpdir(), "ai-agent-ssh-proxy-askpass-"));
    const secretFile = join(dir, "passphrase");
    const script = join(dir, "askpass.sh");
    await writeFile(secretFile, passphrase + "\n", { mode: 0o600 });
    await writeFile(
      script,
      `#!/bin/sh\nexec cat -- ${shellQuote(secretFile)}\n`,
      {
        mode: 0o700,
      },
    );
    this.helpers.set(deviceKey, { dir, script });
    return script;
  }

  get(deviceKey: string): string | null {
    return this.helpers.get(deviceKey)?.script ?? null;
  }

  async remove(deviceKey: string): Promise<void> {
    const helper = this.helpers.get(deviceKey);
    if (!helper) return;
    this.helpers.delete(deviceKey);
    try {
      await rm(helper.dir, { recursive: true, force: true });
    } catch {
      // Best effort.
    }
  }

  async removeAll(): Promise<void> {
    await Promise.all([...this.helpers.keys()].map((key) => this.remove(key)));
  }
}
