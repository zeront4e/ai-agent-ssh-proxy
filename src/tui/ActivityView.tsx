import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import type { Snapshot } from "../types.ts";
import { formatTime, safeDisplay } from "../util.ts";
import { levelColor } from "./shared.tsx";

export function ActivityView({
  snapshot,
  active,
  rows,
}: {
  snapshot: Snapshot;
  active: boolean;
  rows: number;
}) {
  const activity = snapshot.activity;
  const [scroll, setScroll] = useState(0);

  const visible = Math.max(3, rows - 10);
  const maxScroll = Math.max(0, activity.length - visible);
  const clampedScroll = Math.min(scroll, maxScroll);
  const end = activity.length - clampedScroll;
  const start = Math.max(0, end - visible);
  const slice = activity.slice(start, end);

  useInput(
    (input, key) => {
      if (key.upArrow || input === "k") {
        setScroll((current) => Math.max(0, Math.min(maxScroll, current + 1)));
        return;
      }

      if (key.downArrow || input === "j") {
        setScroll((current) => Math.max(0, Math.min(maxScroll, current - 1)));
        return;
      }

      if (key.pageUp) {
        setScroll((current) =>
          Math.max(0, Math.min(maxScroll, current + visible)),
        );
        return;
      }

      if (key.pageDown) {
        setScroll((current) =>
          Math.max(0, Math.min(maxScroll, current - visible)),
        );
        return;
      }

      if (input === "g" || key.home) {
        setScroll(maxScroll);
        return;
      }

      if (input === "G" || key.end) {
        setScroll(0);
      }
    },
    { isActive: active },
  );

  return (
    <Box
      flexGrow={1}
      flexDirection="column"
      borderStyle="round"
      borderColor="gray"
      paddingX={1}
      overflow="hidden"
    >
      <Box justifyContent="space-between">
        <Text bold color="gray">
          Activity ({activity.length})
        </Text>
        <Text dimColor>
          {clampedScroll === 0 ? "latest" : `scrolled up ${clampedScroll}`}
        </Text>
      </Box>

      {slice.length === 0 ? (
        <Box marginTop={1}>
          <Text dimColor>No activity yet.</Text>
        </Box>
      ) : (
        slice.map((entry) => (
          <Text key={entry.id} wrap="truncate-end">
            <Text dimColor>{formatTime(entry.time)} </Text>
            <Text color={levelColor(entry.level)}>● </Text>
            <Text>{safeDisplay(entry.text)}</Text>
          </Text>
        ))
      )}
    </Box>
  );
}
