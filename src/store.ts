import { timingSafeEqual, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  APPROVAL_TIMEOUT,
  MAX_PENDING_APPROVALS,
  TOKEN_IDLE_TIMEOUT_MS,
  TOKEN_REQUEST_TIMEOUT,
} from "./config.ts";
import { AskpassManager } from "./askpass.ts";
import { SecretRegistry } from "./secrets.ts";
import {
  audioPlayerFor,
  notificationsAvailable,
  notifyDesktop,
  playSoundFile,
} from "./notifications.ts";
import { executeRemote, type ExecutionResult } from "./remote.ts";
import {
  TransferError,
  TransferManager,
  type TransferCredentials,
} from "./transfer.ts";
import { effectiveSoundFile, saveSettings, settingsView } from "./settings.ts";
import type {
  ActivityLevel,
  ApprovalView,
  AuthMaterial,
  DeviceIdentity,
  DeviceStatus,
  DeviceView,
  ModalView,
  Settings,
  SettingsView,
  Snapshot,
  TokenStatus,
  ToastView,
} from "./types.ts";
import { deviceLabel, safeDisplay } from "./util.ts";

export type ApprovalDecision = "allow" | "trust" | "deny" | "expired";
export type SudoDecision = "once" | "always" | "deny";

export interface Grant {
  token: string;
  device: DeviceIdentity;
  status: TokenStatus;
  summary: string;
  intent: string;
  createdAt: number;
  /** Last time the token was presented to the API (idle-expiry clock). */
  lastUsedAt: number;
}

interface RuntimeDevice {
  identity: DeviceIdentity;
  status: DeviceStatus;
  detail: string;
  auth: AuthMaterial | null;
  sudoPassword: string | null;
  sudoWarning: boolean;
}

interface PendingApproval {
  id: string;
  kind: "token" | "sudo";
  deviceKey: string;
  summary: string;
  intent: string;
  createdAt: number;
  expiresAt: number;
  token: string | null;
  command: string | null;
  resolved: boolean;
  timer: ReturnType<typeof setTimeout>;
  onDecision: (decision: ApprovalDecision) => void;
}

interface ModalInternal {
  id: string;
  kind: "secret" | "confirm" | "input";
  title: string;
  message: string;
  submitLabel?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  initialValue?: string;
  placeholder?: string;
  resolve: (value: string | boolean | null) => void;
}

export interface SecretModalOptions {
  title: string;
  message: string;
  submitLabel?: string;
}

export interface ConfirmModalOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface InputModalOptions {
  title: string;
  message: string;
  initialValue?: string;
  placeholder?: string;
  submitLabel?: string;
}

export class ProxyStore {
  private readonly runtime = new Map<string, RuntimeDevice>();
  private readonly grants: Grant[] = [];
  private readonly pending: PendingApproval[] = [];
  private readonly trustedCommands = new Map<string, Set<string>>();
  private readonly modals: ModalInternal[] = [];
  private readonly listeners = new Set<() => void>();
  private activity: Snapshot["activity"] = [];
  private settings: Settings;
  private snapshot: Snapshot;
  private activitySeq = 0;
  private pendingSeq = 0;
  private modalSeq = 0;
  private toastSeq = 0;
  private toast: ToastView | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private connectionFlowActive = false;
  private readonly tokenTimeoutMs: number;
  private readonly tokenIdleTimeoutMs: number;
  private readonly approvalTimeoutMs: number;
  private idleSweepTimer: ReturnType<typeof setInterval> | null = null;
  private readonly transfers: TransferManager;
  private readonly secrets = new SecretRegistry();
  private readonly askpass = new AskpassManager();

