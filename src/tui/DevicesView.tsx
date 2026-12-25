import React, { useEffect, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { ProxyStore } from "../store.ts";
import type { DeviceView, Snapshot } from "../types.ts";
import { safeDisplay } from "../util.ts";
import { statusColor, statusText } from "./shared.tsx";

export function DevicesView({
  snapshot,
  store,
  active,
}: {
  snapshot: Snapshot;
  store: ProxyStore;
  active: boolean;
}) {
  const devices = snapshot.devices;
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!devices.some((d) => d.key === selectedKey)) {
      setSelectedKey(devices[0]?.key ?? null);
    }
  }, [devices, selectedKey]);

  const selectedIndex = Math.max(
    0,
    devices.findIndex((d) => d.key === selectedKey),
  );
  const selected = devices[selectedIndex] ?? null;

  const requestDisconnect = (device: DeviceView) => {
    if (device.status !== "connected") return;

    void (async () => {
      const confirmed = await store.requestConfirm({
        title: `Disconnect ${device.key}?`,
        message:
          "Credentials will be cleared from memory and active tokens for this device will be revoked.",
        confirmLabel: "Disconnect",
        cancelLabel: "Cancel",
      });

      if (confirmed) store.disconnectDevice(device.key);
    })();
  };

  useInput(
    (input, key) => {
      if (devices.length === 0) return;

      if (key.downArrow || input === "j") {
        const next = (selectedIndex + 1) % devices.length;
        setSelectedKey(devices[next].key);
        return;
      }

      if (key.upArrow || input === "k") {
        const next = (selectedIndex - 1 + devices.length) % devices.length;
        setSelectedKey(devices[next].key);
        return;
      }

      if (!selected) return;

      if (key.return || input === "c") {
        if (selected.status === "disconnected") {
          void store.connectDevice(selected.key);
        } else if (selected.status === "connected") {
          store.flash(`${selected.key} is already connected.`, "info");
        }
        return;
      }

      if (input === "x") {
        requestDisconnect(selected);
      }
    },
    { isActive: active },
  );

  return (
    <Box flexGrow={1} flexDirection="column" overflow="hidden">
      <Box
        flexDirection="column"
        flexGrow={1}
        borderStyle="round"
        borderColor="gray"
        paddingX={1}
        overflow="hidden"
      >
        <Box flexDirection="row">
          <Box width="27%">
            <Text bold dimColor>
              KEY
            </Text>
          </Box>
          <Box width="23%">
            <Text bold dimColor>
              HOST
            </Text>
          </Box>
          <Box width="18%">
            <Text bold dimColor>
              USER
            </Text>
          </Box>
          <Box width="8%">
            <Text bold dimColor>
              PORT
            </Text>
          </Box>
          <Box width="24%">
            <Text bold dimColor>
              STATUS
            </Text>
          </Box>
        </Box>

        {devices.map((device) => {
          const isSelected = device.key === selectedKey;

          return (
            <Box key={device.key} flexDirection="row">
              <Box width="27%">
                <Text
                  bold={isSelected}
                  color={isSelected ? "cyan" : undefined}
                  wrap="truncate-end"
                >
                  {isSelected ? "▶ " : "  "}
                  {safeDisplay(device.key)}
                </Text>
              </Box>
              <Box width="23%">
                <Text wrap="truncate-end">{safeDisplay(device.host)}</Text>
              </Box>
              <Box width="18%">
                <Text wrap="truncate-end">{safeDisplay(device.username)}</Text>
              </Box>
              <Box width="8%">
                <Text>{device.port}</Text>
              </Box>
              <Box width="24%">
                <Text color={statusColor(device.status)}>
                  {statusText(device.status)}
                </Text>
              </Box>
            </Box>
          );
        })}
      </Box>

      {selected ? (
        <Box
          flexShrink={0}
          marginTop={1}
          borderStyle="round"
          borderColor={selected.status === "connected" ? "green" : "gray"}
          paddingX={1}
          flexDirection="column"
        >
          <Box justifyContent="space-between">
            <Text
              bold
              color={selected.status === "connected" ? "green" : "cyan"}
            >
              {safeDisplay(selected.key)}
            </Text>
            <Text color={statusColor(selected.status)}>
              {selected.status === "connected"
                ? selected.sudoWarning
                  ? "● connected (sudo rejected)"
                  : "● connected"
                : statusText(selected.status)}
            </Text>
          </Box>
          <Text>
            <Text dimColor>Address </Text>
            {safeDisplay(selected.username)}@{safeDisplay(selected.host)}:
            {selected.port}
          </Text>
          <Text>
            <Text dimColor>Detail </Text>
            {selected.detail
              ? safeDisplay(selected.detail)
              : selected.status === "disconnected"
                ? "credentials not loaded"
                : "…"}
          </Text>
          <Text dimColor>
            {selected.status === "connected"
              ? "Press x to disconnect (clears credentials and revokes tokens)."
              : selected.status === "connecting"
                ? "Connection test in progress - follow the dialog."
                : selected.auth === "key"
                  ? "Press Enter or c to unlock the key and run a connection test."
                  : "Press Enter or c to enter credentials and run a connection test."}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}
