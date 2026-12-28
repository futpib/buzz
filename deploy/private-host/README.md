# Buzz private-host deployment

Buzz and its stateful dependencies run on this machine using the official
production Compose stack. A public VPS terminates TLS and reaches the relay
over WireGuard.

Network layout:

- VPS WireGuard address: `10.77.77.1/24`
- This host's WireGuard address: `10.77.77.2/24`
- Public relay: `wss://<VPS_PUBLIC_IP>`
- Private relay upstream: `http://10.77.77.2:3000`
- Private readiness endpoint: `http://10.77.77.2:8080/_readiness`

`99-buzz-docker-forwarding.conf` is installed in `/etc/sysctl.d` so Docker can
route traffic arriving over WireGuard into the relay container.

The service cannot start successfully until:

1. `CHANGE_ME_VPS_PUBLIC_IP` is replaced in `deploy/compose/.env`.
2. The WireGuard template is completed and installed at
   `/etc/wireguard/wg-buzz.conf`.
3. `wg-quick@wg-buzz.service` is enabled and connected.

After configuring WireGuard on the VPS, finish all three steps with:

```bash
./deploy/private-host/finish-local-setup.sh \
  <VPS_PUBLIC_IPV4> <VPS_WIREGUARD_PUBLIC_KEY> <VPS_WIREGUARD_PORT>
```

Start and inspect Buzz with:

```bash
cd deploy/compose
docker compose up -d --wait
docker compose ps
docker compose logs -f relay
docker compose down
```

The ignored `deploy/compose/.env` sets
`COMPOSE_FILE=compose.yml:compose.private-host.yml`. This loads the private-host
override automatically without changing the behavior of a clean upstream
checkout, so no extra `-f` arguments or wrapper scripts are needed.

`BUZZ_DATA_DIR` in that file is an absolute, host-managed path for PostgreSQL,
Redis, MinIO, and hosted Git data. This keeps the backend state visible and
easy to include in host backups instead of hiding it under Docker's volume
directory. The production host currently uses `~/buzz-data`.

`compose.env.example` is the committed, secret-free template for that file.
The live `.env`, WireGuard private key, bootstrap owner secret, certificates,
and generated configs are all excluded from Git or stored outside the
repository.

The bootstrap owner keypair is stored outside the repository at
`~/.config/buzz/owner-keypair.txt` with mode `0600`. Back it up securely. Its
secret key is the initial owner identity and must never be committed or pasted
into logs.

## Outage detection and Redis recovery

Run `bash deploy/private-host/install-resilience.sh` to install the minute-level
dependency/authenticated-request health timer and hourly Redis snapshots.
This does not restart running agents or Redis. It also gives installed bridges
75 seconds to finish their existing 30-second drain and adapter cleanup before
systemd resorts to SIGKILL. Turn recovery uses the coordinator's durable state,
not an assumption that shutdown always finishes.

`buzz-health.service` checks Docker dependency health, `/_readiness`, and the
authenticated public `buzz-machine channels list` path. `/health` alone is not
an availability check. Failures remain in the journal/failed service status and
produce a local desktop notification when available; backup failures also alert.

Snapshots live in `~/buzz-backups/redis/snapshot-N.rdb`, in 48 hourly slots.
Each snapshot is obtained through Redis replication, checked with the running
image's `redis-check-rdb`, synced, then atomically replaces its slot. Failed
backups leave previous snapshots intact. These are local recovery copies, not
protection from host/disk loss; include this directory and PostgreSQL/media/git
backups in an independently secured off-host backup policy.

There is deliberately no automatic AOF truncation or snapshot rollback. Restoring
an older snapshot discards Redis changes since that snapshot. Inspect the cause
and select an appropriate recovery point first. For a confirmed corrupt AOF:

```bash
~/.local/libexec/buzz-resilience verify /absolute/path/to/snapshot.rdb
docker stop --timeout 15 buzz-prod-redis-1
~/.local/libexec/buzz-resilience restore /absolute/path/to/snapshot.rdb
docker start buzz-prod-redis-1
~/.local/libexec/buzz-resilience health
```

