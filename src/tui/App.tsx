import React, {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { Box, Text, useInput, useWindowSize } from "ink";
import type { ProxyStore } from "../store.ts";
import type { Snapshot } from "../types.ts";
import { ActionBanner, Header, TabBar } from "./Header.tsx";
import { ApprovalsView } from "./ApprovalsView.tsx";
import { DevicesView } from "./DevicesView.tsx";
import { ActivityView } from "./ActivityView.tsx";
import { SettingsView } from "./SettingsView.tsx";
import { HelpView } from "./HelpView.tsx";
import { Modal } from "./Modal.tsx";
import { footerHints, VIEWS, type ViewId } from "./shared.tsx";

export interface AppProps {
  store: ProxyStore;
  apiHost: string;
  apiPort: number;
  onQuit: () => void;
}

function useSnapshot(store: ProxyStore): Snapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

export function App({ store, apiHost, apiPort, onQuit }: AppProps) {
  const snapshot = useSnapshot(store);
  const { columns, rows } = useWindowSize();
  const [view, setView] = useState<ViewId>("devices");
  const [help, setHelp] = useState(false);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const pendingCount = snapshot.approvals.length;

  useEffect(() => {
    if (pendingCount === 0) return;

    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [pendingCount]);

  useEffect(() => {
    setNow(Date.now());
  }, [pendingCount]);

  useInput((input, key) => {
    // The command review modal owns the keyboard while it is open:
    // global keys (q, 1-4, ?, Ctrl+C) must not quit, switch views, or
    // open help underneath it. The modal closes itself on Esc/c/Enter.
    if (snapshot.modal || reviewId) return;

    if (key.ctrl && input === "c") {
      onQuit();
      return;
    }

    if (help) {
      setHelp(false);
      return;
    }

    if (input === "q") {
      onQuit();
      return;
    }

    if (input === "?") {
      setHelp(true);
      return;
    }

    const numeric = VIEWS.find((v) => v.key === input);
    if (numeric) {
      setView(numeric.id);
      return;
    }

    if (key.tab) {
      setView((current) => {
        const index = VIEWS.findIndex((v) => v.id === current);
        const delta = key.shift ? -1 : 1;
        return VIEWS[(index + delta + VIEWS.length) % VIEWS.length].id;
      });
    }
  });

  const active = !snapshot.modal && !help && !reviewId;
  const height = Math.max(10, rows - 1);
  const width = Math.max(40, columns);

  const mainView = useMemo(() => {
    if (help) return <HelpView />;

    switch (view) {
      case "approvals":
        return (
          <ApprovalsView
            snapshot={snapshot}
            store={store}
            active={active}
            now={now}
            columns={columns}
            rows={rows}
            reviewId={reviewId}
            onReviewIdChange={setReviewId}
          />
        );
      case "devices":
        return (
          <DevicesView snapshot={snapshot} store={store} active={active} />
        );
      case "activity":
        return <ActivityView snapshot={snapshot} active={active} rows={rows} />;
      case "settings":
        return (
          <SettingsView snapshot={snapshot} store={store} active={active} />
        );
    }
  }, [help, view, snapshot, store, active, now, columns, rows]);

  return (
    <Box flexDirection="column" width={width} height={height} overflow="hidden">
      <Header snapshot={snapshot} apiHost={apiHost} apiPort={apiPort} />
      <TabBar view={view} pendingCount={pendingCount} />

      {/* The banner needs its own row. On short terminals the TabBar
          pending badge alone is enough and the banner must not crowd
          the menu. */}
      {pendingCount > 0 &&
      view !== "approvals" &&
      !help &&
      !snapshot.modal &&
      rows >= 16 ? (
        <ActionBanner count={pendingCount} />
      ) : null}

      <Box
        flexGrow={1}
        flexDirection="column"
        paddingX={1}
        paddingY={0}
        overflow="hidden"
        minHeight={0}
      >
        {snapshot.modal ? (
          <Modal
            key={snapshot.modal.id}
            modal={snapshot.modal}
            columns={columns}
            onSubmit={(value) => store.respondModal(value)}
          />
        ) : (
          mainView
        )}
      </Box>

      {snapshot.toast ? (
        <Box paddingX={1} flexShrink={0} height={1} overflow="hidden">
          <Text
            bold
            color={
              snapshot.toast.level === "error"
                ? "red"
                : snapshot.toast.level === "warn"
                  ? "yellow"
                  : snapshot.toast.level === "success"
                    ? "green"
                    : "cyan"
            }
          >
            {snapshot.toast.text}
          </Text>
        </Box>
      ) : null}

      <Box
        paddingX={1}
        flexShrink={0}
        height={1}
        justifyContent="space-between"
        overflow="hidden"
      >
        <Text dimColor>{footerHints(view)}</Text>
        {view === "devices" && snapshot.devices[0] ? (
          <Text dimColor> Esc cancels dialogs</Text>
        ) : null}
      </Box>
    </Box>
  );
}
