import { describe, expect, it } from "bun:test";
import { validateDevice } from "./devices.ts";

describe("validateDevice auth", () => {
  it("defaults to password auth", () => {
    const device = validateDevice(
      { host: "192.0.2.10", port: 22, username: "pi" },
      0,
    );

    expect(device.auth).toBe("password");
    expect(device.identityFile).toBeNull();
  });

  it("accepts key auth with an identityFile (expanding ~)", () => {
    const device = validateDevice(
      {
        host: "192.0.2.10",
        port: 22,
        username: "pi",
        auth: "key",
        identityFile: "~/.ssh/id_ed25519",
      },
      0,
    );

    expect(device.auth).toBe("key");
    expect(device.identityFile).toContain(".ssh/id_ed25519");
  });

  it("rejects key auth without an identityFile", () => {
    expect(() =>
      validateDevice(
        { host: "192.0.2.10", port: 22, username: "pi", auth: "key" },
        0,
      ),
    ).toThrow('Missing "identityFile"');
  });

  it("rejects an unknown auth value", () => {
    expect(() =>
      validateDevice(
        { host: "192.0.2.10", port: 22, username: "pi", auth: "magic" },
        0,
      ),
    ).toThrow('Invalid "auth"');
  });
});
