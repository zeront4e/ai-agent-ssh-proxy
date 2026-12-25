#!/usr/bin/env bash
# ai-agent-ssh-proxy installer.
#
# Usage (pick one):
#   git clone https://github.com/zeront4e/ai-agent-ssh-proxy.git && cd ai-agent-ssh-proxy && ./install.sh
#   curl -fsSL https://raw.githubusercontent.com/zeront4e/ai-agent-ssh-proxy/main/install.sh | bash
#
# What it does, in order:
#   1. Installs system packages (openssh-client, sshpass, curl, git).
#   2. Installs Bun if it is missing.
#   3. Gets the code (uses this checkout, or clones it).
#   4. Runs `bun install`.
#   5. Creates ~/.config/ai-agent-ssh-proxy/devices.json from the example (if absent).
#   6. Installs the AI-agent skill to ~/.config/opencode/skills/ai-agent-ssh-proxy.
#   7. Creates a `ai-agent-ssh-proxy` launcher in ~/.local/bin.
#   8. Prints what to do next, including text to paste to your AI agent.
#
# Options:
#   --no-deps    skip system package installation
#   --no-skill   skip installing the AI-agent skill
#   --help       show this help
#
# Environment:
#   AI_AGENT_SSH_PROXY_REPO          git URL to clone (default: https://github.com/zeront4e/ai-agent-ssh-proxy.git)
#   AI_AGENT_SSH_PROXY_INSTALL_DIR   where to clone (default: ~/.local/share/ai-agent-ssh-proxy)
#   XDG_CONFIG_HOME         config base (default: ~/.config)
#
# Safe to re-run: existing devices.json and settings are never overwritten.

set -euo pipefail

REPO_URL="${AI_AGENT_SSH_PROXY_REPO:-https://github.com/zeront4e/ai-agent-ssh-proxy.git}"
INSTALL_DIR="${AI_AGENT_SSH_PROXY_INSTALL_DIR:-$HOME/.local/share/ai-agent-ssh-proxy}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
CONFIG_DIR="$CONFIG_HOME/ai-agent-ssh-proxy"
SKILLS_DIR="$CONFIG_HOME/opencode/skills"
BIN_DIR="$HOME/.local/bin"

INSTALL_DEPS=1
INSTALL_SKILL=1

usage() {
  sed -n '2,/^# Safe to re-run/p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --no-deps) INSTALL_DEPS=0 ;;
    --no-skill) INSTALL_SKILL=0 ;;
    --help | -h) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

