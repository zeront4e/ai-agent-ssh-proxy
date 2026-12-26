# ai-agent-ssh-proxy

A local HTTP-to-SSH proxy powered by Bun with an Ink TUI control surface. It
hosts 1–N concurrent SSH connections to the devices listed in a config file
and exposes them over a localhost-only HTTP API with per-device,
human-approved tokens.

Credentials never live in the config file. Devices start **disconnected**.
You enter their credentials in the ai-agent-ssh-proxy TUI, the proxy verifies them with
a live connection test, and only **connected** devices are exposed to the API.

## Where it runs

ai-agent-ssh-proxy is not a local-only tool. It runs wherever a human sits
in front of the TUI - on their laptop, or on a remote machine (a NAS, a
homelab box, a cloud VM). The only requirement is that the human controls
the TUI, because every connection, token, and sudo command needs their
approval there. The API binds to `127.0.0.1` by default, so only processes
on that same machine can call it. If the proxy runs on a remote machine,
the agent reaches it through whatever tunnel or network path you already
use to reach that machine.

You can put it behind a reverse proxy if you want, but then you own the
security of that hop: terminate TLS and authenticate in front of the
proxy, because the HTTP API itself has no TLS or login (its protection is
loopback binding plus human approval).

It is plain HTTP on purpose, not MCP. File transfers stream raw bytes over
HTTP (see "Upload a file as sudo" / streaming below), so an agent just
calls one endpoint with a file body. With MCP the agent would have to
chunk and base64 files itself and manage session state, for no gain.

## Screenshots

The flow: start ai-agent-ssh-proxy, connect devices in the Devices view,
then an agent requests a token (and later sudo commands) over the local
HTTP API. Every request waits in the Approvals view for a human decision.
Decisions land in the Activity log. Click any image to open the
full-size version in a new tab. Screenshots use dummy data only
(fictional devices, no real credentials or tokens).

### Devices

The connection control surface. Every configured device starts
disconnected. Press `Enter` (or `c`) to enter credentials in a masked
dialog and run a live SSH and sudo test. Only connected devices appear
in the API. Press `x` to disconnect and clear credentials and tokens.

<a href="static/screenshots/devices.png" target="_blank"><img src="static/screenshots/devices.png" alt="Devices view listing three disconnected devices" width="800"></a>

### Approvals

The human gate. Pending token requests and sudo approvals arrive here
with the agent-provided summary and intent, the device, and a countdown.
Press `c` on a sudo approval to view the full command in a scrollable
review modal, then press `a` to allow once, `t` to trust the exact sudo
command until restart, or `d` to deny. Nothing runs until a human
decides.

<a href="static/screenshots/approvals.png" target="_blank"><img src="static/screenshots/approvals.png" alt="Approvals view with a pending token request and a pending sudo approval, selected for review" width="800"></a>

Pressing `c` on a sudo approval opens the command-review modal, where the
full command is shown and can be scrolled before deciding:

<a href="static/screenshots/command-review.png" target="_blank"><img src="static/screenshots/command-review.png" alt="Command-review modal showing the full sudo command for demo02, scrollable, with a line counter" width="800"></a>

### Activity

A timestamped, in-memory log of the whole session: token requests and
decisions, sudo approvals, connections, and disconnections. It never
contains credentials, and it is gone on restart.

<a href="static/screenshots/activity.png" target="_blank"><img src="static/screenshots/activity.png" alt="Activity view logging token and sudo approval requests" width="800"></a>

### Settings

Toggles for the action-required alerts: desktop notifications and sound,
plus the sound file to play. Settings save immediately to
`~/.config/ai-agent-ssh-proxy/settings.json`. The pending-actions banner
in the other views stays regardless.

<a href="static/screenshots/settings.png" target="_blank"><img src="static/screenshots/settings.png" alt="Settings view for notifications, sound, and sound file" width="800"></a>

## Install