Restore refuses a live Redis container and invalid RDBs. It retains the entire
old data directory beside Redis in `redis-recovery.*/original`, builds/checks a
new AOF in isolated staging, then replaces only Redis's AOF directory and RDB.
It leaves Redis stopped on success or failure; PostgreSQL is never modified.
Preserved archives are not automatically pruned. Container names and backup
location can be overridden with `BUZZ_REDIS_CONTAINER`, `BUZZ_RELAY_CONTAINER`,
and `BUZZ_REDIS_BACKUP_DIR` (systemd overrides must set them for the services).

`bash deploy/private-host/test-resilience.sh` exercises real snapshot/restore,
corrupt-AOF recovery, live/invalid-restore refusal, failed-backup preservation,
and archival against a temporary isolated Redis container, then cleans it up.

## Always-on agents

The four base Buzz ACP bridges are installed from the tracked launcher and systemd
units in this directory. Their shared host-specific settings live outside Git
at `~/.config/buzz-slopd-agent/bridge.env`. Agent identities remain in their
respective `~/.config/buzz-slopd*-agent/` directories.

In the isolated slopd configuration, the Claude account uses
`--model claude-opus-5-6`. Grok follows the CLI default, currently
`grok-4.6`. Each requires its own active login.

On first use, generate the ignored config template:

```bash
./deploy/private-host/install-slopd-agents.sh
```

Replace its `CHANGE_ME` values, then install or refresh the launcher and units:

```bash
./deploy/private-host/install-slopd-agents.sh --restart
```

The bridges intentionally use the normal Buzz base prompt and NIP-AE memory.
Do not add `--no-base-prompt` or `--no-memory`; those switches are for isolated
diagnostics, not the permanent agents. The tracked launcher defaults channel
messages to isolated per-thread ACP sessions; set `BUZZ_ACP_SESSION_POLICY` to
`channel` only when channel-wide session reuse is intentional.

The launcher uses each bridge identity's public key as slopd-acp's stable
session scope, so changing the configured slopd account or backend does not
strand its sessions. For Codex or Claude quota failover, set
`BUZZ_AGENT_ACCOUNT_POOL` in that service's environment to a named
`[account_pools.NAME]` in slopd config. It overrides `BUZZ_AGENT_ACCOUNT`;
members must use the same backend and matching model/preset arguments.
Ready panes idle for an hour are evicted to resumable
sessions by default, and closed sessions remain discoverable for 90 days.
`BUZZ_AGENT_IDLE_TIMEOUT_SECS`, `BUZZ_AGENT_SESSION_RETENTION_SECS`,
`BUZZ_AGENT_LEASE_TTL_SECS`, and `BUZZ_AGENT_HANDOFF_GRACE_SECS` override those
policies. To retire a bridge and close its resident panes instead of handing
them to a replacement, send `SIGUSR1` to the whole service control group before
disabling it:

```bash
systemctl --user kill --kill-whom=all --signal=SIGUSR1 UNIT.service
```

To authorize the four remote agents with the human Buzz owner key, run:

```bash
~/.local/libexec/sign-slopd-agents --restart
```

The command prompts for the owner `nsec` without echoing it, passes it to the
NIP-OA signer over stdin, verifies that the derived owner matches
`BUZZ_AGENT_OWNER`, and writes only the resulting auth tags to mode-0600 files
under `~/.config/buzz-slopd-agent/`. The `nsec` is never written to disk, put in
an environment variable, or passed in a process argument when only signing.
When `--channel` is used, it is briefly passed to the Buzz CLI in the child
process environment so the owner can sign the membership event; it is still
never written to disk or put in a process argument.

The 512px profile images for the agents and coordinator live in
`agent-avatars/`. They use the official Codex and Claude Code Marketplace
icons, OpenCode's production desktop icon, and Grok's official product icon,
resized on a common canvas. The Buzz coordinator uses
original artwork. The five named Codex presets use sun and star
avatars with `M`, `X` or `P` effort badges. Their published kind-0 profiles point
at authenticated Blossom copies on this Buzz relay.

