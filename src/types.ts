export type AuthKind = "password" | "key";

export interface DeviceIdentity {
  key: string;
  name: string | null;
  host: string;
  username: string;
  port: number;
  knownHosts: string;
  auth: AuthKind;
  /** Expanded path to the private key. Only used when auth === "key". */
  identityFile: string | null;
}

/**
 * Credential material held in process memory only, for one connected
 * device. Key mode never stores the private key itself - only the path
 * to it (from config) and, for encrypted keys, the passphrase plus the
 * askpass helper that unlocks the key on demand.
 */
export type AuthMaterial =
  | { kind: "password"; password: string }
  | {
      kind: "key";
      identityFile: string;
      passphrase: string | null;
      askpassPath: string | null;
    };

export interface PublicDevice {
  key: string;
  name: string | null;
  host: string;
  username: string;
  port: number;
  status: "connected";
}

export type TokenStatus = "pending" | "active" | "denied" | "expired";

export type DeviceStatus = "disconnected" | "connecting" | "connected";

export interface DeviceView {
  key: string;
  name: string | null;
  host: string;
  username: string;
  port: number;
  status: DeviceStatus;
  detail: string;
  sudoWarning: boolean;
  auth: AuthKind;
}

export type ActivityLevel = "info" | "success" | "warn" | "error";

export interface ActivityEntry {
  id: number;
  time: number;
  level: ActivityLevel;
  text: string;
}

export interface ApprovalView {
  id: string;
  kind: "token" | "sudo";
  deviceKey: string;
  summary: string;
  intent: string;
  createdAt: number;
  expiresAt: number;
  token: string | null;
  /** Full command to run. Set for sudo approvals only. Null for tokens. */
  command: string | null;
}

export interface Settings {
  notifications: boolean;
  sound: boolean;
  /** Empty string means the bundled default sound. */
  soundFile: string;
}

export interface SettingsView extends Settings {
  defaultSoundFile: string;
  effectiveSoundFile: string;
  notificationsAvailable: boolean;
  audioPlayer: string | null;
}

export interface ModalView {
  id: string;
  kind: "secret" | "confirm" | "input";
  title: string;
  message: string;
  submitLabel?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  initialValue?: string;
  placeholder?: string;
}

export interface ToastView {
  id: number;
  text: string;
  level: ActivityLevel;
}

export interface Snapshot {
  devices: DeviceView[];
  approvals: ApprovalView[];
  activity: ActivityEntry[];
  settings: SettingsView;
  modal: ModalView | null;
  toast: ToastView | null;
}