One command. It installs system tools and Bun if missing, runs
`bun install`, creates `~/.config/ai-agent-ssh-proxy/devices.json` from the example,
installs the AI-agent skill, and puts a `ai-agent-ssh-proxy` launcher in
`~/.local/bin`. Safe to re-run. Your config is never overwritten.

    curl -fsSL https://raw.githubusercontent.com/zeront4e/ai-agent-ssh-proxy/main/install.sh | bash

Or from a clone:

    git clone https://github.com/zeront4e/ai-agent-ssh-proxy.git
    cd ai-agent-ssh-proxy
    ./install.sh

Then edit `~/.config/ai-agent-ssh-proxy/devices.json` with your devices and start it:

    ai-agent-ssh-proxy

The installer prints where the skill lives
(`~/.config/opencode/skills/ai-agent-ssh-proxy/SKILL.md`) and a ready-to-paste
prompt for your AI agent. Paste it, restart the agent session if needed,
and the agent will drive the API while you approve tokens and sudo
requests in the TUI.

### Manual install

Requirements: Bun, OpenSSH client (`ssh`, `ssh-keygen`), sshpass (only
for `"auth": "password"` devices), and an interactive terminal (TTY).
Optional: `notify-send` (libnotify) and an audio player (`ffplay`,
`paplay`, `pw-play`, `aplay`, or `canberra-gtk-play`) for the
action-required sound.

Ubuntu/Debian example: `sudo apt install openssh-client sshpass`
then `bun install` in the checkout.

## Device config

The config lists device IDENTITIES only (no credentials):
`~/.config/ai-agent-ssh-proxy/devices.json` (override the path with the
`AI_AGENT_SSH_PROXY_CONFIG` environment variable). Start from the example:

    mkdir -p ~/.config/ai-agent-ssh-proxy
    cp devices.example.json ~/.config/ai-agent-ssh-proxy/devices.json

    {
      "devices": [
        {
          "name": "pi01",
          "host": "192.0.2.10",
          "port": 22,
          "username": "pi"
        },
        {
          "name": "keybox",
          "host": "203.0.113.30",
          "port": 22,
          "username": "user",
          "auth": "key",
          "identityFile": "~/.ssh/id_ed25519"
        }
      ]
    }

Fields per device:

- `host`, `port`, `username` - **required**. They also identify the device.
- `name` - optional alias. Without it, the device is addressed as
  `username@host:port` (e.g. `pi@192.0.2.10:22`). Names must be unique.
- `knownHosts` - optional, defaults to `~/.ssh/known_hosts` (the default
  ssh dir). The file must exist. Connect manually and verify the host
  fingerprint first.
- `auth` - optional, `"password"` (default) or `"key"`. Key devices use
  public-key authentication only (`BatchMode`, `IdentitiesOnly` - no
  password fallback). See "Key authentication" below.
- `identityFile` - required when `auth` is `"key"`: path to the private
  key (only the path lives in the config. The key itself is never
  copied or read by the proxy).
- `sshPassword` / `sudoPassword` / `keyPassphrase` in the config are
  **ignored** (with a warning) - credentials are entered in the TUI.

## Start

    bun run start

This opens a full-screen TUI (alternate screen buffer). All devices start
**disconnected**.

### TUI views

Use `1`–`4` or `Tab` to switch views, `?` for help, and `q` / `Ctrl+C` to
quit.

**1 - Approvals**  
Pending token requests and sudo approvals from agents. Each card shows the
agent-provided **summary**, **intent**, device, and countdown. Full command
details stay in the agent chat - the TUI intentionally does not display sudo
commands.

- `a` - allow the token / approve the sudo command once
- `t` - trust the exact sudo command on this device until restart
- `d` - deny

Multiple approvals can be pending at once. Approvals time out after 60 s
(sudo) or 120 s (token) and are denied/expired. Trusted commands are stored
per device and exact command string in memory only.

**2 - Devices**  
Lists all configured devices and their status (`disconnected`, `connecting`,
`connected`). Select a device and:

