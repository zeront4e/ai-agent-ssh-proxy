import { Box, Text } from "ink";
import type { ActivityEntry, DeviceView } from "../types.ts";

export type ViewId = "approvals" | "devices" | "activity" | "settings";

export const VIEWS: Array<{ id: ViewId; label: string; key: string }> = [
  { id: "approvals", label: "Approvals", key: "1" },
  { id: "devices", label: "Devices", key: "2" },
  { id: "activity", label: "Activity", key: "3" },
  { id: "settings", label: "Settings", key: "4" },
];

export function statusColor(status: DeviceView["status"]): string {
  if (status === "connected") return "green";
  if (status === "connecting") return "yellow";
  return "gray";
}

export function statusText(status: DeviceView["status"]): string {
  if (status === "connected") return "● connected";
  if (status === "connecting") return "◐ connecting";
  return "○ disconnected";
}

export function levelColor(level: ActivityEntry["level"]): string {
  switch (level) {
    case "success":
      return "green";
    case "warn":
      return "yellow";
    case "error":
      return "red";
    default:
      return "cyan";
  }
}

export function MessageLines({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <>
      {lines.map((line, index) => (
        <Text key={index}>{line || " "}</Text>
      ))}
    </>
  );
}

export function footerHints(view: ViewId): string {
  switch (view) {
    case "approvals":
      return "↑/↓ select · c view command · a allow once · t trust exact command · d deny";
    case "devices":
      return "↑/↓ select · Enter/c connect · x disconnect · 1–4 switch view";
    case "activity":
      return "j/k scroll · PgUp/PgDn page · g oldest · G latest";
    case "settings":
      return "↑/↓ select · Enter/Space toggle/edit · p test sound · r reset sound (when selected)";
  }
}
