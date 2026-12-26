import { describe, expect, it } from "bun:test";
import { ProxyStore } from "./store.ts";
import type { DeviceIdentity } from "./types.ts";

const device: DeviceIdentity = {
  key: "demo01",
  name: "demo01",
  host: "192.0.2.10",
  username: "demo",
  port: 22,
  knownHosts: "/tmp/dummy-known-hosts",
  auth: "password",
  identityFile: null,
};

function makeStore(tokenIdleTimeoutMs: number): ProxyStore {
  return new ProxyStore(
    [device],
    { notifications: false, sound: false, soundFile: "" },
    { tokenIdleTimeoutMs },
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("token idle expiry", () => {
  it("expires an active token after the idle window", async () => {
    const store = makeStore(60);
    const grant = store.requestTokenGrant(device, "Access", "Test");
    store.decideApproval("approval-1", "allow");
    expect(store.findGrant(`Bearer ${grant.token}`)?.status).toBe("active");
    await sleep(80);
    expect(store.findGrant(`Bearer ${grant.token}`)?.status).toBe("expired");
    store.shutdown();
  });

  it("stays alive while the token is used", async () => {
    const store = makeStore(60);
    const grant = store.requestTokenGrant(device, "Access", "Test");
    store.decideApproval("approval-1", "allow");
    for (let i = 0; i < 4; i++) {
      await sleep(40);
      expect(store.findGrant(`Bearer ${grant.token}`)?.status).toBe("active");
    }
    store.shutdown();
  });

  it("exposes the sudo command on the snapshot for review", async () => {
    const store = makeStore(60);
    const decision = store.requestSudoApproval(
      device.key,
      "apt-get update && apt-get upgrade -y",
      "Update packages",
      "Monthly maintenance",
    );
    const approval = store.getSnapshot().approvals[0];
    expect(approval?.kind).toBe("sudo");
    expect(approval?.command).toBe(
      "apt-get update && apt-get upgrade -y",
    );
    expect(store.decideApproval(approval!.id, "deny")).toBe(true);
    expect(await decision).toBe("deny");
    store.shutdown();
  });

  it("does not expire when the idle window is disabled (0)", async () => {
    const store = makeStore(0);
    const grant = store.requestTokenGrant(device, "Access", "Test");
    store.decideApproval("approval-1", "allow");
    await sleep(30);
    expect(store.findGrant(`Bearer ${grant.token}`)?.status).toBe("active");
    store.shutdown();
  });
});