### Named Codex presets

The machine owner can provision five independent identities. The preset
name selects the model and reasoning effort even when the shared Codex
configuration has different defaults.

- `slopd-codex-sol-medium` and `slopd-codex-sol-xhigh` use `gpt-6.2-sol`.
- `slopd-codex-astra-medium`, `slopd-codex-astra-xhigh` and
  `slopd-codex-astra-persistent` use `gpt-6.3-astra`.

Mention `@slopd-codex-astra-persistent` for long-running tasks. The
instance's systemd drop-in allows a 24-hour turn in slopd-acp and gives
Buzz five more minutes to finish cleanup. The usual idle pane eviction and
thread isolation still apply between turns.

```bash
./deploy/private-host/install-codex-presets.sh --channel CHANNEL_UUID --start
```

Repeat `--channel` for additional channels. Omit it when refreshing profiles
and launching bridges without changing channel membership. The installer
uses the existing bridge, machine owner, auth signer, `jq`, Blossom uploads
and the `accounts.codex` slopd configuration. The machine
owner must have permission to add bots to the selected channels, and the
coordinator's `BUZZ_OWNER_PUBKEYS` must include the machine pubkey (as for Z.AI).
The bridges allow the human listed in `buzz-machine/public.env` and the
coordinator to prompt them.

The installer preserves the original slopd config in
`config.toml.before-codex-presets`, retains existing identities on repeat runs,
and rewrites only its marked block. If `account_pools.codex` exists, it creates
matching preset pools in the same order, preserving each login's config
directory. To use them, set `Environment=BUZZ_AGENT_ACCOUNT_POOL=codex-%i`
in a `[Service]` drop-in for `buzz-slopd-codex@.service`. The installer refuses
to replace accounts or pools defined outside its block. On hosts with manual
preset pools, back up the file and move those redundant definitions out of
the config before installing. Keep the base accounts and `account_pools.codex`.

Set the model on each base `codex` account separately for the default
bridge and any coordinator using that pool, for example
`--model gpt-6.3-astra -c 'model_reasoning_effort="high"'`.
The installer reloads slopd with SIGHUP for future launches.
`--start` enables and starts the preset instances without restarting
the shared daemon or existing bridges. Running panes keep their launch settings.
Check `slopctl --socket "$XDG_RUNTIME_DIR/slopd-buzz-agent/slopd.sock" status`
and the slopd journal after installation for successful config reload.

Mention a preset by its full name to select it. Mentioning a different preset
in an existing thread gives it the Buzz conversation in a separate session;
it does not transfer private session state or stop another agent's active turn.

## Buzz conversation coordinator

Successful turn judgments are deduplicated by their exact lifecycle event ID.
When a newer judgment replaces the visible reaction on a thread root, its
signed deletion retains the old turn's pass receipt (`judge-turn-passed`, with
the root in `s`). Recovery reads these receipts after restart, so multiple
agents sharing a thread cannot repeatedly erase and rejudge each other's passes.
New lifecycle event IDs are still checked normally.

Within a thread, the latest single-recipient owner mention overrides inferred
agent activity. Untagged follow-ups reconstruct that selection from thread
history, including after restart. Message and completion judges suppress old
workers' corrective retries after a switch and recheck before publishing a
correction. Mentioning another worker does not cancel the old bridge's queued
work; late replies and timeout notices cannot reclaim automatic routing.

The tracked Buzz coordinator handles deterministic routing: in a thread
authored only by the human owner and one owner-attested agent, an untagged owner
reply gets a sibling bot reply carrying the agent's real `p` tag and friendly
`@name`. An untagged top-level owner message targets the last owner-attested
agent active in that channel. It fails closed for explicit recipients,
additional thread authors, and unverified agents. It also projects thread work
status, judges agent replies, and reacts to new topics.

Install it with a dedicated identity. The installer adds that exact identity
to the existing ACP agents' response allowlists, keeping the human owner
implicitly allowed. It also uploads the tracked bot avatar with the bot's own
identity and publishes its authenticated Blossom URL in the bot profile:

```bash
./deploy/private-host/install-buzz-coordinator-bot.sh --restart
```

No owner secret is needed for standalone mode. The bot discovers every
accessible channel and uses one channel-scoped live subscription per channel.
Private channels must add it as a member; the optional
`--sign --channel CHANNEL_UUID --restart` path prompts without echo and stores
only the resulting NIP-OA tag. Subsequent bot-only code updates need only
`--restart`, which leaves active ACP turns untouched. Add `--restart-agents`
only when the launcher, units, or allowlist changed and agent turns have drained.
Pass `--judge --emoji-reactor` to enable the persistent context-only message
judge and a separate lazy ACP session that chooses one relevant reaction for
each new top-level thread without a hardcoded emoji palette. The coordinator
supplies bounded thread context to the judge; the judge does not investigate or
call tools. Failed replies receive corrective steering addressed to their
author agent.

The installer gives the two slopd workers distinct session scopes. If you
already have a custom `~/.config/buzz-coordinator-bot/judge.env`, include
`--session-scope,buzz-coordinator-{worker}` in the comma-separated
`BUZZ_JUDGE_AGENT_ARGS` and restart the coordinator. This preserves the
selected account pool and lets both workers renew their leases independently.

The `buzz-slopd-opencode-agent.service` bridge passes a per-process OpenCode
configuration to its slopd panes. It selects `zai-coding-plan/glm-5.4` for
messages and `zai-coding-plan/glm-5.3-flash` for titles. This leaves the
operator's OpenCode configuration unchanged.

The optional `buzz-zai-agent.service` uses the same launcher and identity
plumbing but connects Buzz directly to `opencode acp`, without slopd. It pins
OpenCode to the flagship `zai-coding-plan/glm-5.4` model at max reasoning effort
and requires a Z.AI Coding Plan credential in OpenCode's normal credential
store. Provision only this agent with:

```bash
opencode auth login --provider zai-coding-plan
./deploy/private-host/install-slopd-agents.sh
~/.local/libexec/sign-slopd-agents \
  --agent zai \
  --channel CHANNEL_UUID \
  --profile 'Z.AI GLM-5.4 Max' \
  --about 'Z.AI Coding Plan via OpenCode ACP' \
  --restart
systemctl --user enable buzz-zai-agent.service
```

Repeat `--channel` for each channel. The helper writes only the selected
agent's owner credential, adds it with channel role `bot`, publishes its
profile, and restarts only its unit. It does not add the agent as an ordinary
relay member; NIP-OA/NIP-AA supplies the owner mapping instead.

For unattended host-owned agents, the installer also creates a shared
mode-0600 machine identity at `~/.config/buzz-machine/identity.pem` and installs
`buzz-machine`. The wrapper runs the normal Buzz CLI as that identity without
putting its secret in shell configuration. `buzz-zai-agent.service` uses the
same machine identity as its NIP-OA owner and allowlists the human pubkey from
`bridge.env`, so both the host and the human Buzz user can prompt it.

## Grok MCP connector

Once the slopd package provides `/usr/bin/slopd-mcp`, create the private
deployment config. Set `SLOPD_MCP_PUBLIC_URL` to the edge's HTTPS MCP hostname
and `SLOPD_MCP_ALLOWED_HOST` to the VPS IP so existing IP-address clients remain
accepted:

```bash
./deploy/private-host/install-slopd-mcp.sh
$EDITOR ~/.config/slopd-mcp/service.env
systemctl --user disable --now slopd-mcp-debug.service
./deploy/private-host/install-slopd-mcp.sh --restart
systemctl --user status slopd-mcp.service
```

The installer does not build or replace slopd. It creates a separate mode-0600
bearer/OAuth password at `~/.config/slopd-mcp/token`, installs the tracked user
unit, and runs the system `slopd-mcp` against the existing slopd socket. During
slopd-mcp development, keep using the separately installed debug test unit. The
production unit enables the complete control surface, including pane creation.