- `Enter` / `c` - connect. For password devices a masked dialog asks for the
  **SSH** password and runs a live SSH test (`true` over ssh). For key
  devices, see "Key authentication" below. On success a second masked
  dialog asks for the **sudo** password and tests sudo (`sudo ... true`).
  Failures offer retry/cancel (or connect anyway with a sudo warning).
- `x` - disconnect the selected device: clears its credentials from memory,
  removes any key-unlock helper, and revokes its tokens.

Credentials are held in process memory only and never written to disk or
logs.

### Key authentication

Key devices authenticate with a public key. The remote server confirms
you own it by challenging the private key, which never leaves this
machine. Unencrypted keys connect with no prompt. For an **encrypted**
key, the TUI asks for the passphrase once (masked, memory only): it is
first verified locally with `ssh-keygen -y`, then proved against the
remote server with a live test. While connected, the passphrase unlocks
the key on demand through a temporary `SSH_ASKPASS` helper (`0600` file
in a `0700` temp dir, deleted on disconnect/shutdown). The sudo step is
unchanged - sudo still uses its own password over stdin. `sshpass` is
not needed for key-only setups.

**3 - Activity**  
Timestamped log of token requests, approval decisions, connections, and
disconnections. Use `j`/`k`, `PgUp`/`PgDn`, `g` (oldest), `G` (latest).

**4 - Settings**  
Settings are saved immediately to `~/.config/ai-agent-ssh-proxy/settings.json`
(override with `AI_AGENT_SSH_PROXY_SETTINGS`):

    {
      "notifications": true,
      "sound": true,
      "soundFile": ""
    }

- **Notifications** - when an approval is requested and notifications are
  enabled, a desktop notification is sent via `notify-send` with the summary
  and intent.
- **Sound** - when an approval is requested and sound is enabled, the custom
  sound plays through the first available supported player.
