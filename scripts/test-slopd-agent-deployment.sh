#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
deployment_dir="${repo_root}/deploy/private-host"
launcher="${deployment_dir}/buzz-slopd-agent"

for unit in \
  buzz-slopd-agent.service \
  buzz-slopd-opencode-agent.service \
  buzz-slopd-claude-agent.service \
  buzz-slopd-grok-agent.service \
  buzz-zai-agent.service \
  buzz-slopd-codex@.service
do
  unit_path="${deployment_dir}/systemd/${unit}"
  if rg -q -- '--no-(base-prompt|memory)' "${unit_path}"; then
    echo "${unit_path} disables the Buzz base prompt or memory" >&2
    exit 1
  fi
  if ! rg -q -F 'KillMode=mixed' "${unit_path}"; then
    echo "${unit_path} does not preserve graceful ACP shutdown" >&2
    exit 1
  fi
done

if ! rg -q -F 'EnvironmentFile=-%h/.config/buzz-coordinator-bot/emoji-reactor.env' \
  "${deployment_dir}/systemd/buzz-coordinator-bot.service"; then
  echo "Buzz coordinator service does not load emoji reactor configuration" >&2
  exit 1
fi

if ! rg -q -F 'Environment=BUZZ_AGENT_COMMAND=/usr/bin/opencode' \
  "${deployment_dir}/systemd/buzz-zai-agent.service"; then
  echo "buzz-zai-agent.service does not use OpenCode directly" >&2
  exit 1
fi
if rg -q -F 'slopd-buzz-agent.service' \
  "${deployment_dir}/systemd/buzz-zai-agent.service"; then
  echo "buzz-zai-agent.service unexpectedly depends on slopd" >&2
  exit 1
fi
if ! rg -q -F 'EnvironmentFile=%h/.config/buzz-machine/public.env' \
  "${deployment_dir}/systemd/buzz-zai-agent.service"; then
  echo "buzz-zai-agent.service does not load its machine owner identity" >&2
  exit 1
fi

declare -A expected_auth_files=(
  [buzz-slopd-agent.service]=auth-codex.env
  [buzz-slopd-opencode-agent.service]=auth-opencode.env
  [buzz-slopd-claude-agent.service]=auth-claude.env
  [buzz-slopd-grok-agent.service]=auth-grok.env
  [buzz-zai-agent.service]=auth-zai.env
  [buzz-slopd-codex@.service]=auth-codex-%i.env
)
for unit in "${!expected_auth_files[@]}"; do
  if ! rg -q "EnvironmentFile=-?%h/.config/buzz-slopd-agent/${expected_auth_files[${unit}]}" \
    "${deployment_dir}/systemd/${unit}"; then
    echo "${unit} does not load its per-agent NIP-OA auth tag" >&2
    exit 1
  fi
  if ! rg -q -F 'EnvironmentFile=-%h/.config/buzz-coordinator-bot/public.env' \
    "${deployment_dir}/systemd/${unit}"; then
    echo "${unit} does not load the Buzz coordinator identity" >&2
    exit 1
  fi
done

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

identity_file="${tmp_dir}/identity.txt"
printf '%s\n' \
  'Public key: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' \
  'Secret key: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' \
  >"${identity_file}"

direct_output="$(
  env \
    BUZZ_SLOPD_AGENT_IDENTITY_FILE="${identity_file}" \
    BUZZ_ACP_BIN=/usr/bin/echo \
    BUZZ_RELAY_WS_URL=wss://relay.example.test \
    BUZZ_AGENT_OWNER=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc \
    BUZZ_AGENT_COMMAND=/usr/bin/opencode \
    BUZZ_AGENT_ARGS=acp,--pure \
    BUZZ_AGENT_SESSION_TITLE='z.ai glm-5.4 max' \
    "${launcher}"
)"
for expected in \
  '--agent-command /usr/bin/opencode' \
  '--agent-args=acp,--pure' \
  '--session-policy thread' \
  '--session-title z.ai glm-5.4 max'
do
  if [[ "${direct_output}" != *"${expected}"* ]]; then
    echo "direct launcher output is missing: ${expected}" >&2
    exit 1
  fi
done

