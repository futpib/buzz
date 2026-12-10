# Fork maintenance

The relay follows `block/buzz`. This fork retains the hosted `chat-web` client,
the Flutter client in `mobile/`, the coordinator, ACP/slopd integration,
direct-parent thread queries, and the upload fallback. These still implement
workflows that the upstream relay does not replace.

## Retired desktop client

The deprecated Buzz 0.X `desktop/` tree and its build, release, and CI machinery
are removed, following upstream commit `9e8529ab4`. Current desktop development
belongs in [block/buzz-app](https://github.com/block/buzz-app). This does not
replace the hosted chat-web app or change an installed mobile app.

The complete previous source is recoverable at commit
`ee37065f38b4bb50fd6bfa5fe4786d68df23276d`. To inspect or build the old tree without
putting it back into the relay workspace, create a detached checkout elsewhere:

```sh
git worktree add --detach ../buzz-legacy-desktop ee37065f38b4bb50fd6bfa5fe4786d68df23276d
```

The mention grammar used by chat-web now lives in `chat-web/src/shared/`.
Mobile owns its HPKE interoperability fixture in `mobile/test/fixtures/` and
regenerates emoji data from chat-web's existing emoji-mart dependency. Voice
import tests use upstream's fixture in `crates/buzz-voice/tests/fixtures/`.

## Client checks

Keep local client integration in `Justfile.fork` and the `fork-mobile.yml` and
`fork-chat-web.yml` workflows. Shared relay workflows, selectors, and release
scripts should follow upstream. The root Justfile imports the fork recipes;
existing `just mobile-*` commands still work.

- `just chat-web-check chat-web-build`: hosted client typecheck, tests, and build.
- `just mobile-install mobile-check mobile-test`: Flutter checks and tests.
- `just fork-ci`: upstream CI plus both retained client suites.
- `just mobile-emoji-data`: regenerate the committed mobile emoji dataset.

The mobile workflow retains Flutter checks, three test shards, Android build
and JVM tests, native iOS tests, and unsigned iOS release compilation. The old
advisory repeated-test workflow now follows upstream and covers Rust only.
Client workflows run for every PR and trunk push so a truncated GitHub changed
file list cannot silently omit the retained clients.

For a hosted build smoke test while production is running, use
`BUZZ_WEB_BUILD_DIR=.next-candidate pnpm -C chat-web build`, then start that
build with the same variable on a separate port. The normal build directory
remains `.next`.

## Read state and activity

Do not replace the current encrypted NIP-RS read state with `/buzz/v1` in only
one client. Upstream's opt-in API does not import or synchronize the legacy
records, and its per-message read operation has different semantics. Adoption
needs a coordinated web/mobile migration with unread preservation; merely
enabling it would break cross-client consistency. See
[buzz-v1-activity.md](buzz-v1-activity.md).

Do not rename or edit deployed sequential migrations to match upstream. Their
checksums and versions are installed state. New upstream migrations use
UTC timestamps, avoiding the old sequential-number collision.
