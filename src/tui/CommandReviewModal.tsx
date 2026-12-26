import React, { useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { ApprovalView } from "../types.ts";
import { formatCountdown, safeDisplay } from "../util.ts";

/**
 * Hard-wrap a command to a fixed display width. Wrapping anywhere (not
 * just at spaces) preserves the exact command text when the lines are
 * read top to bottom, and keeps indented scripts and heredocs aligned
 * instead of re-flowing them onto fresh columns.
 */
export function wrapCommandText(text: string, width: number): string[] {
  const safeWidth = Math.max(8, Math.floor(width));
  const lines: string[] = [];

  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\t/g, "    ");

    if (line === "") {
      lines.push("");
      continue;
    }

    for (let i = 0; i < line.length; i += safeWidth) {
      lines.push(line.slice(i, i + safeWidth));
    }
  }

  return lines;
}

export function CommandReviewModal({
  approval,
  columns,
  rows,
  now,
  onClose,
}: {
  approval: ApprovalView;
  columns: number;
  rows: number;
  now: number;
  onClose: () => void;
}) {
  const [scroll, setScroll] = useState(0);

  const width = Math.min(Math.max(40, columns - 6), 110);
  const height = Math.max(12, rows - 6);
  const innerWidth = Math.max(8, width - 4);
  // Fixed rows: border (2) + vertical padding (2) + title (1) + meta
  // margin+2 lines (3) + scroll margin (1) + footer margin+up to 2
  // wrapped lines (3). Reserving two footer rows keeps the sliced
  // viewport from overlapping when the hints wrap on narrow terminals.
  const viewportLines = Math.max(3, height - 12);

  const lines = useMemo(
    () => wrapCommandText(approval.command ?? "", innerWidth),
    [approval.command, innerWidth],
  );
  const maxScroll = Math.max(0, lines.length - viewportLines);
  const clampedScroll = Math.min(scroll, maxScroll);
  const visible = lines.slice(clampedScroll, clampedScroll + viewportLines);

  useInput(
    (input, key) => {
      if (key.ctrl && input.toLowerCase() === "c") {
        onClose();
        return;
      }

      if (key.escape || input === "q" || input === "c" || key.return) {
        onClose();
        return;
      }

      if (key.upArrow || input === "k") {
        setScroll((current) => Math.max(0, current - 1));
        return;
      }

      if (key.downArrow || input === "j") {
        setScroll((current) => Math.min(maxScroll, current + 1));
        return;
      }

      if (key.pageUp || input === "b") {
        setScroll((current) => Math.max(0, current - viewportLines));
        return;
      }

      if (key.pageDown || input === " " || input === "f") {
        setScroll((current) => Math.min(maxScroll, current + viewportLines));
        return;
      }

      if (input === "g" || key.home) {
        setScroll(0);
        return;
      }

      if (input === "G" || key.end) {
        setScroll(maxScroll);
      }
    },
    { isActive: Boolean(approval.command) },
  );

  const first = lines.length === 0 ? 0 : clampedScroll + 1;
  const last = clampedScroll + visible.length;

  return (
    <Box flexGrow={1} alignItems="center" justifyContent="center">
      <Box
        width={width}
        height={height}
        borderStyle="round"
        borderColor="magenta"
        paddingX={1}
        paddingY={1}
        flexDirection="column"
        overflow="hidden"
      >
        <Box justifyContent="space-between">
          <Text bold color="magenta">
            COMMAND REVIEW
          </Text>
          <Text dimColor>
            expires {formatCountdown(approval.expiresAt - now)}
          </Text>
        </Box>

        <Box marginTop={1} flexDirection="column">
          <Box>
            <Text dimColor>Device </Text>
            <Text bold>{safeDisplay(approval.deviceKey)}</Text>
          </Box>
          <Text wrap="truncate-end">
            <Text dimColor>Summary </Text>
            <Text>{safeDisplay(approval.summary)}</Text>
          </Text>
        </Box>

        <Box flexGrow={1} flexDirection="column" marginTop={1} overflow="hidden">
          {visible.map((line, index) => (
            <Text key={clampedScroll + index} wrap="wrap">
              {line || " "}
            </Text>
          ))}
        </Box>

        <Box marginTop={1} justifyContent="space-between">
          <Text dimColor>
            ↑/↓ j/k scroll · PgUp/PgDn page · g top · G bottom · Esc close
          </Text>
          <Text dimColor>
            {first}-{last} / {lines.length} lines
          </Text>
        </Box>
      </Box>
    </Box>
  );
}