  constructor(
    devices: DeviceIdentity[],
    settings: Settings,
    options: {
      tokenTimeoutMs?: number;
      tokenIdleTimeoutMs?: number;
      approvalTimeoutMs?: number;
      scpAvailable?: boolean;
    } = {},
  ) {
    this.settings = settings;

    this.tokenTimeoutMs = options.tokenTimeoutMs ?? TOKEN_REQUEST_TIMEOUT;
    this.tokenIdleTimeoutMs =
      options.tokenIdleTimeoutMs ?? TOKEN_IDLE_TIMEOUT_MS;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? APPROVAL_TIMEOUT;

    this.transfers = new TransferManager({
      scpAvailable: options.scpAvailable ?? true,
    });

    for (const identity of devices) {
      this.runtime.set(identity.key, {
        identity,
        status: "disconnected",
        detail: "",
        auth: null,
        sudoPassword: null,
        sudoWarning: false,
      });
    }

    this.snapshot = this.buildSnapshot();

    if (this.tokenIdleTimeoutMs > 0) {
      // Periodically expire idle tokens so the TUI/activity log notices
      // even when no API call arrives. findGrant also expires lazily.
      this.idleSweepTimer = setInterval(() => this.expireIdleGrants(), 60_000);
      this.idleSweepTimer.unref?.();
    }
  }

  private expireIdleGrants(): void {
    if (this.tokenIdleTimeoutMs <= 0) return;
    const now = Date.now();
    let changed = false;
    for (const grant of this.grants) {
      if (
        grant.status === "active" &&
        now - grant.lastUsedAt > this.tokenIdleTimeoutMs
      ) {
        grant.status = "expired";
        this.record(
          "warn",
          `Token expired after ${Math.round(this.tokenIdleTimeoutMs / 60_000)} min idle for ${grant.device.key} - ${grant.summary}`,
        );
        changed = true;
      }
    }
    if (changed) this.notify();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): Snapshot => this.snapshot;

  private notify(): void {
    this.snapshot = this.buildSnapshot();

    for (const listener of this.listeners) listener();
  }

  private buildSnapshot(): Snapshot {
    const devices: DeviceView[] = Array.from(this.runtime.values()).map(
      (rt) => ({
        key: rt.identity.key,
        name: rt.identity.name,
        host: rt.identity.host,
        username: rt.identity.username,
        port: rt.identity.port,
        status: rt.status,
        detail: rt.detail,
        sudoWarning: rt.sudoWarning,
        auth: rt.identity.auth,
      }),
    );

    const approvals: ApprovalView[] = this.pending.map((item) => ({
      id: item.id,
      kind: item.kind,
      deviceKey: item.deviceKey,
      summary: item.summary,
      intent: item.intent,
      createdAt: item.createdAt,
      expiresAt: item.expiresAt,
      token: item.token,
      command: item.command,
    }));

    const effectiveSound = effectiveSoundFile(this.settings);

    const settings: SettingsView = settingsView(this.settings, {
      notificationsAvailable: notificationsAvailable(),
      audioPlayer: audioPlayerFor(effectiveSound),
    });

    let modal: ModalView | null = null;

    const currentModal = this.modals[0];

    if (currentModal) {
      modal = {
        id: currentModal.id,
        kind: currentModal.kind,
        title: currentModal.title,
        message: currentModal.message,
        submitLabel: currentModal.submitLabel,
        confirmLabel: currentModal.confirmLabel,
        cancelLabel: currentModal.cancelLabel,
        initialValue: currentModal.initialValue,
        placeholder: currentModal.placeholder,
      };
    }

    return {
      devices,
      approvals,
      activity: [...this.activity],
      settings,
      modal,
      toast: this.toast ? { ...this.toast } : null,
    };
  }

  /** SECURE filter entry points for everything that leaves the process. */
  scrubText(text: string): string {
    return this.secrets.scrubText(text);
  }

  scrubValue(value: unknown): unknown {
    return this.secrets.scrubValue(value);
  }

  private record(level: ActivityLevel, text: string): void {
    this.activity.push({
      id: ++this.activitySeq,
      time: Date.now(),
      level,
      text: this.secrets.scrubText(text),
    });

    if (this.activity.length > 400) {
      this.activity.splice(0, this.activity.length - 400);
    }
  }

