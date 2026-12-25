/**
 * SECURE filter: the last line of defence against in-memory secrets
 * (SSH passwords, sudo passwords, key passphrases) ever reaching an
 * output surface - HTTP responses, TUI activity, desktop notifications,
 * or error messages.
 *
 * Secrets are registered per device when it connects and removed when it
 * disconnects or the process shuts down. Every string that leaves the
 * process goes through `scrubText` / `scrubValue` first. This is
 * defence-in-depth for accidental echo (e.g. a remote command printing
 * the environment or a history file). It is not access control - a
 * token holder has a full shell on the device by design.
 */

export const REDACTED = "[REDACTED]";

function encodedForms(secret: string): string[] {
  const bytes = Buffer.from(secret, "utf8");

  const forms = [
    secret,
    bytes.toString("base64"),
    bytes.toString("base64url"),
    bytes.toString("hex"),
    encodeURIComponent(secret),
  ];

  // Deduplicate, drop anything that equals the plain form handling below.
  return [...new Set(forms)];
}

export class SecretRegistry {
  private readonly byDevice = new Map<string, Set<string>>();

  /** Replace the secret set for a device (called on connect). */
  register(
    deviceKey: string,
    secrets: Iterable<string | null | undefined>,
  ): void {
    const set = new Set<string>();

    for (const secret of secrets) {
      if (typeof secret === "string" && secret.length > 0) set.add(secret);
    }

    this.byDevice.set(deviceKey, set);
  }

  unregister(deviceKey: string): void {
    this.byDevice.delete(deviceKey);
  }

  clear(): void {
    this.byDevice.clear();
  }

  /** All active secrets, longest first so a secret that is a substring
   *  of another one cannot partially mask it. */
  private activeSecrets(): string[] {
    const all = new Set<string>();

    for (const set of this.byDevice.values()) {
      for (const secret of set) all.add(secret);
    }

    return [...all].sort((a, b) => b.length - a.length);
  }

  scrubText(text: string): string {
    if (!text) return text;

    let result = text;

    for (const secret of this.activeSecrets()) {
      for (const form of encodedForms(secret)) {
        if (form && result.includes(form)) {
          result = result.split(form).join(REDACTED);
        }
      }
    }

    return result;
  }

  /** Deep-scrub strings anywhere inside arrays / plain objects. */
  scrubValue(value: unknown): unknown {
    if (typeof value === "string") return this.scrubText(value);

    if (Array.isArray(value)) return value.map((item) => this.scrubValue(item));

    if (value !== null && typeof value === "object") {
      const out: Record<string, unknown> = {};

      for (const [key, entry] of Object.entries(
        value as Record<string, unknown>,
      )) {
        out[key] = this.scrubValue(entry);
      }

      return out;
    }
    return value;
  }
}