allowlist_output="$(
  env \
    BUZZ_SLOPD_AGENT_IDENTITY_FILE="${identity_file}" \
    BUZZ_ACP_BIN=/usr/bin/echo \
    BUZZ_RELAY_WS_URL=wss://relay.example.test \
    BUZZ_AGENT_OWNER=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc \
    BUZZ_AGENT_COMMAND=/usr/bin/opencode \
    BUZZ_AGENT_RESPOND_TO=allowlist \
    BUZZ_AGENT_RESPOND_TO_ALLOWLIST=dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd \
    BUZZ_ACP_SESSION_POLICY=channel \
    BUZZ_AGENT_SESSION_TITLE='z.ai glm-5.4 max' \
    "${launcher}"
)"
for expected in \
  '--respond-to allowlist' \
  '--session-policy channel' \
  '--respond-to-allowlist dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd'
do
  if [[ "${allowlist_output}" != *"${expected}"* ]]; then
    echo "allowlist launcher output is missing: ${expected}" >&2
    exit 1
  fi
done

printf -v router_existing '%064d' 4
printf -v router_bot '%064d' 5
router_output="$(
  env \
    BUZZ_SLOPD_AGENT_IDENTITY_FILE="${identity_file}" \
    BUZZ_ACP_BIN=/usr/bin/echo \
    BUZZ_RELAY_WS_URL=wss://relay.example.test \
    BUZZ_AGENT_OWNER=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc \
    BUZZ_AGENT_COMMAND=/usr/bin/opencode \
    BUZZ_AGENT_RESPOND_TO=allowlist \
    BUZZ_AGENT_RESPOND_TO_ALLOWLIST="${router_existing}" \
    BUZZ_COORDINATOR_BOT_PUBKEY="${router_bot}" \
    BUZZ_AGENT_SESSION_TITLE='z.ai glm-5.4 max' \
    "${launcher}"
)"
for expected in \
  '--respond-to allowlist' \
  "--respond-to-allowlist ${router_existing},${router_bot}"
do
  if [[ "${router_output}" != *"${expected}"* ]]; then
    echo "router allowlist launcher output is missing: ${expected}" >&2
    exit 1
  fi
done

if ! rg -q 'glm-5\.4.*variant.*max.*reasoningEffort.*max' \
  "${deployment_dir}/systemd/buzz-zai-agent.service"; then
  echo "buzz-zai-agent.service is not pinned to GLM-5.4 max effort" >&2
  exit 1
fi

output="$(
  env \
    BUZZ_SLOPD_AGENT_IDENTITY_FILE="${identity_file}" \
    BUZZ_ACP_BIN=/usr/bin/echo \
    BUZZ_RELAY_WS_URL=wss://relay.example.test \
    BUZZ_AGENT_OWNER=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc \
    SLOPD_ACP_BIN=/opt/slopd-acp \
    BUZZ_AGENT_ACCOUNT=codex \
    BUZZ_AGENT_BACKEND=codex \
    BUZZ_AGENT_SESSION_TITLE='slopd codex' \
    XDG_RUNTIME_DIR="${tmp_dir}" \
    "${launcher}"
)"

if [[ "${output}" == *--no-base-prompt* || "${output}" == *--no-memory* ]]; then
  echo "launcher disabled the Buzz base prompt or memory" >&2
  exit 1
fi

for expected in \
  '--relay-url wss://relay.example.test' \
  '--relay-observer' \
  '--agent-command /opt/slopd-acp' \
  "--agent-args=--socket,${tmp_dir}/slopd-buzz-agent/slopd.sock,--account,codex,--backend,codex,--session-scope,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,--idle-timeout,3600,--session-retention,7776000,--lease-ttl,60,--handoff-grace,300,--orphan-policy,kill,--inherit-env,BUZZ_PRIVATE_KEY,--inherit-env,BUZZ_RELAY_URL,--inherit-env,BUZZ_AUTH_TAG,--inherit-env,BUZZ_API_TOKEN" \
  '--respond-to owner-only' \
  '--session-title slopd codex'
do
  if [[ "${output}" != *"${expected}"* ]]; then
    echo "launcher output is missing: ${expected}" >&2
    exit 1
  fi
done

pem_file="${tmp_dir}/identity.pem"
openssl genpkey -algorithm EC \
  -pkeyopt ec_paramgen_curve:secp256k1 \
  -out "${pem_file}" \
  2>/dev/null
