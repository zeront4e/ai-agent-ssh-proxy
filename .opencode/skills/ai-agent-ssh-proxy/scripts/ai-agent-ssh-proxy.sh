#!/usr/bin/env bash
# Helper for the ai-agent-ssh-proxy API (see ../SKILL.md).
#
# Usage:
#   ai-agent-ssh-proxy.sh devices
#   ai-agent-ssh-proxy.sh token <device> [--summary "<text>"] [--intent "<text>"]
#   ai-agent-ssh-proxy.sh check <token>
#   ai-agent-ssh-proxy.sh bash <token> "<remote command>"
#   ai-agent-ssh-proxy.sh sudo <token> --summary "<text>" --intent "<text>" "<remote command>"
#   ai-agent-ssh-proxy.sh upload-stream <token> <local-file> <remote-path> [--privileged] [--summary "<text>"] [--intent "<text>"]
#   ai-agent-ssh-proxy.sh download-stream <token> <remote-path> <local-file> [--privileged] [--summary "<text>"] [--intent "<text>"]
#
# `--summary` and `--intent` are REQUIRED for sudo (the TUI shows them to the
# human instead of the full command, which stays in the agent chat). They are
# optional for token requests.
#
# upload-stream/download-stream send raw bytes over HTTP
# (/files-stream or /files-stream-sudo). `--privileged` uses
# /files-stream-sudo and therefore requires --summary and --intent;
# approval happens before the request body is read. Uploads always send
# a sha256 that the server verifies before transferring.
#
# Prints the raw JSON response on stdout and an "HTTP <code>" line after it.
# Exits 0 when the HTTP call completed (even if the remote command exited
# non-zero or the request was denied). Non-zero only on usage errors or
# transport failures (connection refused, timeout, ...).
#
# Environment:
#   AI_AGENT_SSH_PROXY_BASE      API base URL (default http://127.0.0.1:8787)
#   AI_AGENT_SSH_PROXY_MAX_TIME  curl max time in seconds (default 90)

set -euo pipefail

BASE="${AI_AGENT_SSH_PROXY_BASE:-http://127.0.0.1:8787}"
MAX_TIME="${AI_AGENT_SSH_PROXY_MAX_TIME:-90}"

usage() {
  cat <<'EOF'
usage:
  ai-agent-ssh-proxy.sh devices
  ai-agent-ssh-proxy.sh token <device> [--summary "<text>"] [--intent "<text>"]
  ai-agent-ssh-proxy.sh check <token>
  ai-agent-ssh-proxy.sh bash <token> "<remote command>"
  ai-agent-ssh-proxy.sh sudo <token> --summary "<text>" --intent "<text>" "<remote command>"
  ai-agent-ssh-proxy.sh upload-stream <token> <local-file> <remote-path> [--privileged] [--summary "<text>"] [--intent "<text>"]
  ai-agent-ssh-proxy.sh download-stream <token> <remote-path> <local-file> [--privileged] [--summary "<text>"] [--intent "<text>"]

--summary    concise plain-language description of the operation (shown in TUI)
--intent     why the operation is needed (shown in TUI; full command stays in chat)
--privileged use /files-stream-sudo instead of /files-stream (paths needing root)
EOF
  exit 2
}

token_body() {
  bun -e '
    const [device, summary, intent] = process.argv.slice(1);
    const body = { device };
    if (summary) body.summary = summary;
    if (intent) body.intent = intent;
    console.log(JSON.stringify(body));
  ' "$1" "$2" "$3"
}

sudo_body() {
  bun -e '
    const [command, summary, intent] = process.argv.slice(1);
    console.log(JSON.stringify({ command, summary, intent }));
  ' "$1" "$2" "$3"
}

# Binary HTTP streaming over /files-stream or /files-stream-sudo. Args:
#   BASE TOKEN OP(upload|download) PRIVILEGED(0|1) LOCAL REMOTE SUMMARY INTENT
run_stream() {
  local base="$1" token="$2" op="$3" priv="$4" local="$5" remote="$6" summary="$7" intent="$8"
  local endpoint="/files-stream"
  [ "$priv" = "1" ] && endpoint="/files-stream-sudo"
  local -a args=(-sS --max-time "$MAX_TIME" -X POST -H "Authorization: Bearer $token")
  if [ "$priv" = "1" ]; then
    args+=(-H "X-Summary: $summary" -H "X-Intent: $intent")
  fi
  if [ "$op" = "upload" ]; then
    [ -f "$local" ] || { echo "cannot read local file: $local" >&2; return 1; }
    args+=(-H "X-Remote-Path: $remote" --data-binary @"$local")
    if command -v sha256sum >/dev/null 2>&1; then
      args+=(-H "X-Sha256: $(sha256sum "$local" | cut -d' ' -f1)")
    elif command -v shasum >/dev/null 2>&1; then
      args+=(-H "X-Sha256: $(shasum -a 256 "$local" | cut -d' ' -f1)")
    fi
    curl "${args[@]}" -o - -w '\nHTTP %{http_code}\n' "$base$endpoint"
  else
    local body
    body="$(bun -e 'console.log(JSON.stringify({ path: process.argv[1], offset: 0 }))' "$remote")"
    curl "${args[@]}" -H 'Content-Type: application/json' -d "$body" \
      -o "$local" -w '\nHTTP %{http_code}\n' "$base$endpoint"
  fi
}

MODE="${1:-}"
shift || usage

