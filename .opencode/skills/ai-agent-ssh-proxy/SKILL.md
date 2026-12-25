---
name: ai-agent-ssh-proxy
description: Remote-control remote devices through the local ai-agent-ssh-proxy HTTP API and TUI: discover connected devices (POST /devices), request a per-device token (POST /token/request, approved by the human in the ai-agent-ssh-proxy TUI), then run commands (POST /bash, POST /sudo-bash, with required concise summary + intent shown in the TUI) or move files (POST /files-stream, POST /files-stream-sudo). Use when the user asks to run commands on a remote device, inspect its state (disk, memory, services, logs, processes), install packages, or move files to/from a device, or mentions ai-agent-ssh-proxy, "the pi", "the remote box", or remote-controlling a device.
---

# ai-agent-ssh-proxy - remote-control devices over HTTP

ai-agent-ssh-proxy is a local HTTP-to-SSH bridge managing 1–N devices with an Ink TUI
control surface. It listens on `http://127.0.0.1:8787` (localhost only).
Devices are listed in a config file (`~/.config/ai-agent-ssh-proxy/devices.json`,
override with `AI_AGENT_SSH_PROXY_CONFIG`) by identity only - **no credentials** (key devices name only the private-key *path*).
Devices start **disconnected**. The human connects them from the TUI's
Devices view, the proxy runs a live connection test, and only **connected**
devices are exposed to the API.

Access model: every command needs a **per-device token**. You request the
token. The human approves or denies it in the ai-agent-ssh-proxy TUI. A token is bound
to exactly one device and is only usable after approval.

Roles: the human runs ai-agent-ssh-proxy and decides in its TUI - device connections
(credentials), token requests, and sudo commands. Notifications and a custom
sound play when an action is required (both can be disabled in Settings). You
discover devices, request tokens, show the token to the user, and drive the
API.

All examples use `scripts/ai-agent-ssh-proxy.sh` (relative to this skill directory),
which wraps curl and prints the raw JSON response plus an `HTTP <code>` line.

## Approval context - mandatory for sudo

Every `/sudo-bash` call MUST include:

- `summary` - a concise, plain-language description of what the operation
  does (max 160 characters), e.g. `"Refresh apt package lists"`.
- `intent` - why it is needed, tied to the user's request (max 400
  characters), e.g. `"Prepare to install nginx for the user's web server"`.

The TUI Approvals view shows only `summary`, `intent`, device, and countdown
for sudo requests - **never the full command**. The full command and technical
details belong in your chat with the user. Before sending a sudo request,
explain the exact command and its impact in chat. Never put credentials or
secrets in `summary`/`intent`. Token requests also accept optional
`summary`/`intent` (recommended) to explain why access is needed.

## Step 1 - Discover connected devices (no token needed)

```sh
scripts/ai-agent-ssh-proxy.sh devices
```

Returns `{"devices": [{key, name, host, username, port, status}, ...]}` -
**connected devices only**. Show the list to the user and ask which device to
control.

- Connection refused → server not running (see "Server not running").
- Empty list, or the device the user wants is missing → the device is not
  connected yet. Ask the user to connect it in the ai-agent-ssh-proxy TUI:

  > "Device `<X>` is not connected. In the ai-agent-ssh-proxy TUI, open the Devices
  > view (press `2`), select `<X>`, press `Enter` (or `c`), and enter the
  > credentials in the masked dialogs (SSH and sudo passwords, or the key
  > passphrase for key-auth devices; the proxy runs a connection test).
  > Tell me when its status shows `● connected`."

  Then re-run `devices`. Do not ask for the passwords yourself and do not
  try to do the connecting for the user - it happens in their TUI.
- `key` is the device address used everywhere: a `name` if the device has
  one, otherwise `username@host:port`.

## Step 2 - Request a token for the chosen device

First tell the user:

> "I am requesting a token for `<device>`. An approval will appear in the
> ai-agent-ssh-proxy TUI - open the Approvals view (press `1`), verify the token shown
> there matches the one I show you, then press `a` (allow) or `d` (deny). If
> notifications/sound are enabled, you will also be alerted."

