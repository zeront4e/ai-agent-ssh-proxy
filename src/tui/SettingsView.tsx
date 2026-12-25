import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import { SETTINGS_PATH } from "../config.ts";
import type { ProxyStore } from "../store.ts";
import type { Snapshot } from "../types.ts";

export function SettingRow({
  selected,
  label,
  value,
  valueColor,
  description,
}: {
  selected: boolean;
  label: string;
  value: string;
  valueColor: string;
  description?: string;
}) {
  return (
    <Box flexDirection="column">
      <Box>
        <Text color={selected ? "cyan" : "gray"}>{selected ? "▶ " : "  "}</Text>
        <Box width={18}>
          <Text bold={selected}>{label}</Text>
        </Box>
        <Text bold color={valueColor}>
          {value}
        </Text>
      </Box>
      {description ? (
        <Box paddingLeft={2}>
          <Text dimColor>{description}</Text>
        </Box>
      ) : null}
    </Box>
  );
}

export function SettingsView({
  snapshot,
  store,
  active,
}: {
  snapshot: Snapshot;
  store: ProxyStore;
  active: boolean;
}) {
  const settings = snapshot.settings;
  const [selected, setSelected] = useState(0);
  const rowCount = 3;

  const openSoundFile = () => {
    void (async () => {
      const result = await store.requestInput({
        title: "Custom notification sound",
        message:
          "Enter the path to an audio file (mp3, wav, ogg, …), or leave empty to use the bundled default chime.",
        initialValue: settings.soundFile,
        placeholder: settings.defaultSoundFile,
        submitLabel: "Save",
      });

      if (result === null) return;
      store.updateSettings({ soundFile: result.trim() });
    })();
  };

  useInput(
    (input, key) => {
      if (key.downArrow || input === "j") {
        setSelected((current) => (current + 1) % rowCount);
        return;
      }

      if (key.upArrow || input === "k") {
        setSelected((current) => (current - 1 + rowCount) % rowCount);
        return;
      }

      if (input === "p") {
        store.previewSound();
        return;
      }

      if (input === "r" && selected === 2) {
        store.updateSettings({ soundFile: "" });
        store.flash("Sound file reset to the bundled default.", "info");
        return;
      }

      if (key.return || input === " ") {
        if (selected === 0) {
          store.updateSettings({ notifications: !settings.notifications });
        } else if (selected === 1) {
          store.updateSettings({ sound: !settings.sound });
        } else {
          openSoundFile();
        }
      }
    },
    { isActive: active },
  );

  const custom = settings.soundFile.length > 0;

  return (
    <Box flexGrow={1} flexDirection="column" overflow="hidden">
      <Box
        borderStyle="round"
        borderColor="gray"
        paddingX={1}
        flexShrink={0}
        flexDirection="column"
      >
        <Text bold color="cyan">
          Settings
        </Text>
        <Text dimColor>
          Saved immediately to {SETTINGS_PATH}. Notifications and sound trigger
          when an agent request needs your decision.
        </Text>

        <Box marginTop={1} flexDirection="column">
          <SettingRow
            selected={selected === 0}
            label="Notifications"
            value={settings.notifications ? "ON" : "OFF"}
            valueColor={settings.notifications ? "green" : "gray"}
            description={
              settings.notificationsAvailable
                ? "Desktop notification via notify-send when an action is required."
                : "notify-send not found - install libnotify-bin to enable desktop notifications."
            }
          />
          <Box marginTop={1}>
            <SettingRow
              selected={selected === 1}
              label="Sound"
              value={settings.sound ? "ON" : "OFF"}
              valueColor={settings.sound ? "green" : "gray"}
              description={
                settings.audioPlayer
                  ? `Plays the custom sound via ${settings.audioPlayer} when an action is required.`
                  : "No audio player found (ffplay, paplay, pw-play, aplay or canberra-gtk-play)."
              }
            />
          </Box>
          <Box marginTop={1}>
            <SettingRow
              selected={selected === 2}
              label="Sound file"
              value={custom ? "CUSTOM" : "BUNDLED"}
              valueColor={custom ? "cyan" : "green"}
              description={settings.effectiveSoundFile}
            />
          </Box>
        </Box>
      </Box>
    </Box>
  );
}
