import { describe, expect, it } from "bun:test";
import { shellQuote, sshOptions } from "./remote.ts";
import type { DeviceIdentity } from "./types.ts";

const device: DeviceIdentity = {
  key: "pi01",
  name: "pi01",
  host: "192.0.2.10",
  username: "pi",
  port: 22,
  knownHosts: "/home/test/.ssh/known_hosts",
  auth: "key",
  identityFile: "/home/test/.ssh/id_ed25519",
};

describe("sshOptions", () => {
  it("password mode: password only, no pubkey fallback", () => {
    const options = sshOptions(
      device,
      { kind: "password", password: "x" },
      false,
    );

    expect(options).toContain("PreferredAuthentications=password");
    expect(options).toContain("PubkeyAuthentication=no");
    expect(options).not.toContain("BatchMode=yes");
    expect(options.join(" ")).toContain("-F /dev/null");
    expect(options.join(" ")).toContain("StrictHostKeyChecking=yes");
  });

  it("key mode: publickey only, IdentitiesOnly, BatchMode", () => {
    const options = sshOptions(
      device,
      {
        kind: "key",
        identityFile: device.identityFile ?? "",
        passphrase: null,
        askpassPath: null,
      },
      true,
    );

    expect(options).toContain("PreferredAuthentications=publickey");
    expect(options).toContain("PasswordAuthentication=no");
    expect(options).toContain("PubkeyAuthentication=yes");
    expect(options).toContain("IdentitiesOnly=yes");
    expect(options).toContain("BatchMode=yes");
    expect(options).toContain("IdentityFile=/home/test/.ssh/id_ed25519");
    expect(options).toContain("ServerAliveInterval=15");
  });
});

describe("shellQuote", () => {
  it("quotes embedded single quotes", () => {
    expect(shellQuote("a'b")).toBe("'a'\\''b'");
    expect(shellQuote("plain")).toBe("'plain'");
  });
});
