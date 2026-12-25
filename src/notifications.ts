import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { extname } from "node:path";

export function findNotificationCommand(): string | null {
  return Bun.which("notify-send");
}

export function notificationsAvailable(): boolean {
  return Boolean(findNotificationCommand());
}

export function notifyDesktop(title: string, body: string): boolean {
  const command = findNotificationCommand();
  if (!command) return false;

  try {
    const child = spawn(
      command,
      ["--app-name=ai-agent-ssh-proxy", "--urgency=critical", title, body],
      { stdio: "ignore" },
    );

    child.on("error", () => {});
    child.unref();

    return true;
  } catch {
    return false;
  }
}

interface PlayerCandidate {
  command: string;
  args: (file: string) => string[];
}

const WAV_PLAYERS: PlayerCandidate[] = [
  { command: "paplay", args: (file) => [file] },
  { command: "pw-play", args: (file) => [file] },
  { command: "aplay", args: (file) => ["-q", file] },
  {
    command: "ffplay",
    args: (file) => ["-nodisp", "-autoexit", "-loglevel", "quiet", file],
  },
];

const GENERIC_PLAYERS: PlayerCandidate[] = [
  {
    command: "ffplay",
    args: (file) => ["-nodisp", "-autoexit", "-loglevel", "quiet", file],
  },
  { command: "pw-play", args: (file) => [file] },
  { command: "canberra-gtk-play", args: (file) => ["-f", file] },
  { command: "paplay", args: (file) => [file] },
];

export function findAudioPlayer(file: string): string | null {
  const candidates =
    extname(file).toLowerCase() === ".wav" ? WAV_PLAYERS : GENERIC_PLAYERS;

  for (const candidate of candidates) {
    if (Bun.which(candidate.command)) return candidate.command;
  }

  return null;
}

export function audioPlayerFor(file: string): string | null {
  return findAudioPlayer(file);
}

export function playSoundFile(file: string): boolean {
  if (!file || !existsSync(file)) return false;

  const extension = extname(file).toLowerCase();

  const candidates = extension === ".wav" ? WAV_PLAYERS : GENERIC_PLAYERS;

  for (const candidate of candidates) {
    if (!Bun.which(candidate.command)) continue;

    try {
      const child = spawn(candidate.command, candidate.args(file), {
        stdio: "ignore",
      });

      child.on("error", () => {});
      child.unref();

      return true;
    } catch {
      // Try the next player.
    }
  }

  return false;
}