  flash(text: string, level: ActivityLevel = "info"): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);

    const id = ++this.toastSeq;

    this.toast = { id, text: this.secrets.scrubText(text), level };

    this.toastTimer = setTimeout(() => {
      if (this.toast?.id === id) {
        this.toast = null;

        this.notify();
      }
    }, 5000);

    this.notify();
  }

  // ------------------------------------------------------------
  // Modals
  // ------------------------------------------------------------

  private pushModal(
    modal: Omit<ModalInternal, "id" | "resolve"> & {
      resolve: (value: string | boolean | null) => void;
    },
  ): void {
    this.modals.push({
      ...modal,
      title: this.secrets.scrubText(modal.title),
      message: this.secrets.scrubText(modal.message),
      id: `modal-${++this.modalSeq}`,
    });

    this.notify();
  }

  requestSecret(options: SecretModalOptions): Promise<string | null> {
    return new Promise((resolve) => {
      this.pushModal({
        kind: "secret",
        title: options.title,
        message: options.message,
        submitLabel: options.submitLabel,
        resolve: (value) => resolve(typeof value === "string" ? value : null),
      });
    });
  }

  requestConfirm(options: ConfirmModalOptions): Promise<boolean> {
    return new Promise((resolve) => {
      this.pushModal({
        kind: "confirm",
        title: options.title,
        message: options.message,
        confirmLabel: options.confirmLabel,
        cancelLabel: options.cancelLabel,
        resolve: (value) => resolve(value === true),
      });
    });
  }

  requestInput(options: InputModalOptions): Promise<string | null> {
    return new Promise((resolve) => {
      this.pushModal({
        kind: "input",
        title: options.title,
        message: options.message,
        initialValue: options.initialValue,
        placeholder: options.placeholder,
        submitLabel: options.submitLabel,
        resolve: (value) => resolve(typeof value === "string" ? value : null),
      });
    });
  }

  respondModal(value: string | boolean | null): void {
    const modal = this.modals.shift();

    if (!modal) return;

    modal.resolve(value);

    this.notify();
  }

  // ------------------------------------------------------------
  // Devices
  // ------------------------------------------------------------

  findDevice(query: string): DeviceIdentity | null {
    for (const rt of this.runtime.values()) {
      const device = rt.identity;

      if (
        device.key === query ||
        device.name === query ||
        `${device.username}@${device.host}:${device.port}` === query
      ) {
        return device;
      }
    }

    return null;
  }

  connectedDevices(): DeviceIdentity[] {
    return Array.from(this.runtime.values())
      .filter((rt) => rt.status === "connected")
      .map((rt) => rt.identity);
  }

  isConnected(key: string): boolean {
    return this.runtime.get(key)?.status === "connected";
  }

  async connectDevice(key: string): Promise<void> {
    const rt = this.runtime.get(key);

    if (!rt || rt.status !== "disconnected") return;

    if (this.connectionFlowActive) {
      this.flash(
        "Finish the current connection flow before starting another.",
        "warn",
      );

      return;
    }

    this.connectionFlowActive = true;

    rt.status = "connecting";
    rt.sudoWarning = false;

    rt.detail =
      rt.identity.auth === "key"
        ? "Testing key authentication…"
        : "Waiting for SSH password";

    this.notify();

    try {
      const auth =
        rt.identity.auth === "key"
          ? await this.connectWithKey(rt)
          : await this.connectWithPassword(rt);

      if (!auth) return;

      const sudo = await this.promptSudo(rt, auth);

      if (!sudo) return;

      rt.auth = auth;
      rt.sudoPassword = sudo.password;
      rt.sudoWarning = sudo.warning;
      rt.status = "connected";

      rt.detail = sudo.warning
        ? "Connected (sudo rejected)"
        : rt.identity.auth === "key"
          ? "Key authentication and sudo verified"
          : "SSH and sudo verified";

      // Register every in-memory secret for the SECURE filter only
      // once the device is fully connected.

      this.secrets.register(key, [
        auth.kind === "password" ? auth.password : auth.passphrase,
        sudo.password,
      ]);

      this.record(
        "success",
        `${rt.identity.key} connected${sudo.warning ? " (sudo warning)" : ""}`,
      );

      this.notify();
    } finally {
      if (rt.status !== "connected") {
        rt.status = "disconnected";
        rt.detail = "";

        rt.auth = null;
        rt.sudoPassword = null;

        rt.sudoWarning = false;

        await this.askpass.remove(key);

        this.secrets.unregister(key);
      }

      this.connectionFlowActive = false;

      this.notify();
    }
  }

  private async testAuth(
    rt: RuntimeDevice,
    auth: AuthMaterial,
  ): Promise<ExecutionResult> {
    try {
      return await executeRemote(rt.identity, auth, null, "true", false);
    } catch (error) {
      return {
        code: 1,
        stdout: "",
        stderr: error instanceof Error ? error.message : "unknown error",
      };
    }
  }

  private async confirmRetry(
    rt: RuntimeDevice,
    test: ExecutionResult,
    waitingDetail: string,
  ): Promise<boolean> {
    const detail = safeDisplay(
      this.secrets.scrubText(
        (test.stderr || test.stdout).trim() || "Connection test failed.",
      ),
    ).slice(0, 400);

    rt.detail = `SSH test failed (exit ${test.code})`;

    this.notify();

    const retry = await this.requestConfirm({
      title: "SSH connection failed",
      message: `Exit code ${test.code}\n${detail}`,
      confirmLabel: "Try again",
      cancelLabel: "Cancel",
    });

    if (!retry) return false;

    rt.detail = waitingDetail;

    this.notify();

    return true;
  }

  private async connectWithPassword(
    rt: RuntimeDevice,
  ): Promise<AuthMaterial | null> {
    for (;;) {
      const input = await this.requestSecret({
        title: `Connect ${rt.identity.key}`,
        message:
          `Step 1 of 2 - enter the SSH password for ${deviceLabel(rt.identity)}. ` +
          "It stays in memory only and is verified with a live SSH connection test.",
        submitLabel: "Test SSH",
      });

      if (input === null) return null;

      if (!input) {
        this.flash("SSH password cannot be empty.", "warn");

        continue;
      }

      rt.status = "connecting";
      rt.detail = "Testing SSH connection…";

      this.notify();

      const auth: AuthMaterial = { kind: "password", password: input };

      const test = await this.testAuth(rt, auth);

      if (test.code === 0) return auth;

      if (!(await this.confirmRetry(rt, test, "Waiting for SSH password"))) {
        return null;
      }
    }
  }

  private keyUnlocksWithoutPassphrase(identityFile: string): boolean {
    const result = spawnSync("ssh-keygen", ["-y", "-f", identityFile], {
      stdio: "ignore",
    });

    return !result.error && result.status === 0;
  }

  /**
   * Prove a passphrase unlocks the key without ever putting it on the
   * command line (`-P` would expose it via `ps`). The passphrase is fed
   * through a temporary 0600 SSH_ASKPASS helper, same as ssh itself.
   * Returns the helper path on success, null on failure.
   */
  private async keyUnlockWithPassphrase(
    rt: RuntimeDevice,
    passphrase: string,
  ): Promise<string | null> {
    const identityFile = rt.identity.identityFile;

    if (!identityFile) return null;

    const askpassPath = await this.askpass.create(rt.identity.key, passphrase);

    try {
      const result = spawnSync("ssh-keygen", ["-y", "-f", identityFile], {
        stdio: "ignore",
        env: {
          ...process.env,
          SSH_ASKPASS: askpassPath,
          SSH_ASKPASS_REQUIRE: "force",
          DISPLAY: process.env.DISPLAY || "127.0.0.1:0",
        },
      });

      if (result.error || result.status !== 0) {
        await this.askpass.remove(rt.identity.key);
        return null;
      }

      return askpassPath;
    } catch {
      await this.askpass.remove(rt.identity.key);
      return null;
    }
  }

  private async connectWithKey(
    rt: RuntimeDevice,
  ): Promise<AuthMaterial | null> {
    const identityFile = rt.identity.identityFile;

    if (!identityFile) {
      this.flash(`No identityFile configured for ${rt.identity.key}.`, "error");

      return null;
    }

    // Unencrypted key: retry the remote test, no passphrase involved.
    if (this.keyUnlocksWithoutPassphrase(identityFile)) {
      const auth: AuthMaterial = {
        kind: "key",
        identityFile,
        passphrase: null,
        askpassPath: null,
      };

      for (;;) {
        const test = await this.testAuth(rt, auth);

        if (test.code === 0) return auth;

        if (
          !(await this.confirmRetry(rt, test, "Testing key authentication…"))
        ) {
          return null;
        }
      }
    }

    // Encrypted key: prompt for the passphrase, prove it unlocks the
    // key locally, then prove it against the remote server.
    for (;;) {
      rt.detail = "Waiting for key passphrase";

      this.notify();

      const input = await this.requestSecret({
        title: `Connect ${rt.identity.key}`,
        message:
          `Step 1 of 2 - the private key ${identityFile} is encrypted. ` +
          "Enter its passphrase to unlock it. It stays in memory only and " +
          "is verified with a live SSH connection test.",
        submitLabel: "Unlock & test",
      });

      if (input === null) return null;

      if (!input) {
        this.flash("Key passphrase cannot be empty.", "warn");

        continue;
      }

      const askpassPath = await this.keyUnlockWithPassphrase(rt, input);

      if (!askpassPath) {
        this.flash("That passphrase does not unlock the key.", "error");

        continue;
      }

      rt.detail = "Testing SSH connection…";

      this.notify();

      const auth: AuthMaterial = {
        kind: "key",
        identityFile,
        passphrase: input,
        askpassPath,
      };

      const test = await this.testAuth(rt, auth);

      if (test.code === 0) return auth;

      await this.askpass.remove(rt.identity.key);

      if (!(await this.confirmRetry(rt, test, "Waiting for key passphrase"))) {
        return null;
      }
    }
  }

  private async promptSudo(
    rt: RuntimeDevice,
    auth: AuthMaterial,
  ): Promise<{ password: string; warning: boolean } | null> {
    rt.detail = "SSH OK - waiting for sudo password";

    this.notify();

    for (;;) {
      const input = await this.requestSecret({
        title: `Connect ${rt.identity.key}`,
        message:
          `Step 2 of 2 - SSH works. Enter the sudo password for ${deviceLabel(rt.identity)} ` +
          "to verify privileged commands.",
        submitLabel: "Test sudo",
      });

      if (input === null) return null;

      if (!input) {
        this.flash("Sudo password cannot be empty.", "warn");

        continue;
      }

      rt.status = "connecting";
      rt.detail = "Testing sudo…";

      this.notify();

      let sudoTest: ExecutionResult;

      try {
        sudoTest = await executeRemote(rt.identity, auth, input, "true", true);
      } catch {
        sudoTest = { code: 1, stdout: "", stderr: "sudo test failed" };
      }

      if (sudoTest.code === 0) return { password: input, warning: false };

      rt.detail = "Sudo test failed";

      this.notify();

      const anyway = await this.requestConfirm({
        title: "Sudo test failed",
        message:
          "The sudo password was rejected - /sudo-bash will fail on this device. " +
          "Connect anyway?",
        confirmLabel: "Connect anyway",
        cancelLabel: "Abort",
      });

      if (!anyway) return null;

      return { password: input, warning: true };
    }
  }

  disconnectDevice(key: string): boolean {
    const rt = this.runtime.get(key);

    if (!rt || rt.status !== "connected") return false;

    // Revoke approvals and active tokens bound to this device.
    for (const item of [...this.pending]) {
      if (item.deviceKey === key) this.resolvePending(item.id, "deny");
    }

    for (const grant of this.grants) {
      if (
        grant.device.key === key &&
        (grant.status === "active" || grant.status === "pending")
      ) {
        grant.status = "denied";
      }
    }

    rt.auth = null;
    rt.sudoPassword = null;
    rt.sudoWarning = false;

    // Trust decisions belonged to the previous connection. A reconnect
    // must re-approve sudo commands instead of inheriting them.
    this.trustedCommands.delete(key);

    rt.status = "disconnected";
    rt.detail = "";

    void this.askpass.remove(key);

    this.secrets.unregister(key);

    this.transfers.dropDevice(key);

    this.record(
      "warn",
      `${key} disconnected - credentials cleared and tokens revoked`,
    );

    this.notify();

    return true;
  }

  /** Stage a raw HTTP request body for a streaming upload. */
  async stageStream(
    body: AsyncIterable<unknown>,
  ): Promise<{ file: string; bytes: number }> {
    return this.transfers.stageBinary(body);
  }

  async handleStreamUpload(params: {
    key: string;
    path: string;
    stagingFile: string;
    bytes: number;
    sha256?: string;
    privileged: boolean;
  }): Promise<import("./transfer.ts").UploadFinished> {
    const rt = this.runtime.get(params.key);

    if (!rt || rt.status !== "connected" || !rt.auth) {
      throw new TransferError(`Device ${params.key} is not connected.`, 403);
    }

    // Sudo approval for streaming uploads happens in the server layer,
    // before the request body is read.
    return this.transfers.finalizeStreamUpload(
      { device: rt.identity, auth: rt.auth, sudoPassword: rt.sudoPassword },
      params.path,
      params.stagingFile,
      params.privileged,
      params.sha256,
      params.bytes,
    );
  }

  async handleStreamDownload(
    params: { key: string; path: string; offset: number; privileged: boolean },
    res: import("node:http").ServerResponse,
  ): Promise<void> {
    const rt = this.runtime.get(params.key);

    if (!rt || rt.status !== "connected" || !rt.auth) {
      throw new TransferError(`Device ${params.key} is not connected.`, 403);
    }

    await this.transfers.streamDownload(
      { device: rt.identity, auth: rt.auth, sudoPassword: rt.sudoPassword },
      params,
      res,
    );
  }

  async executeOnDevice(
    key: string,
    command: string,
    privileged: boolean,
  ): Promise<ExecutionResult> {
    const rt = this.runtime.get(key);

    if (!rt || rt.status !== "connected" || !rt.auth) {
      throw new Error(`Device ${key} is not connected.`);
    }

    return executeRemote(
      rt.identity,
      rt.auth,
      rt.sudoPassword,
      command,
      privileged,
    );
  }

  // ------------------------------------------------------------
  // File transfer
  // ------------------------------------------------------------

  // ------------------------------------------------------------
  // Settings
  // ------------------------------------------------------------

  updateSettings(patch: Partial<Settings>): void {
    const next: Settings = {
      ...this.settings,
      ...patch,
    };

    if (typeof next.notifications !== "boolean")
      next.notifications = this.settings.notifications;

    if (typeof next.sound !== "boolean") next.sound = this.settings.sound;

    if (typeof next.soundFile !== "string")
      next.soundFile = this.settings.soundFile;

    next.soundFile = next.soundFile.trim();

    this.settings = next;

    try {
      saveSettings(this.settings);

      this.record(
        "info",
        `Settings saved - notifications ${next.notifications ? "on" : "off"}, ` +
          `sound ${next.sound ? "on" : "off"}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";

      this.record("error", `Failed to save settings: ${message}`);

      this.flash(`Failed to save settings: ${message}`, "error");

      this.notify();

      return;
    }

    this.notify();
  }

  previewSound(): void {
    const file = effectiveSoundFile(this.settings);

    const started = playSoundFile(file);

    if (started) {
      this.flash("Playing test sound.", "info");
    } else {
      this.flash(
        "Could not play sound - check the file path and audio player (ffplay/paplay).",
        "error",
      );
    }
  }

  // ------------------------------------------------------------
  // Tokens & approvals
  // ------------------------------------------------------------

  /** Drop dead grants once they are older than the token timeout. */
  private pruneGrants(): void {
    const cutoff = Date.now() - this.tokenTimeoutMs;

    for (let i = this.grants.length - 1; i >= 0; i--) {
      const grant = this.grants[i];

      if (
        (grant.status === "denied" || grant.status === "expired") &&
        grant.createdAt < cutoff
      ) {
        this.grants.splice(i, 1);
      }
    }
  }

  pendingCount(kind?: "token" | "sudo"): number {
    return this.pending.filter((item) => !kind || item.kind === kind).length;
  }

  findGrant(authorization: string): Grant | null {
    this.pruneGrants();

    const supplied = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";

    const a = Buffer.from(supplied);

    for (const grant of this.grants) {
      const b = Buffer.from(grant.token);

      if (a.length === b.length && timingSafeEqual(a, b)) {
        // Idle expiry: an active token that has not been used for the
        // configured window is dead, even between sweep ticks.
        if (
          grant.status === "active" &&
          this.tokenIdleTimeoutMs > 0 &&
          Date.now() - grant.lastUsedAt > this.tokenIdleTimeoutMs
        ) {
          grant.status = "expired";
          this.record(
            "warn",
            `Token expired after ${Math.round(this.tokenIdleTimeoutMs / 60_000)} min idle for ${grant.device.key} - ${grant.summary}`,
          );
          this.notify();
        } else if (grant.status === "active") {
          grant.lastUsedAt = Date.now();
        }
        return grant;
      }
    }

    return null;
  }

  private triggerActionRequired(
    label: string,
    deviceKey: string,
    summary: string,
    intent: string,
  ): void {
    if (this.settings.notifications) {
      notifyDesktop(
        `ai-agent-ssh-proxy: ${label} - ${deviceKey}`,
        `${this.secrets.scrubText(summary)}\n${this.secrets.scrubText(intent)}`,
      );
    }

    if (this.settings.sound) {
      playSoundFile(effectiveSoundFile(this.settings));
    }
  }

  private pushPending(input: {
    kind: "token" | "sudo";
    deviceKey: string;
    summary: string;
    intent: string;
    token: string | null;
    command: string | null;
    expiresAt: number;
    onDecision: (decision: ApprovalDecision) => void;
  }): PendingApproval {
    const id = `approval-${++this.pendingSeq}`;

    const expiresAt = input.expiresAt;

    const timer = setTimeout(
      () => this.resolvePending(id, "expired"),
      Math.max(0, expiresAt - Date.now()),
    );

    const item: PendingApproval = {
      id,
      kind: input.kind,
      deviceKey: input.deviceKey,
      summary: this.secrets.scrubText(input.summary),
      intent: this.secrets.scrubText(input.intent),
      createdAt: Date.now(),
      expiresAt,
      token: input.token,
      // Scrubbed copy for display only. The raw command stays in the
      // requestSudoApproval closure, so trust decisions still match it.
      command: input.command ? this.secrets.scrubText(input.command) : null,
      resolved: false,
      timer,
      onDecision: input.onDecision,
    };

    this.pending.push(item);

    return item;
  }

  private resolvePending(id: string, decision: ApprovalDecision): void {
    const item = this.pending.find((entry) => entry.id === id);

    if (!item || item.resolved) return;

    item.resolved = true;

    clearTimeout(item.timer);

    const index = this.pending.indexOf(item);

    if (index >= 0) this.pending.splice(index, 1);

    item.onDecision(decision);

    this.notify();
  }

  decideApproval(id: string, decision: "allow" | "trust" | "deny"): boolean {
    const item = this.pending.find((entry) => entry.id === id);

    if (!item) return false;

    let effective: ApprovalDecision = decision;

    if (item.kind === "token" && decision === "trust") effective = "allow";

    this.resolvePending(id, effective);

    return true;
  }

  requestTokenGrant(
    device: DeviceIdentity,
    summary: string,
    intent: string,
  ): Grant {
    this.pruneGrants();

    const grant: Grant = {
      token: randomBytes(32).toString("hex"),
      device,
      status: "pending",
      summary: this.secrets.scrubText(summary),
      intent: this.secrets.scrubText(intent),
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
    };

    this.grants.push(grant);

    this.pushPending({
      kind: "token",
      deviceKey: device.key,
      summary,
      intent,
      token: grant.token,
      command: null,
      expiresAt: Date.now() + this.tokenTimeoutMs,
      onDecision: (decision) => {
        if (grant.status !== "pending") return;

        if (decision === "allow") {
          grant.status = "active";
          grant.lastUsedAt = Date.now();

          this.record(
            "success",
            `Token approved for ${device.key} - ${summary}`,
          );
        } else if (decision === "expired") {
          grant.status = "expired";

          this.record(
            "warn",
            `Token request expired for ${device.key} - ${summary}`,
          );
        } else {
          grant.status = "denied";

          this.record(
            "warn",
            `Token request denied for ${device.key} - ${summary}`,
          );
        }
      },
    });

    this.record("warn", `Token requested for ${device.key} - ${summary}`);

    this.triggerActionRequired("Token request", device.key, summary, intent);

    this.notify();

    return grant;
  }

  requestSudoApproval(
    deviceKey: string,
    command: string,
    summary: string,
    intent: string,
  ): Promise<SudoDecision> {
    const trusted = this.trustedCommands.get(deviceKey);

    if (trusted?.has(command)) {
      this.record(
        "info",
        `Trusted command reused on ${deviceKey} - ${summary}`,
      );

      this.notify();

      return Promise.resolve("always");
    }

    if (this.pendingCount("sudo") >= MAX_PENDING_APPROVALS) {
      this.record(
        "warn",
        `Too many pending sudo approvals - denied on ${deviceKey}`,
      );

      return Promise.resolve("deny");
    }

    return new Promise((resolve) => {
      this.pushPending({
        kind: "sudo",
        deviceKey,
        summary,
        intent,
        token: null,
        command,
        expiresAt: Date.now() + this.approvalTimeoutMs,
        onDecision: (decision) => {
          switch (decision) {
            case "allow":
              this.record(
                "success",
                `Approved once on ${deviceKey} - ${summary}`,
              );

              resolve("once");

              break;

            case "trust": {
              let set = this.trustedCommands.get(deviceKey);

              if (!set) {
                set = new Set<string>();

                this.trustedCommands.set(deviceKey, set);
              }

              set.add(command);

              this.record("success", `Trusted on ${deviceKey} - ${summary}`);

              resolve("always");

              break;
            }

            case "expired":
              this.record(
                "warn",
                `Approval timed out on ${deviceKey} - ${summary}`,
              );

              resolve("deny");

              break;

            default:
              this.record("warn", `Denied on ${deviceKey} - ${summary}`);

              resolve("deny");
          }
        },
      });

      this.record(
        "warn",
        `Sudo approval requested on ${deviceKey} - ${summary}`,
      );

      this.triggerActionRequired("Sudo approval", deviceKey, summary, intent);

      this.notify();
    });
  }

  // ------------------------------------------------------------
  // Shutdown
  // ------------------------------------------------------------

  shutdown(): void {
    if (this.idleSweepTimer) {
      clearInterval(this.idleSweepTimer);
      this.idleSweepTimer = null;
    }
    if (this.toastTimer) clearTimeout(this.toastTimer);

    for (const modal of [...this.modals]) {
      const current = this.modals.shift();

      if (current) current.resolve(current.kind === "confirm" ? false : null);
    }

    for (const item of [...this.pending]) {
      this.resolvePending(item.id, "expired");
    }

    void this.askpass.removeAll();

    this.secrets.clear();
    this.transfers.cleanup();
  }
}
