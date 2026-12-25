import { describe, expect, it } from "bun:test";
import { SecretRegistry } from "./secrets.ts";

describe("SecretRegistry", () => {
  it("redacts plain-text secrets, repeatedly", () => {
    const registry = new SecretRegistry();

    registry.register("pi01", ["hunter2"]);

    expect(registry.scrubText("pw is hunter2, again hunter2")).toBe(
      "pw is [REDACTED], again [REDACTED]",
    );
  });

  it("redacts base64 and hex encodings of a secret", () => {
    const registry = new SecretRegistry();

    registry.register("pi01", ["s3cr3t"]);

    const b64 = Buffer.from("s3cr3t").toString("base64");
    const hex = Buffer.from("s3cr3t").toString("hex");

    expect(registry.scrubText(`b64=${b64} hex=${hex}`)).toBe(
      "b64=[REDACTED] hex=[REDACTED]",
    );
  });

  it("redacts URL-encoded secrets", () => {
    const registry = new SecretRegistry();

    registry.register("pi01", ["p@ss word"]);

    expect(registry.scrubText(`q=${encodeURIComponent("p@ss word")}`)).toBe(
      "q=[REDACTED]",
    );
  });

  it("redacts secrets from every device, not just one", () => {
    const registry = new SecretRegistry();

    registry.register("pi01", ["alpha-secret"]);
    registry.register("box02", ["bravo-secret"]);

    expect(registry.scrubText("alpha-secret and bravo-secret")).toBe(
      "[REDACTED] and [REDACTED]",
    );
  });

  it("deep-scrubs nested objects and arrays", () => {
    const registry = new SecretRegistry();

    registry.register("pi01", ["topsecret"]);

    expect(
      registry.scrubValue({
        code: 0,
        stdout: "leaked topsecret",
        nested: [{ error: "topsecret here" }],
      }),
    ).toEqual({
      code: 0,
      stdout: "leaked [REDACTED]",
      nested: [{ error: "[REDACTED] here" }],
    });
  });

  it("ignores empty secrets and stops redacting after unregister", () => {
    const registry = new SecretRegistry();

    registry.register("pi01", ["", null, undefined]);

    expect(registry.scrubText("unchanged")).toBe("unchanged");

    registry.register("pi01", ["gone"]);
    registry.unregister("pi01");

    expect(registry.scrubText("gone")).toBe("gone");
  });

  it("prefers the longest secret when one is a substring of another", () => {
    const registry = new SecretRegistry();

    registry.register("pi01", ["pass", "passphrase-long"]);

    expect(registry.scrubText("passphrase-long and pass")).toBe(
      "[REDACTED] and [REDACTED]",
    );
  });
});
