# Buzz Docker Compose deployment

This is the single-node/VPS deployment bundle. It is intentionally separate from
the root `docker-compose.yml`, which remains local development infrastructure.

## Quick start

```bash
cd deploy/compose
cp .env.example .env
$EDITOR .env       # replace every CHANGE_ME value
./run.sh start
```

For a public VPS with automatic Let's Encrypt certificates:

```bash
cd deploy/compose
BUZZ_COMPOSE_TLS=true ./run.sh start
```

### Run directly from a local checkout

`compose.source.dev.yml` mounts the repository at `/workspace` read-only and
runs the relay and pairing relay from incremental Cargo debug builds. Cargo's
target, registry, and Git checkout are persistent named volumes, so the first
build seeds the cache and later starts rebuild only changed crates:

```bash
cd deploy/compose
BUZZ_COMPOSE_SOURCE_DEV=true ./run.sh start
BUZZ_COMPOSE_SOURCE_DEV=true ./run.sh stop
```

To make plain Compose commands select the same files, put this in the ignored
`deploy/compose/.env`:

```dotenv
COMPOSE_FILE=compose.yml:compose.private-host.yml:compose.source.dev.yml
```

Then the normal lifecycle is simply:

```bash
docker compose up -d --wait
docker compose down
```

The source override builds `buzz-acp` into the shared debug target as well, but
does not start an agent because agent identities and backend commands are
deployment-specific. It runs the Rust services only; it does not build or serve
the web/admin frontend bundles.

The bootstrap script should eventually replace manual `.env` editing for normal
users. It is responsible for generating stable secrets and, optionally, an owner
keypair.

## Upgrade

Compose defaults to the exact relay release `ghcr.io/block/buzz:0.3.0`.
A `BUZZ_IMAGE` already set in `.env` takes precedence over that default.
To upgrade to a newer release, set `BUZZ_IMAGE` in `.env` to its exact relay
image tag, then run `./run.sh upgrade`. For rolling test builds, set
`BUZZ_IMAGE=ghcr.io/block/buzz:main`.

## Production notes

- Every relay env var, with its default, is listed in
  [`docs/relay-settings.md`](../../docs/relay-settings.md).
- Requires Docker Compose v2.24.4 or newer; the TLS override uses Compose's
  `!reset` tag to remove the direct relay port when Caddy terminates HTTPS.
- The included stateless pairing relay is exposed only at `/pair` by Caddy.
  Set `BUZZ_PAIRING_RELAY_URL=wss://<public-host>/pair` so desktop and mobile
  clients can pair when relay membership is required.
- Keep `BUZZ_RELAY_PRIVATE_KEY`, `BUZZ_GIT_HOOK_HMAC_SECRET`, database/Redis,
  and S3 secrets stable across restarts.
- `RELAY_OWNER_PUBKEY` is intentionally not prefixed with `BUZZ_`; it must be a
  64-character hex Nostr pubkey when closed relay mode is enabled.
- `BUZZ_AUTO_MIGRATE` is opt-in. Set `BUZZ_AUTO_MIGRATE=true` or run
  `buzz-admin migrate` before starting the relay when bootstrapping a fresh
  database. Auto-migration requires an image that includes embedded SQLx
  migrations.
- The stack uses Postgres, Redis, MinIO, and a git data volume because
  those are real Buzz dependencies today. Minimal mode can simplify this later.
- Mobile push remains off by default. To use the public gateway, keep the
  template's explicit `BUZZ_PUSH_GATEWAY_DELIVERY_URL` and set
  `BUZZ_PUSH_ENABLED=true`. To use another gateway, replace the exact HTTPS
  `/v1/deliveries/apns` URL before enabling push. Newer gateways and relays
  also accept the platform-neutral `/v1/deliveries` route; the template stays on
  `/v1/deliveries/apns` until the public gateway and a relay release both
  support it.
- The bundled Compose stack fixes the relay endpoint to `http://minio:9000` and
  `BUZZ_S3_ADDRESSING_STYLE=path`: Docker DNS resolves `minio`, not
  `<bucket>.minio`. It is not configurable for an external S3 provider through
  `.env`; use the Helm chart or a custom Compose configuration for providers
  such as new Railway Storage Buckets that require `virtual` addressing.

Run `./run.sh backup-hint` for the backup checklist.

Bundled object storage uses [Silo](https://silo.pgsty.com/download/), a maintained
MinIO fork, with matching `pgsty/silo` and `pgsty/mc` release images pinned by
multi-platform digest. Both images allow anonymous pulls and support Linux
amd64 and arm64; the upstream Quay MinIO images no longer allow anonymous pulls.
The existing `minio` names and `MINIO_*` settings remain compatible. Keep the
Helm and Compose pins aligned when upgrading, and run Buzz's
[object-store conformance probe](../../docs/git-on-object-storage.md#conformance-admitting-a-backend-for-a3)
against the new release before deploying it.

For an existing MinIO data volume, follow Silo's
[migration guide](https://silo.pgsty.com/compatibility/migration/) and take a
backup before upgrading. Replacing the container image upgrades the storage
server as well as changing its registry.

## Validation

Before sharing an install link publicly, verify a fresh install with:

```bash
cd deploy/compose
cp .env.example .env
$EDITOR .env
./run.sh config
./run.sh start
curl -fsS "http://127.0.0.1:$(grep -E '^BUZZ_HTTP_PORT=' .env | cut -d= -f2-)/_liveness"
./run.sh status
```
