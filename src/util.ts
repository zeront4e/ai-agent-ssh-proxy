import type { DeviceIdentity } from "./types.ts";

/** Make arbitrary text safe to print in a terminal. */
export function safeDisplay(value: string): string {
  return value.replace(
    /[\x00-\x08\x0B-\x1F\x7F-\x9F]/g,
    (char) => `[0x${char.charCodeAt(0).toString(16)}]`,
  );
}

export function deviceLabel(device: DeviceIdentity): string {
  return `${device.key} (${device.username}@${device.host}:${device.port})`;
}

export function expandHome(path: string): string {
  if (path === "~") return process.env.HOME || "~";

  if (path.startsWith("~/")) {
    return `${process.env.HOME || "~"}/${path.slice(2)}`;
  }

  return path;
}

export function formatCountdown(remainingMs: number): string {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(seconds / 60);

  const rest = seconds % 60;

  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function formatTime(time: number): string {
  const date = new Date(time);

  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}