Then immediately:

```sh
scripts/ai-agent-ssh-proxy.sh token <device> \
  --summary "Access to <device> for <short task>" \
  --intent "Why this device access is needed for the user's request"
```

The response is **immediate**: `HTTP 202` with
`{"token": "<64 hex>", "status": "pending", "device": {...}}`.
The token is NOT usable until the human presses `a` in the TUI.

Now:

1. Show the user the full token.
2. Ask them to open the Approvals view (press `1` in the TUI), verify the
   pending TOKEN REQUEST shows the same summary/intent/token, press `a` only
   if the token matches (`d` otherwise), and confirm back to you.
3. Do not call `/bash` or `/sudo-bash` with the token until the user confirms.

Outcomes:

- `HTTP 404` → device not found or not connected. Re-run step 1.
- `HTTP 400` → malformed request or invalid `summary`/`intent` (missing
  device, wrong types, control characters, or too long).
- The TUI approval times out after 120 s → the token becomes dead
  (`expired`). If the user did not approve in time, request a fresh token.
- Approved tokens expire after 30 minutes without use (any API call with
  the token resets the idle clock). If `check` returns `403 "Token was
  denied or expired"` after a long pause, request a fresh token.
- Before approval, any API call with the token returns
  `HTTP 403 {"error":"Token not approved yet."}` - treat that as "still
  pending": ask the user to confirm, never retry in a loop.

## Step 3 - Verify the token is active

```sh
scripts/ai-agent-ssh-proxy.sh check <token>
```

- `HTTP 200` (`"status":"active"`) → proceed.
- `HTTP 403 "Token not approved yet"` → wait for the user.
- `HTTP 403 "Token was denied or expired"` → request a fresh token (step 2).
- `HTTP 401` → bad token.

## Step 4 - Recon (read-only, before changing anything)

```sh
scripts/ai-agent-ssh-proxy.sh bash <token> "whoami; uname -a; uptime"
scripts/ai-agent-ssh-proxy.sh bash <token> "df -h; free -h; systemctl list-units --state=failed"
```

Responses: `{"device": "<key>", "code": <exit code>, "stdout": "...",
"stderr": "..."}`.

- `HTTP 200` means the command RAN - check `code` for success.
- `code 255` means the SSH layer itself failed (host/port/auth/DNS/host
  key). Ask the user about the device's connection.

To control a second device, repeat steps 2–3 with a new token. One token per
device - never use a token against another device.

## Step 5 - Execute commands

Commands run in a remote login shell (`bash -lc`), so full shell syntax
works: pipes, `&&`, `;`, variables, substitutions. Chain related steps into
ONE command (`apt-get install -y foo && systemctl enable foo`) - every call
pays an SSH handshake.

### Normal commands

```sh
scripts/ai-agent-ssh-proxy.sh bash <token> "<shell command>"
```

### Privileged commands (approval required)

Every NEW sudo command shows a request in the TUI Approvals view. The TUI
shows your `summary` + `intent` + device. It does **not** show the command.
The user presses:

    [a] Approve once
    [t] Trust exact command on this device until restart
    [d] Deny

Protocol:

1. In chat, show the user the exact command and explain its impact and why it
   is needed. Keep `summary` concise and `intent` specific. No secrets.
2. Tell them: "Sending it now - an approval is waiting in the ai-agent-ssh-proxy TUI
   (Approvals view, press `1`): press `a` (once), `t` (trust exact command
   until restart), or `d` (deny)."
3. Immediately run:

   ```sh
   scripts/ai-agent-ssh-proxy.sh sudo <token> \
     --summary "Concise description of the operation" \
     --intent "Why this operation is needed" \
     "<exact sudo command>"
   ```

   This blocks up to 60 s waiting for the decision.
4. `HTTP 400` → missing/invalid `summary` or `intent` (or bad command). Fix
   the fields and resend only if the user still wants the operation; read the
   error field for details.
