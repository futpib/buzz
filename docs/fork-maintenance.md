# Fork maintenance

The relay follows `block/buzz`. This fork retains the hosted `chat-web` client,
the coordinator, ACP/slopd integration, direct-parent thread queries, and the
upload fallback. Mobile use is through the official app from
[block/buzz-mobile](https://github.com/block/buzz-mobile).

## Agent bridge

This fork keeps [buzz-acp](../crates/buzz-acp/README.md) in the workspace.
The private host uses it to run external ACP adapters, and the coordinator
links its library. The upstream retirement of the bundled agent, MCP server,
Sprig and Kubernetes provider leaves those external adapters independent.
Run `cargo test -p buzz-acp -p buzz-coordinator-bot` when updating the bridge.
Keep the channel-scoped lifecycle event (kind 24201) ephemeral on both HTTP
and WebSocket publishes.

## Retired clients

The deprecated Buzz 0.X `desktop/` tree and the unused fork of `mobile/`,
including their build, release, and CI machinery, are removed. This follows
upstream commits `9e8529ab4` and `f6ed6aeec`. Desktop development belongs in
[block/buzz-app](https://github.com/block/buzz-app), and mobile development in
`block/buzz-mobile`. Removing these source trees does not change installed apps
or the running services.

The previous mobile source is recoverable at commit
`127c6fd92`. The complete desktop and mobile source before either retirement is
recoverable at `ee37065f38b4bb50fd6bfa5fe4786d68df23276d`. To inspect or build the
old trees without putting them back into the relay workspace:

```sh
git worktree add --detach ../buzz-legacy-clients ee37065f38b4bb50fd6bfa5fe4786d68df23276d
```

The mention grammar used by chat-web lives in `chat-web/src/shared/`. Voice
import tests use upstream's fixture in `crates/buzz-voice/tests/fixtures/`.

## Client checks

Keep hosted client integration in `Justfile.fork` and the `fork-chat-web.yml`
workflow. Shared relay workflows, selectors, hooks, and release scripts should
follow upstream. The root Justfile imports the fork recipes.

- `just chat-web-check chat-web-build`: hosted client typecheck, tests, and build.
- `just fork-check`: upstream checks plus hosted client typecheck and tests.
- `just fork-ci`: upstream CI plus the hosted client suite and build.

The hosted client workflow runs for every PR and trunk push so a truncated
GitHub changed file list cannot silently omit it.

For a hosted build smoke test while production is running, use
`BUZZ_WEB_BUILD_DIR=.next-candidate pnpm -C chat-web build`, then start that
build with the same variable on a separate port. The normal build directory
remains `.next`.

## Read state and activity

The official mobile source at `56076121f32be9720410284582334c730fa12e0b`
(inspected 2026-12-10) still synchronizes encrypted NIP-RS records and has no
`/buzz/v1` client. See its
[read-state manager](https://github.com/block/buzz-mobile/blob/56076121f32be9720410284582334c730fa12e0b/lib/shared/read_state/read_state_manager.dart).
This is a source audit, not verification of an installed store binary.

Chat-web also uses NIP-RS. Upstream's opt-in `/buzz/v1` API does not import or
synchronize those records, and its individual-message read operation applies
only to mentions. Keep the web client's current read state until an upstream
replacement preserves its behavior and interoperates with the official app.
Retiring an unused mobile source fork does not provide that migration. See
[buzz-v1-activity.md](buzz-v1-activity.md).

## Server compatibility

The direct-parent `thread_parent` extension remains available. Its only caller
found in this checkout was the retired mobile fork; the inspected official
mobile source does not use it. Its removal is a separate server/API change,
not a prerequisite for retiring client source.

Do not rename or edit deployed sequential migrations to match upstream. Their
checksums and versions are installed state. New upstream migrations use
UTC timestamps, avoiding the old sequential-number collision.
