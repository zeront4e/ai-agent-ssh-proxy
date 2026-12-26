import React, { useEffect, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { ProxyStore } from "../store.ts";
import type { ApprovalView, Snapshot } from "../types.ts";
import { formatCountdown, formatTime, safeDisplay } from "../util.ts";
import { CommandReviewModal } from "./CommandReviewModal.tsx";

export function ApprovalsView({
  snapshot,
  store,
  active,
  now,
  columns,
  rows,
  reviewId,
  onReviewIdChange,
}: {
  snapshot: Snapshot;
  store: ProxyStore;
  active: boolean;
  now: number;
  columns: number;
  rows: number;
  reviewId: string | null;
  onReviewIdChange: (id: string | null) => void;
}) {
  const approvals = snapshot.approvals;
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (!approvals.some((a) => a.id === selectedId)) {
      setSelectedId(approvals[0]?.id ?? null);
    }
  }, [approvals, selectedId]);

  const reviewApproval =
    reviewId && approvals.some((a) => a.id === reviewId)
      ? approvals.find((a) => a.id === reviewId) ?? null
      : null;

  useEffect(() => {
    if (reviewId && !reviewApproval) onReviewIdChange(null);
  }, [reviewId, reviewApproval, onReviewIdChange]);

  const selectedIndex = Math.max(
    0,
    approvals.findIndex((a) => a.id === selectedId),
  );
  const selected = approvals[selectedIndex] ?? null;

  useInput(
    (input, key) => {
      if (approvals.length === 0) return;

      if (key.downArrow || input === "j") {
        const next = (selectedIndex + 1) % approvals.length;
        setSelectedId(approvals[next].id);
        return;
      }

      if (key.upArrow || input === "k") {
        const next = (selectedIndex - 1 + approvals.length) % approvals.length;
        setSelectedId(approvals[next].id);
        return;
      }

      if (!selected) return;

      if (input === "c") {
        if (selected.command) {
          onReviewIdChange(selected.id);
        } else {
          store.flash("No command to review for token requests.", "warn");
        }
        return;
      }

      if (input === "a") {
        store.decideApproval(selected.id, "allow");
      } else if (input === "t") {
        if (selected.kind === "sudo") {
          store.decideApproval(selected.id, "trust");
        } else {
          store.flash("Trust only applies to sudo commands.", "warn");
        }
      } else if (input === "d") {
        store.decideApproval(selected.id, "deny");
      }
    },
    { isActive: active && !reviewApproval },
  );

  if (reviewApproval?.command) {
    return (
      <CommandReviewModal
        key={reviewApproval.id}
        approval={reviewApproval}
        columns={columns}
        rows={rows}
        now={now}
        onClose={() => onReviewIdChange(null)}
      />
    );
  }

  if (approvals.length === 0) {
    return (
      <Box
        flexGrow={1}
        flexDirection="column"
        alignItems="center"
        justifyContent="center"
      >
        <Text bold color="green">
          ✓ No pending approvals
        </Text>
        <Text dimColor>
          Token requests and sudo commands from agents will appear here.
        </Text>
      </Box>
    );
  }

  const listWidth = Math.min(48, Math.max(28, Math.floor(columns * 0.4)));

  return (
    <Box flexGrow={1} flexDirection="row" overflow="hidden">
      <Box
        flexDirection="column"
        width={listWidth}
        borderStyle="round"
        borderColor="gray"
        paddingX={1}
        marginRight={1}
        overflow="hidden"
      >
        <Text bold color="gray">
          Pending ({approvals.length})
        </Text>
        {approvals.map((item) => {
          const isSelected = item.id === selectedId;
          const remaining = item.expiresAt - now;

          return (
            <Box key={item.id} flexDirection="column" marginTop={1}>
              <Box>
                <Text color={isSelected ? "cyan" : "gray"}>
                  {isSelected ? "▶ " : "  "}
                </Text>
                <Text bold color={item.kind === "sudo" ? "magenta" : "yellow"}>
                  {item.kind === "token" ? "TOKEN" : "SUDO "}
                </Text>
                <Text dimColor> {safeDisplay(item.deviceKey)}</Text>
              </Box>
              <Box paddingLeft={2}>
                <Text
                  bold={isSelected}
                  color={remaining <= 10_000 ? "red" : undefined}
                  wrap="truncate-end"
                >
                  {safeDisplay(item.summary)}
                </Text>
              </Box>
              <Box paddingLeft={2}>
                <Text dimColor>expires {formatCountdown(remaining)}</Text>
              </Box>
            </Box>
          );
        })}
      </Box>

      {selected ? (
        <ApprovalDetails
          approval={selected}
          now={now}
          remaining={selected.expiresAt - now}
        />
      ) : null}
    </Box>
  );
}

export function ApprovalDetails({
  approval,
  now,
  remaining,
}: {
  approval: ApprovalView;
  now: number;
  remaining: number;
}) {
  const isToken = approval.kind === "token";

  return (
    <Box
      flexGrow={1}
      flexDirection="column"
      borderStyle="round"
      borderColor="cyan"
      paddingX={1}
      overflow="hidden"
    >
      <Box justifyContent="space-between">
        <Text bold color="cyan">
          {isToken ? "TOKEN REQUEST" : "SUDO APPROVAL"}
        </Text>
        <Text dimColor>requested {formatTime(approval.createdAt)}</Text>
      </Box>

      <Box marginTop={1}>
        <Text dimColor>Device </Text>
        <Text bold>{safeDisplay(approval.deviceKey)}</Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>Summary</Text>
        <Text bold color="white">
          {safeDisplay(approval.summary)}
        </Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>Intent</Text>
        <Text color="white">{safeDisplay(approval.intent)}</Text>
      </Box>

      {isToken && approval.token ? (
        <Box flexDirection="column" marginTop={1}>
          <Text dimColor>Token - verify against the agent chat</Text>
          <Text color="yellow">{approval.token}</Text>
        </Box>
      ) : null}

      <Box marginTop={1}>
        <Text dimColor>
          {isToken
            ? "The token only grants access to this device."
            : "Press c to review the full command before deciding."}
        </Text>
      </Box>

      <Box flexGrow={1} />

      <Box marginTop={1} justifyContent="space-between">
        <Text bold color={remaining <= 10_000 ? "red" : "yellow"}>
          Expires in {formatCountdown(remaining)}
        </Text>
        <Text dimColor>{safeDisplay(approval.deviceKey)}</Text>
      </Box>

      <Box marginTop={1}>
        <Text>
          <Text bold color="green">
            [a]
          </Text>{" "}
          {isToken ? "Allow" : "Approve once"}
        </Text>
        {!isToken ? (
          <Text>
            {"   "}
            <Text bold color="magenta">
              [c]
            </Text>{" "}
            View command
          </Text>
        ) : null}
        {!isToken ? (
          <Text>
            {"   "}
            <Text bold color="cyan">
              [t]
            </Text>{" "}
            Trust exact command
          </Text>
        ) : null}
        <Text>
          {"   "}
          <Text bold color="red">
            [d]
          </Text>{" "}
          Deny
        </Text>
      </Box>
    </Box>
  );
}