5. `HTTP 403` → denied or approval timed out. Do not retry until the user
   confirms they are at the TUI.
6. Trusting (`t`) caches the EXACT command string per device until restart -
   repeated calls with the same command string run without a prompt. Keep the
   command string stable and still send `summary`/`intent` (they remain
   required. Cached reuse is logged in the TUI Activity view).

## Step 6 - Move files (stream raw bytes, not `bash` + base64)

Moving a file with `bash` + base64 hits the 16 KB request limit and the 1 MB
output limit. Use the streaming endpoints - the helper sends the file as
the raw request body:

```sh
scripts/ai-agent-ssh-proxy.sh upload-stream <token> <local-file> <remote-path>
scripts/ai-agent-ssh-proxy.sh download-stream <token> <remote-path> <local-file>
```

Two routes, chosen by whether the path needs root:

- `POST /files-stream` - paths the device user can write/read themselves
  (home, `/tmp`, user-owned dirs). **No approval, no `summary`/`intent`.**
- `POST /files-stream-sudo` - paths that need root (e.g. `/etc`, `/usr/local`,
  system-owned trees). Same approval flow as `/sudo-bash`: the human presses
  `a` / `t` / `d` in the TUI, 60 s timeout. Use `--privileged --summary … --intent …`.

Approval for the privileged route happens **before** the request body is
read - `summary`/`intent` go in `X-Summary`/`X-Intent` headers, and a denied
request never consumes the upload. Trusting (`t`) caches the pseudo-command
`files-stream <op> <path>` per device until restart.

Protocol rules the helper follows (if you ever call the API directly):