- **Sound file** - empty uses the bundled default chime
  (`assets/notify.wav`, converted from
  https://cdn.freesound.org/previews/235/235911_2391840-lq.mp3). Enter any
  custom path (e.g. `~/sounds/alert.mp3`) or press `r` on the row to reset.
- `p` plays a test sound.

Both notifications and sound can be toggled off independently. The TUI
always shows a pending-actions badge and banner.

## API

Base URL: `http://127.0.0.1:8787` (localhost only). All routes are POST.

### List devices (public)

POST /devices

Lists **connected devices only**:

    {
      "devices": [
        { "key": "pi01", "name": "pi01", "host": "192.0.2.10", "username": "pi", "port": 22, "status": "connected" }
      ]
    }

Agent example:

    scripts/ai-agent-ssh-proxy.sh devices

No token needed. An empty list means nothing is connected yet - ask the
human to connect a device in the TUI first.

### Request a token (public, approved in the TUI)

POST /token/request

    {
      "device": "pi01",
      "summary": "Access to pi01 for disk check",
      "intent": "Inspect free disk space for the user's request"
    }

`summary` (max 160 chars) and `intent` (max 400 chars) are optional here but
recommended - they are shown in the TUI Approvals view. Whitespace is
collapsed. Control characters and overlong values return `400`.

The response is immediate. The human decides in the TUI Approvals view:

    202 { "token": "<64 hex>", "status": "pending", "device": { ... } }

The TUI shows the device, summary, intent, the full token, and
Allow/Deny (`a`/`d`).

- `a` → the token becomes active.
- `d`, or the 120 s timeout → the token is dead (`denied` / `expired`).
- Unknown or **disconnected** device → `404`.

A token is bound to exactly one device. Before activation every call with
the token returns `403 "Token not approved yet."`. Tokens live in memory
until the proxy restarts (or the device disconnects, which revokes them),
and they also expire if the agent has not used them for a while - 30
minutes by default. Any API call with the token counts as use and resets
the idle clock. Configure with `AI_AGENT_SSH_PROXY_TOKEN_IDLE_MINUTES`
(whole minutes. `0` disables idle expiry).

Agent example - request, show the token to the human, wait for their
`a` press, then confirm it is active before doing anything:

    scripts/ai-agent-ssh-proxy.sh token pi01 \
      --summary "Access to pi01 for disk check" \
      --intent "Inspect free disk space for the user's request"
    scripts/ai-agent-ssh-proxy.sh check <token>   # 200 once approved

### Execute a command (token required)

POST /bash

    Authorization: Bearer <token>

    { "command": "uptime" }

    { "device": "pi01", "code": 0, "stdout": "...", "stderr": "..." }

`code` is the remote exit code. `255` means the SSH layer failed
(connection, auth, DNS, host key), not the command.

Agent example (read-only recon first, then the actual work):

    scripts/ai-agent-ssh-proxy.sh bash <token> "whoami; uname -a; uptime"
    scripts/ai-agent-ssh-proxy.sh bash <token> "df -h; free -h"

### Execute a sudo command (token + approval)

POST /sudo-bash

    Authorization: Bearer <token>

    {
      "command": "apt-get update",
      "summary": "Refresh package lists",
      "intent": "Prepare to install nginx for the user's web service"
    }

`summary` and `intent` are **required** for `/sudo-bash` (same validation as
above). Missing/invalid fields return `400`. The TUI shows only the summary,
intent, device, and countdown - the full command stays in the agent chat.

Decision keys in the TUI Approvals view:

- `a`: Approve once
- `t`: Trust exact command on this device until restart
- `d`: Deny

Approvals time out after 60 seconds and are denied. Trusting caches the exact
command string per device in memory. Repeated calls with that exact command
skip the prompt (summary/intent are still required in the request).

Agent example - explain the exact command in chat first, then send it:

    scripts/ai-agent-ssh-proxy.sh sudo <token> \
      --summary "Refresh package lists" \
      --intent "Prepare to install nginx for the user's web service" \
      "apt-get update"

### Upload a file (token required)

POST /files-stream

    Authorization: Bearer <token>

For paths the device user can write themselves (home, `/tmp`, user-owned
dirs). No approval and no `summary`/`intent` - a token is enough.

Send the file as the raw request body (`X-Remote-Path: <path>`, optional
`X-Sha256: <hex>`). The server stages it and transfers it with `scp -O`
first, falling back to a binary ssh stream. Max file size: 512 MB.

    curl -X POST http://127.0.0.1:8787/files-stream \
      -H "Authorization: Bearer <token>" \
      -H "X-Remote-Path: ~/data.bin" \
      --data-binary @data.bin

    -> { "kind": "upload-finished", "bytes": ..., "via": "scp" | "ssh" }

Agent example:

    scripts/ai-agent-ssh-proxy.sh upload-stream <token> ./data.bin ~/data.bin

### Upload a file as sudo (token + approval)

POST /files-stream-sudo

    Authorization: Bearer <token>

For paths that need root (e.g. `/etc`, `/usr/local`, system-owned trees).
The request carries `X-Summary` and `X-Intent` headers, and approval
happens **before** the body is read - a denied request never consumes the
upload. `summary` and `intent` are required (same validation as
`/sudo-bash`). Missing/invalid fields return `400`. The TUI shows only
the summary, intent, device, and countdown. The transfer itself uses
`scp` first (staged in the device user's incoming dir, then moved with
`sudo`), falling back to a binary ssh stream.

Decision keys in the TUI Approvals view:

- `a`: Approve once
- `t`: Trust this exact upload (`files-stream upload <path>`) on this device until restart
- `d`: Deny

Approvals time out after 60 seconds and are denied. Trusting caches the
`files-stream upload <path>` pseudo-command per device in memory.
Repeated uploads of that exact path skip the prompt (`summary`/`intent`
are still required as headers).

Agent example:

    scripts/ai-agent-ssh-proxy.sh upload-stream <token> ./data.bin /etc/data.bin \
      --privileged --summary "Install data file" \
      --intent "Place the configuration data for the user's service"

### Download a file (token required)

POST /files-stream

    Authorization: Bearer <token>

For paths the device user can read themselves. No approval and no
`summary`/`intent` - a token is enough. Send a small JSON body
`{ "path": "...", "offset": 0 }` and the server streams the file back as
a binary response (`application/octet-stream`). `offset` skips bytes
from the start, for resuming a partial download:

    curl -X POST http://127.0.0.1:8787/files-stream \
      -H "Authorization: Bearer <token>" \
      -H 'Content-Type: application/json' \
      -d '{"path": "~/data.bin", "offset": 0}' \
      -o data.bin

Agent example:

    scripts/ai-agent-ssh-proxy.sh download-stream <token> ~/data.bin ./data.bin

### Download a file as sudo (token + approval)

POST /files-stream-sudo

    Authorization: Bearer <token>

For paths that need root. Send a JSON body `{ "path": "...", "offset": 0 }`
plus `X-Summary` and `X-Intent` headers. Approval happens **once,
before the stream starts** (same validation as `/sudo-bash`).
missing/invalid fields return `400`. The TUI shows only the summary,
intent, device, and countdown.

Decision keys in the TUI Approvals view:

- `a`: Approve once
- `t`: Trust this exact download (`files-stream download <path>`) on this device until restart
- `d`: Deny

Approvals time out after 60 seconds and are denied. Trusting caches the
`files-stream download <path>` pseudo-command per device in memory.
Repeated downloads of that exact path skip the prompt (`summary`/`intent`
are still required as headers).

Agent example:

    scripts/ai-agent-ssh-proxy.sh download-stream <token> /etc/data.bin ./data.bin \
      --privileged --summary "Fetch system data file" \
      --intent "Inspect the configuration the user asked about"

## Concurrency

The proxy hosts any number of devices and tokens. Commands run in parallel:
each call spawns its own `sshpass ssh` process against its device. The TUI
lists multiple pending approvals. Connections and approval decisions are
handled from the same control surface.

## Limits

- Command timeout: 60 s (longer jobs are killed. Background them).
- Output limit: 1 MB combined stdout+stderr per command.
- Request/command size: 16 KB.
- Approval context: `summary` ≤ 160 chars, `intent` ≤ 400 chars.
- File transfer (streaming): max 512 MB per file. Transfer timeout: 60 s +
  30 s per MB (max +10 min).

## Security

- API listens on localhost only, with a loopback `Host` allowlist, a
  loopback `Origin`/`Referer` check, JSON `Content-Type` enforcement on
  JSON routes (so cross-origin simple requests cannot drive the public
  routes), bounded connections/headers, and `/token/request` is
  rate-limited.
- The config file holds no credentials (only key file _paths_). Credentials
  are entered in the TUI's masked dialogs and held in process memory only.
- A device is exposed to the API only after its credentials pass a live
  connection test.
- SSH host-key checking is enabled (`StrictHostKeyChecking=yes`, with
  `-F /dev/null` so a local ssh config cannot weaken it). Key devices use
  public-key auth only (`BatchMode`, `IdentitiesOnly`). Key passphrases
  are fed to `ssh`/`ssh-keygen` through a temporary 0600 `SSH_ASKPASS`
  helper, never as a command-line argument (so they do not appear in
  `ps`). SSH and sudo passwords travel over pipes (sshpass fd 3 / sudo
  stdin), never as arguments or environment variables.
- Tokens are per-device, random, and only usable after human approval.
  Dead grants are pruned. Approved tokens expire after 30 minutes idle
  by default (`AI_AGENT_SSH_PROXY_TOKEN_IDLE_MINUTES`, `0` disables).
- No arbitrary command is automatically trusted. Sudo approvals are per
  device, exact command, and memory only. Disconnecting a device clears its
  credentials and revokes its tokens.
- **SECURE filter:** every in-memory SSH password, sudo password, and key
  passphrase (for _all_ connected devices) is scrubbed - plain, base64, and
  hex forms - from every HTTP response, error message, TUI activity entry,
  and desktop notification before it leaves the process. This stops a
  remote command from echoing a stored secret back through the API. It is
  defence-in-depth, not access control: a token holder has a shell on the
  device by design.