case "$MODE" in
  devices)
    # Public: no token needed. Returns connected devices only:
    # {"devices":[{key,name,host,username,port,status}]}
    curl -sS --max-time "$MAX_TIME" -o - -w '\nHTTP %{http_code}\n' \
      -X POST "$BASE/devices"
    ;;

  token)
    DEVICE=""
    SUMMARY=""
    INTENT=""

    while [ $# -gt 0 ]; do
      case "$1" in
        --summary)
          [ $# -ge 2 ] || usage
          SUMMARY="$2"
          shift 2
          ;;
        --intent)
          [ $# -ge 2 ] || usage
          INTENT="$2"
          shift 2
          ;;
        --summary=*)
          SUMMARY="${1#*=}"
          shift
          ;;
        --intent=*)
          INTENT="${1#*=}"
          shift
          ;;
        -*)
          usage
          ;;
        *)
          [ -z "$DEVICE" ] || usage
          DEVICE="$1"
          shift
          ;;
      esac
    done

    [ -n "$DEVICE" ] || usage
    BODY="$(token_body "$DEVICE" "$SUMMARY" "$INTENT")"

    # The response is immediate (HTTP 202, status pending). The human
    # approves or denies in the ai-agent-ssh-proxy TUI; this call does not wait.
    curl -sS --max-time 30 -o - -w '\nHTTP %{http_code}\n' \
      -X POST "$BASE/token/request" \
      -H "Content-Type: application/json" \
      --data "$BODY"
    ;;

  check)
    TOKEN="${1:?usage: ai-agent-ssh-proxy.sh check <token>}"
    # 200 = active, 403 = pending or dead, 401 = bad token.
    curl -sS --max-time "$MAX_TIME" -o - -w '\nHTTP %{http_code}\n' \
      -X POST "$BASE/ping" \
      -H "Authorization: Bearer $TOKEN"
    ;;

  bash)
    TOKEN="${1:-}"
    COMMAND="${2:-}"
    [ -n "$TOKEN" ] && [ -n "$COMMAND" ] || usage

    BODY="$(bun -e 'console.log(JSON.stringify({ command: process.argv[1] }))' "$COMMAND")"

    curl -sS --max-time "$MAX_TIME" -o - -w '\nHTTP %{http_code}\n' \
      -X POST "$BASE/bash" \
      -H "Authorization: Bearer $TOKEN" \
      -H "Content-Type: application/json" \
      --data "$BODY"
    ;;

  sudo)
    TOKEN="${1:-}"
    [ -n "$TOKEN" ] || usage
    shift

    COMMAND=""
    SUMMARY=""
    INTENT=""

    while [ $# -gt 0 ]; do
      case "$1" in
        --summary)
          [ $# -ge 2 ] || usage
          SUMMARY="$2"
          shift 2
          ;;
        --intent)
          [ $# -ge 2 ] || usage
          INTENT="$2"
          shift 2
          ;;
        --summary=*)
          SUMMARY="${1#*=}"
          shift
          ;;
        --intent=*)
          INTENT="${1#*=}"
          shift
          ;;
        -*)
          usage
          ;;
        *)
          [ -z "$COMMAND" ] || usage
          COMMAND="$1"
          shift
          ;;
      esac
    done

    if [ -z "$SUMMARY" ] || [ -z "$INTENT" ]; then
      echo "sudo requires --summary and --intent." >&2
      usage
    fi
    [ -n "$COMMAND" ] || usage

    BODY="$(sudo_body "$COMMAND" "$SUMMARY" "$INTENT")"

    # Blocks until the human approves/trusts/denies in the TUI or the
    # approval timeout expires.
    curl -sS --max-time "$MAX_TIME" -o - -w '\nHTTP %{http_code}\n' \
      -X POST "$BASE/sudo-bash" \
      -H "Authorization: Bearer $TOKEN" \
      -H "Content-Type: application/json" \
      --data "$BODY"
    ;;

  upload-stream | download-stream)
    TOKEN="${1:-}"
    [ -n "$TOKEN" ] || usage
    shift

    FIRST=""
    SECOND=""
    PRIV=""
    SUMMARY=""
    INTENT=""

    while [ $# -gt 0 ]; do
      case "$1" in
        --privileged)
          PRIV=1
          shift
          ;;
        --summary)
          [ $# -ge 2 ] || usage
          SUMMARY="$2"
          shift 2
          ;;
        --intent)
          [ $# -ge 2 ] || usage
          INTENT="$2"
          shift 2
          ;;
        --summary=*)
          SUMMARY="${1#*=}"
          shift
          ;;
        --intent=*)
          INTENT="${1#*=}"
          shift
          ;;
        -*)
          usage
          ;;
        *)
          if [ -z "$FIRST" ]; then
            FIRST="$1"
          elif [ -z "$SECOND" ]; then
            SECOND="$1"
          else
            usage
          fi
          shift
          ;;
      esac
    done

    [ -n "$FIRST" ] && [ -n "$SECOND" ] || usage

    if [ -n "$PRIV" ] && { [ -z "$SUMMARY" ] || [ -z "$INTENT" ]; }; then
      echo "$MODE --privileged requires --summary and --intent." >&2
      usage
    fi

    if [ "$MODE" = "upload-stream" ]; then
      run_stream "$BASE" "$TOKEN" upload "${PRIV:-0}" "$FIRST" "$SECOND" "$SUMMARY" "$INTENT"
    else
      run_stream "$BASE" "$TOKEN" download "${PRIV:-0}" "$SECOND" "$FIRST" "$SUMMARY" "$INTENT"
    fi
    ;;

  *)
    usage
    ;;
esac