- Upload: raw bytes as the request body, `X-Remote-Path: <path>`, optional
  `X-Sha256: <hex>` (the helper always sends it). The server stages the
  bytes, verifies the sha256, then transfers with **scp first** (privileged
  uploads land in the device user's incoming dir, then a `sudo` move), and
  falls back to a binary ssh stream. Max file size 512 MB. The response
  reports which transport was used: `{"kind": "upload-finished", ..., "via": "scp" | "ssh"}`.
- Download: JSON body `{ "path": "...", "offset": 0 }`, response is a binary
  stream (`application/octet-stream`). `offset` skips bytes from the start,
  for resuming a partial download.

Typical failure handling:

- `HTTP 400 "sha256 mismatch"` → the staged bytes don't match. Resend the upload.
- `HTTP 403` on `/files-stream-sudo` → denied or timed out. Do not retry until the
  user confirms they are at the TUI.
- `HTTP 409 "destination is a directory"` → `path` points at a directory.
- `HTTP 403 "Device is not connected"` → ask the user to connect it again.

## Limits - design commands around these

- 60 s command timeout: longer jobs are killed. Background them instead:

  ```sh
  scripts/ai-agent-ssh-proxy.sh bash <token> "setsid sh -c '<long task>' >/tmp/job.log 2>&1 & echo started"
  # ... later, poll:
  scripts/ai-agent-ssh-proxy.sh bash <token> "tail -50 /tmp/job.log"
  ```

- 1 MB combined stdout+stderr: beyond that the job is killed. Always bound
  reads (`head`, `tail`, `grep`), or write to a file on the remote and fetch
  slices (`sed -n '100,200p' /tmp/job.log`).
- 16 KB per command string.
- `summary` max 160 chars. `intent` max 400 chars. Whitespace is collapsed.
  Control characters are rejected.
- File transfer (streaming): max 512 MB per file. Transfer timeout is
  60 s + 30 s per MB (max +10 min).
- The API is localhost-only. Tokens and connections live until the proxy
  restarts.

## Troubleshooting

| Symptom | Meaning / action |
|---|---|
| `HTTP 401` | Bad token - request a fresh one (step 2) |
| `HTTP 403 "Token not approved yet"` | User has not pressed `a` in the TUI yet - wait for their confirmation |
| `HTTP 403 "Token was denied or expired"` | Request a fresh token (step 2) |
| `HTTP 403` on `/sudo-bash` | Sudo denied or 60 s approval timeout - is the user at the TUI? |
| `HTTP 400 "Missing \"summary\""` / `"intent"` | Resend `/sudo-bash` with both `--summary` and `--intent` |
| `HTTP 400` on `/token/request` | Missing device or invalid optional `summary`/`intent` |
| `HTTP 400` on `/files-stream` or `/files-stream-sudo` | Bad `X-Remote-Path`, `path`, `offset`, or `sha256` (e.g. sha256 mismatch) - fix and resend |
| `HTTP 409` on `/files-stream` or `/files-stream-sudo` | Destination is a directory - fix the path |
| `HTTP 404` on `/token/request` | Device unknown **or not connected** - ask the user to connect it in the TUI, re-run step 1 |
| `devices` list empty or missing a device | Nothing connected yet - ask the user to connect it in the TUI Devices view |
| `HTTP 400` | Malformed request (bad JSON, bad command, invalid approval fields) |
| `HTTP 403 "Device is not connected"` | Device lost its connection - ask the user to connect it again in the TUI |
| `HTTP 500` | Execution failure - read the `error` field (e.g. "Output limit exceeded") |
| `code: 255` in a 200 body | SSH failed: bad host/port, auth rejected, host key mismatch |
| non-zero `code`, empty `stdout` | Command ran and failed - read `stderr` |
| Connection refused | ai-agent-ssh-proxy not running |
| No desktop notification | `notify-send` missing or Notifications disabled in TUI Settings (`4`) |
| No sound | Sound disabled in TUI Settings or no audio player (`ffplay`, `paplay`, …) |

## Server not running

The user starts it themselves in an interactive terminal (it refuses to run
without a TTY):

    bun run start        # in the ai-agent-ssh-proxy project directory

Startup loads device identities from `~/.config/ai-agent-ssh-proxy/devices.json`
(override with `AI_AGENT_SSH_PROXY_CONFIG`), loads settings from
`~/.config/ai-agent-ssh-proxy/settings.json` (override with `AI_AGENT_SSH_PROXY_SETTINGS`),
starts the API with all devices disconnected, and opens the full-screen TUI:

- `1` Approvals - pending token and sudo approvals (summary + intent only)
- `2` Devices - connect/disconnect devices. Masked credential dialogs (passwords or key passphrase)
- `3` Activity - timestamped approval/connection log
- `4` Settings - toggle notifications and sound, set a custom sound file
- `?` help, `Tab` cycle views, `q` / `Ctrl+C` quit

`devices.example.json` in the project is the config template. Do not create
or edit the config or settings files yourself unless the user explicitly asks.
Never ask for, receive, or type the SSH/sudo passwords - the user enters them
only in the ai-agent-ssh-proxy TUI, and they never touch disk.

## House rules

- One token per device. A token is single-device. Always show the requested
  token to the user and ask them to verify it matches the ai-agent-ssh-proxy TUI
  Approvals view before they approve.
- Always provide concise, accurate `summary` and `intent` for every sudo
  request (required by the API). Put the exact command details in chat, not
  in the TUI fields.
- Credentials live only in the ai-agent-ssh-proxy TUI session and process memory. Never
  ask for them, never write them to any file, never embed them in commands.
- The server runs a SECURE filter: in-memory passwords/passphrases are scrubbed
  (plain, base64, and hex forms) from every API response, so a command that
  prints a secret will return `[REDACTED]`. Never rely on this - never put
  secrets in commands, `summary`/`intent`, or files you upload.
- Move files with `upload`/`download` (the `/files` endpoints), never with
  `bash` + base64 - the command/output limits make it fail for real files.
- Read before write: never change system state before inspecting it.
- Prefer idempotent commands (`systemctl enable`, `mkdir -p`) so retries are
  safe.
- Announce destructive or system-wide commands (`rm -rf`, `apt`,
  `systemctl restart`, network config) to the user before sending them.
- Keep secrets out of any `stdout` you print back.