pem_public_key="$(
  BUZZ_SLOPD_AGENT_IDENTITY_FORMAT=pem \
    BUZZ_SLOPD_AGENT_IDENTITY_FILE="${pem_file}" \
    "${launcher}" --public-key
)"
if [[ ! "${pem_public_key}" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "launcher did not derive a valid public key from a PEM identity" >&2
  exit 1
fi

pushd "${repo_root}" >/dev/null
cargo build --quiet -p buzz-sdk --example compute_auth_tag
popd >/dev/null
signer="${CARGO_TARGET_DIR:-${repo_root}/target}/debug/examples/compute_auth_tag"
installed_libexec="${tmp_dir}/installed-libexec"
install -Dm700 "${deployment_dir}/sign-slopd-agents.sh" \
  "${installed_libexec}/sign-slopd-agents"
install -Dm700 "${signer}" "${installed_libexec}/buzz-compute-auth-tag"
auth_config_dir="${tmp_dir}/auth-config"
bridge_config="${tmp_dir}/bridge.env"
printf '%s\n' \
  'BUZZ_AGENT_OWNER=79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798' \
  >"${bridge_config}"
test_agent_pubkey=c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5
test_owner_nsec=nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsmhltgl
printf '%s\n' "${test_owner_nsec}" |
  env \
    BUZZ_AGENT_BRIDGE_CONFIG="${bridge_config}" \
    BUZZ_AGENT_AUTH_CONFIG_DIR="${auth_config_dir}" \
    BUZZ_AGENT_CODEX_PUBKEY="${test_agent_pubkey}" \
    BUZZ_AGENT_OPENCODE_PUBKEY="${test_agent_pubkey}" \
    BUZZ_AGENT_CLAUDE_PUBKEY="${test_agent_pubkey}" \
    BUZZ_AGENT_GROK_PUBKEY="${test_agent_pubkey}" \
    "${installed_libexec}/sign-slopd-agents" --nsec-stdin

for account in codex opencode claude grok; do
  auth_file="${auth_config_dir}/auth-${account}.env"
  if [[ "$(stat -c '%a' "${auth_file}")" != 600 ]]; then
    echo "${auth_file} is not mode 0600" >&2
    exit 1
  fi
  if ! rg -q -F \
    "BUZZ_AUTH_TAG='[\"auth\",\"79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798\",\"\"," \
    "${auth_file}"; then
    echo "${auth_file} does not contain the expected owner attestation" >&2
    exit 1
  fi
done

zai_auth_config_dir="${tmp_dir}/zai-auth-config"
printf '%s\n' "${test_owner_nsec}" |
  env \
    BUZZ_AGENT_BRIDGE_CONFIG="${bridge_config}" \
    BUZZ_AGENT_AUTH_CONFIG_DIR="${zai_auth_config_dir}" \
    BUZZ_AGENT_ZAI_PUBKEY="${test_agent_pubkey}" \
    "${installed_libexec}/sign-slopd-agents" --nsec-stdin --agent zai
if [[ "$(stat -c '%a' "${zai_auth_config_dir}/auth-zai.env")" != 600 ]]; then
  echo "Z.AI auth file is not mode 0600" >&2
  exit 1
fi
if [[ -e "${zai_auth_config_dir}/auth-codex.env" ]]; then
  echo "single-agent signing unexpectedly wrote another agent's auth file" >&2
  exit 1
fi

pem_owner_auth_config_dir="${tmp_dir}/pem-owner-auth-config"
env \
  BUZZ_AGENT_BRIDGE_CONFIG="${bridge_config}" \
  BUZZ_AGENT_EXPECTED_OWNER="${pem_public_key}" \
  BUZZ_AGENT_AUTH_CONFIG_DIR="${pem_owner_auth_config_dir}" \
  BUZZ_AGENT_ZAI_PUBKEY="${test_agent_pubkey}" \
  "${installed_libexec}/sign-slopd-agents" \
  --agent zai \
  --owner-pem "${pem_file}"
if [[ ! -f "${pem_owner_auth_config_dir}/auth-zai.env" ]]; then
  echo "PEM owner signing did not write the selected agent auth file" >&2
  exit 1
fi

wrong_auth_config_dir="${tmp_dir}/wrong-auth-config"
if printf '%064d\n' 2 |
  env \
    BUZZ_AGENT_BRIDGE_CONFIG="${bridge_config}" \
    BUZZ_AGENT_AUTH_CONFIG_DIR="${wrong_auth_config_dir}" \
    BUZZ_AGENT_CODEX_PUBKEY="${test_agent_pubkey}" \
    BUZZ_AGENT_OPENCODE_PUBKEY="${test_agent_pubkey}" \
    BUZZ_AGENT_CLAUDE_PUBKEY="${test_agent_pubkey}" \
    BUZZ_AGENT_GROK_PUBKEY="${test_agent_pubkey}" \
    "${installed_libexec}/sign-slopd-agents" --nsec-stdin 2>/dev/null; then
  echo "signing accepted an nsec that does not match BUZZ_AGENT_OWNER" >&2
  exit 1
fi
if [[ -d "${wrong_auth_config_dir}" ]] &&
  find "${wrong_auth_config_dir}" -type f -print -quit | rg -q .; then
  echo "signing wrote auth files before rejecting the wrong nsec" >&2
  exit 1
fi

# Run the installer twice with a real machine signer and isolated CLI and systemd.
preset_home="${tmp_dir}/preset-home"
config="${preset_home}/.config"
mkdir -p "${preset_home}/bin" "${config}/"{buzz-slopd-agent,slopd-buzz-agent}
install -Dm700 "${signer}" "${preset_home}/.local/libexec/buzz-compute-auth-tag"
install -Dm600 "${pem_file}" "${config}/buzz-machine/identity.pem"
echo "BUZZ_AGENT_OWNER=${pem_public_key}" >"${config}/buzz-machine/public.env"
printf 'BUZZ_CLI_BIN=%s/bin/buzz\nBUZZ_RELAY_URL=https://example.org\n' "${preset_home}" \
  >"${config}/buzz-slopd-agent/bridge.env"
printf '[accounts.codex]\nexecutable = "codex"\n' >"${config}/slopd-buzz-agent/config.toml"
cat >"${preset_home}/bin/buzz" <<'EOF'
#!/usr/bin/env bash
set -eu
if [[ "$1 $2" == 'upload file' ]]; then
  test -s "$4"
  printf '{"url":"https://example.org/%s"}\n' "${4##*/}"
elif [[ "$1 $2" == 'users set-profile' && -n "${BUZZ_AUTH_TAG:-}" ]]; then
  echo "$*" >>"${HOME}/profiles"
else
  exit 1
fi
EOF
cat >"${preset_home}/bin/systemctl" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"${HOME}/services"
EOF
chmod +x "${preset_home}/bin/"*
for run in 1 2; do
  env -i HOME="${preset_home}" PATH="${preset_home}/bin:${PATH}" \
    "${deployment_dir}/install-codex-presets.sh" --start
  sha256sum "${config}"/buzz-slopd-codex-*-agent/identity.pem >"${preset_home}/identities-${run}"
done
cmp "${preset_home}/identities-1" "${preset_home}/identities-2"
test "$(cut -d' ' -f1 "${preset_home}/identities-1" | sort -u | wc -l)" -eq 5
test "$(wc -l <"${preset_home}/profiles")" -eq 10
for preset in sol-medium sol-xhigh astra-medium astra-xhigh astra-persistent; do
  account="codex-${preset}"
  model=gpt-6.3-astra
  if [[ "${preset}" == sol-* ]]; then model=gpt-6.2-sol; fi
  test "$(stat -c '%a' "${config}/buzz-slopd-agent/auth-${account}.env")" = 600
  grep -F -- "--name slopd-${account} " "${preset_home}/profiles" |
    grep -F -- "${model}, ${preset#*-} reasoning" | grep -Fq -- "--avatar https://example.org/slopd-${account}.png"
  grep -Fq "buzz-slopd-codex@${preset}.service" "${preset_home}/services"
done
test -s "${config}/systemd/user/buzz-slopd-codex@astra-persistent.service.d/timeouts.conf"
grep -Fq -- '--signal=HUP slopd-buzz-agent.service' "${preset_home}/services"
if grep -q 'restart' "${preset_home}/services"; then exit 1; fi

python3 "${repo_root}/scripts/test-codex-presets.py"
python3 "${repo_root}/scripts/test-slopd-agent-pools.py"

echo "slopd agent deployment checks passed"
