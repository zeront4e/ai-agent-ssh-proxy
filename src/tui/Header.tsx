import { Box, Text } from "ink";
import type { Snapshot } from "../types.ts";
import { VIEWS, type ViewId } from "./shared.tsx";

export function Header({
  snapshot,
  apiHost,
  apiPort,
}: {
  snapshot: Snapshot;
  apiHost: string;
  apiPort: number;
}) {
  const connected = snapshot.devices.filter(
    (d) => d.status === "connected",
  ).length;
  const total = snapshot.devices.length;

  return (
    <Box
      borderStyle="round"
      borderColor="cyan"
      paddingX={1}
      height={3}
      flexShrink={0}
      justifyContent="space-between"
    >
      <Box>
        <Text bold color="cyan">
          ai-agent-ssh-proxy
        </Text>
        <Text dimColor> · TUI control surface</Text>
      </Box>
      <Box>
        <Text dimColor>API </Text>
        <Text color="white">
          {apiHost}:{apiPort}
        </Text>
        <Text dimColor> │ </Text>
        <Text color={connected > 0 ? "green" : "gray"}>
          ● {connected}/{total} connected
        </Text>
      </Box>
    </Box>
  );
}

export function TabBar({
  view,
  pendingCount,
}: {
  view: ViewId;
  pendingCount: number;
}) {
  return (
    <Box paddingX={1} flexShrink={0} height={1} overflow="hidden">
      {VIEWS.map((v) => {
        const active = v.id === view;
        const badge =
          v.id === "approvals" && pendingCount > 0 ? ` (${pendingCount})` : "";

        return (
          <Box key={v.id} marginRight={1}>
            <Text
              bold={active}
              color={active ? "black" : "gray"}
              backgroundColor={active ? "cyan" : undefined}
            >
              {` ${v.key} ${v.label}${badge} `}
            </Text>
          </Box>
        );
      })}
      <Box flexGrow={1} />
      <Text dimColor>? help · q quit</Text>
    </Box>
  );
}

export function ActionBanner({ count }: { count: number }) {
  return (
    <Box paddingX={1} flexShrink={0} height={1} overflow="hidden">
      <Text bold color="black" backgroundColor="yellow">
        {` ▲ ACTION REQUIRED - ${count} pending `}
      </Text>
      <Text color="yellow"> press 1 to review</Text>
    </Box>
  );
}
