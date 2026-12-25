import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { SETTINGS_PATH } from "./config.ts";
import type { Settings, SettingsView } from "./types.ts";
import { expandHome } from "./util.ts";

export const DEFAULT_SOUND_FILE = join(
  import.meta.dir,
  "..",
  "assets",
  "notify.wav",
);

export function defaultSettings(): Settings {
  return {
    notifications: true,
    sound: true,
    soundFile: "",
  };
}

export function loadSettings(path = SETTINGS_PATH): Settings {
  const defaults = defaultSettings();

  if (!existsSync(path)) return defaults;

  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<
      string,
      unknown
    >;

    return {
      notifications:
        typeof parsed.notifications === "boolean"
          ? parsed.notifications
          : defaults.notifications,
      sound: typeof parsed.sound === "boolean" ? parsed.sound : defaults.sound,
      soundFile:
        typeof parsed.soundFile === "string" ? parsed.soundFile.trim() : "",
    };
  } catch (error) {
    console.warn(
      `Ignoring invalid settings file ${path}: ${
        error instanceof Error ? error.message : "parse error"
      }`,
    );

    return defaults;
  }
}

export function saveSettings(settings: Settings, path = SETTINGS_PATH): void {
  mkdirSync(dirname(path), { recursive: true });

  const tempPath = `${path}.${process.pid}.tmp`;

  writeFileSync(tempPath, JSON.stringify(settings, null, 2) + "\n", {
    mode: 0o600,
  });
  renameSync(tempPath, path);
}

export function effectiveSoundFile(settings: Settings): string {
  return settings.soundFile
    ? expandHome(settings.soundFile)
    : DEFAULT_SOUND_FILE;
}

export function settingsView(
  settings: Settings,
  availability: {
    notificationsAvailable: boolean;
    audioPlayer: string | null;
  },
): SettingsView {
  return {
    ...settings,
    defaultSoundFile: DEFAULT_SOUND_FILE,
    effectiveSoundFile: effectiveSoundFile(settings),
    notificationsAvailable: availability.notificationsAvailable,
    audioPlayer: availability.audioPlayer,
  };
}
