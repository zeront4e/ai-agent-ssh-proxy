import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import type { ModalView } from "../types.ts";
import { safeDisplay } from "../util.ts";
import { MessageLines } from "./shared.tsx";

export function Modal({
  modal,
  columns,
  onSubmit,
}: {
  modal: ModalView;
  columns: number;
  onSubmit: (value: string | boolean | null) => void;
}) {
  const [value, setValue] = useState(modal.initialValue ?? "");
  const isSecret = modal.kind === "secret";
  const isConfirm = modal.kind === "confirm";

  useInput((input, key) => {
    if (key.ctrl && input.toLowerCase() === "c") {
      onSubmit(isConfirm ? false : null);
      return;
    }

    if (key.escape) {
      onSubmit(isConfirm ? false : null);
      return;
    }

    if (isConfirm) {
      const normalized = input.toLowerCase();

      if (normalized === "y" || key.return) {
        onSubmit(true);
      } else if (normalized === "n") {
        onSubmit(false);
      }
      return;
    }

    if (key.return) {
      onSubmit(value);
      return;
    }

    if (key.backspace || key.delete) {
      setValue((current) => Array.from(current).slice(0, -1).join(""));
      return;
    }

    if (key.ctrl && input.toLowerCase() === "u") {
      setValue("");
      return;
    }

    if (
      key.ctrl ||
      key.meta ||
      key.tab ||
      key.upArrow ||
      key.downArrow ||
      key.leftArrow ||
      key.rightArrow ||
      key.pageUp ||
      key.pageDown ||
      key.home ||
      key.end
    ) {
      return;
    }

    if (!input) return;

    const clean = input
      .replace(/[\r\n]/g, "")
      .replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, "");
    if (clean) setValue((current) => current + clean);
  });

  const width = Math.min(Math.max(36, columns - 8), 78);

  return (
    <Box flexGrow={1} alignItems="center" justifyContent="center">
      <Box
        width={width}
        borderStyle="round"
        borderColor="yellow"
        paddingX={1}
        paddingY={1}
        flexDirection="column"
      >
        <Text bold color="yellow">
          {safeDisplay(modal.title)}
        </Text>
        <Box marginTop={1} flexDirection="column">
          <MessageLines text={modal.message} />
        </Box>

        {isConfirm ? (
          <Box marginTop={1}>
            <Text>
              <Text bold color="green">
                [y]
              </Text>{" "}
              {modal.confirmLabel ?? "Confirm"}
            </Text>
            <Text>
              {"    "}
              <Text bold color="red">
                [n / Esc]
              </Text>{" "}
              {modal.cancelLabel ?? "Cancel"}
            </Text>
          </Box>
        ) : (
          <>
            <Box marginTop={1}>
              <Text color="cyan">› </Text>
              {value.length > 0 ? (
                <Text>
                  {isSecret
                    ? "•".repeat(Math.min(Array.from(value).length, 64))
                    : value}
                </Text>
              ) : (
                <Text dimColor>
                  {isSecret
                    ? "type secret (masked)"
                    : (modal.placeholder ?? "type here…")}
                </Text>
              )}
              <Text color="cyan">█</Text>
            </Box>
            <Box marginTop={1}>
              <Text dimColor>
                Enter {modal.submitLabel ?? "Submit"} · Esc Cancel
                {isSecret ? " · input is masked and memory-only" : ""}
              </Text>
            </Box>
          </>
        )}
      </Box>
    </Box>
  );
}