if [ -t 1 ]; then
  BOLD=$'\033[1m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RESET=$'\033[0m'
else
  BOLD=""; GREEN=""; YELLOW=""; RESET=""
fi

say()  { printf '%s==>%s %s\n' "$BOLD" "$RESET" "$*"; }
ok()   { printf '%s  ok%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '%s  !!%s %s\n' "$YELLOW" "$RESET" "$*" >&2; }
die()  { printf '%s error:%s %s\n' "$YELLOW" "$RESET" "$*" >&2; exit 1; }

# Run a command with sudo only when needed (not root, sudo available).
with_sudo() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    die "need root or sudo to run: $*"
  fi
}

missing_commands() {
  local missing=()
  for cmd in "$@"; do
    command -v "$cmd" >/dev/null 2>&1 || missing+=("$cmd")
  done
  printf '%s\n' "${missing[@]}"
}

# Required tools: ssh, scp, ssh-keygen (openssh), curl, git.
# sshpass is optional: only password-auth devices need it. It is tried on
# every distro, but a missing sshpass never blocks the install.
install_packages() {
  [ "$INSTALL_DEPS" -eq 1 ] || return 0
  local required="ssh scp ssh-keygen curl git"
  local missing
  missing=$(missing_commands $required) || true
  if [ -z "$missing" ]; then
    if command -v sshpass >/dev/null 2>&1; then
      ok "system tools already present"
    else
      warn "sshpass not found. Password-auth devices need it; key-auth devices do not. Install it with your package manager and re-run, or install it later."
    fi
    return 0
  fi
  say "installing missing system tools: $(echo "$missing" | tr '\n' ' ')"
  if command -v apt-get >/dev/null 2>&1; then
    # Debian / Ubuntu / Mint / Pop!_OS / Kali
    with_sudo apt-get update
    with_sudo apt-get install -y openssh-client curl git
    with_sudo apt-get install -y sshpass || warn "sshpass install failed; key-auth devices still work."
  elif command -v dnf >/dev/null 2>&1; then
    # Fedora / RHEL / CentOS Stream / Rocky Linux / AlmaLinux
    with_sudo dnf install -y openssh-clients curl git
    with_sudo dnf install -y sshpass || warn "sshpass install failed (EPEL may be needed); key-auth devices still work."
  elif command -v pacman >/dev/null 2>&1; then
    # Arch Linux / Manjaro / EndeavourOS / Garuda
    with_sudo pacman -S --needed --noconfirm openssh curl git
    with_sudo pacman -S --needed --noconfirm sshpass || warn "sshpass install failed; key-auth devices still work."
  elif command -v zypper >/dev/null 2>&1; then
    # openSUSE Leap / Tumbleweed
    with_sudo zypper install -y --no-recommends openssh curl git
    with_sudo zypper install -y --no-recommends sshpass || warn "sshpass install failed; key-auth devices still work."
  elif command -v apk >/dev/null 2>&1; then
    # Alpine Linux
    with_sudo apk add --no-cache openssh-client curl git
    with_sudo apk add --no-cache sshpass || warn "sshpass install failed; key-auth devices still work."
  elif command -v brew >/dev/null 2>&1; then
    # macOS (OpenSSH ships with the system)
    brew install git curl
    command -v sshpass >/dev/null 2>&1 || warn "sshpass is optional on macOS: brew tap hishamhm/sshpass && brew install hishamhm/sshpass/sshpass"
  else
    warn "no known package manager (apt/dnf/pacman/zypper/apk/brew); install manually: openssh, curl, git (plus sshpass for password-auth devices)"
  fi
  missing=$(missing_commands $required) || true
  [ -z "$missing" ] || die "still missing after install: $missing"
  command -v sshpass >/dev/null 2>&1 || warn "sshpass not installed: password-auth devices will not work until you install it (key-auth devices are unaffected)."
}

ensure_bun() {
  if command -v bun >/dev/null 2>&1; then
    ok "bun $(bun --version) already installed"
    return 0
  fi
  say "installing Bun"
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
  command -v bun >/dev/null 2>&1 || die "bun install finished but bun is not on PATH. Add ~/.bun/bin to PATH and re-run."
  ok "bun $(bun --version) installed"
}

get_code() {
  local script_dir
  script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  if [ -f "$script_dir/package.json" ] && [ -f "$script_dir/server.ts" ]; then
    INSTALL_DIR="$script_dir"
    ok "using this checkout: $INSTALL_DIR"
    return 0
  fi
  if [ -d "$INSTALL_DIR/.git" ]; then
    say "updating existing install in $INSTALL_DIR"
    git -C "$INSTALL_DIR" pull --ff-only || warn "git pull failed; continuing with the existing checkout"
    return 0
  fi
  say "cloning $REPO_URL into $INSTALL_DIR"
  command -v git >/dev/null 2>&1 || die "git is required to clone. Re-run without --no-deps, or clone manually first."
  mkdir -p "$(dirname "$INSTALL_DIR")"
  git clone "$REPO_URL" "$INSTALL_DIR" || die "clone failed. Check the URL (AI_AGENT_SSH_PROXY_REPO) or clone manually, then run ./install.sh inside the checkout."
}

install_skill() {
  [ "$INSTALL_SKILL" -eq 1 ] || return 0
  local dest="$SKILLS_DIR/ai-agent-ssh-proxy"
  mkdir -p "$SKILLS_DIR"
  if [ -d "$dest" ]; then
    local backup="$dest.bak-$(date +%Y%m%d-%H%M%S)"
    warn "skill already exists at $dest; backing it up to $backup"
    mv "$dest" "$backup"
  fi
  cp -r "$INSTALL_DIR/.opencode/skills/ai-agent-ssh-proxy" "$dest"
  chmod +x "$dest/scripts/ai-agent-ssh-proxy.sh"
  ok "AI-agent skill installed: $dest"
}

setup_config() {
  mkdir -p "$CONFIG_DIR"
  if [ -f "$CONFIG_DIR/devices.json" ]; then
    ok "keeping your existing $CONFIG_DIR/devices.json"
  else
    cp "$INSTALL_DIR/devices.example.json" "$CONFIG_DIR/devices.json"
    chmod 600 "$CONFIG_DIR/devices.json"
    say "created $CONFIG_DIR/devices.json from the example - edit it with your devices"
  fi
  [ -f "$HOME/.ssh/known_hosts" ] || warn "no ~/.ssh/known_hosts yet. Connect to each device manually first and verify the host fingerprint (ai-agent-ssh-proxy refuses unknown hosts)."
}

install_launcher() {
  mkdir -p "$BIN_DIR"
  cat > "$BIN_DIR/ai-agent-ssh-proxy" <<EOF
#!/bin/sh
# ai-agent-ssh-proxy launcher (created by install.sh)
cd "$INSTALL_DIR" && exec bun run start
EOF
  chmod +x "$BIN_DIR/ai-agent-ssh-proxy"
  ok "launcher created: $BIN_DIR/ai-agent-ssh-proxy"
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *) warn "$BIN_DIR is not on your PATH. Add this to your shell profile: export PATH=\"\$HOME/.local/bin:\$PATH\"" ;;
  esac
}

main() {
  say "installing ai-agent-ssh-proxy"
  install_packages
  ensure_bun
  get_code
  say "installing JS dependencies"
  (cd "$INSTALL_DIR" && bun install)
  if ! (cd "$INSTALL_DIR" && bun run typecheck >/dev/null 2>&1); then
    warn "typecheck failed - the install may be broken; see: (cd $INSTALL_DIR && bun run typecheck)"
  fi
  setup_config
  install_skill
  install_launcher

  cat <<EOF

${BOLD}Done.${RESET}

  Start ai-agent-ssh-proxy:        ${BOLD}ai-agent-ssh-proxy${RESET}        (or: cd $INSTALL_DIR && bun run start)
  Config:                 $CONFIG_DIR/devices.json
  AI-agent skill:         $SKILLS_DIR/ai-agent-ssh-proxy/SKILL.md

  Next steps:
  1. Edit $CONFIG_DIR/devices.json with your real devices (host, port, username,
     and "auth": "key" + "identityFile" for key-based devices).
  2. Start ai-agent-ssh-proxy. Press 2, select a device, and press Enter to enter its
     credentials (masked dialog, memory only). Only connected devices appear
     to the API.
  3. Restart your AI agent session if it does not pick the skill up at once.

  ${BOLD}Paste this to your AI agent:${RESET}

    ai-agent-ssh-proxy is installed on this machine. Load the skill at
    $SKILLS_DIR/ai-agent-ssh-proxy/SKILL.md and follow it to control my devices.
    Do not start ai-agent-ssh-proxy yourself - I run it and approve token
    and sudo requests in its TUI. Never ask me for SSH or sudo passwords,
    and never put secrets in summary/intent. The API is local only:
    http://127.0.0.1:8787.

EOF
}

main "$@"
