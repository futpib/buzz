#!/usr/bin/env python3
"""Exercise the production bridge's account/pool argument selection."""

import json
import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest

LAUNCHER = Path(__file__).resolve().parents[1] / "deploy/private-host/buzz-slopd-agent"


class AccountPoolTest(unittest.TestCase):
    def launch(self, **overrides):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            identity = root / "identity.txt"
            identity.write_text(f"Public key: {'a' * 64}\nSecret key: {'b' * 64}\n")
            capture = root / "capture"
            capture.write_text("#!/usr/bin/env python3\nimport json, sys\nprint(json.dumps(sys.argv[1:]))\n")
            capture.chmod(0o700)
            env = {"PATH": os.defpath, "HOME": str(root), "XDG_RUNTIME_DIR": str(root)}
            env.update({
                "BUZZ_SLOPD_AGENT_IDENTITY_FILE": str(identity),
                "BUZZ_ACP_BIN": str(capture),
                "SLOPD_ACP_BIN": "/test/slopd-acp",
                "BUZZ_RELAY_WS_URL": "wss://example.invalid",
                "BUZZ_AGENT_OWNER": "c" * 64,
                "BUZZ_AGENT_SESSION_TITLE": "pool-test",
                "BUZZ_AGENT_BACKEND": "codex",
                "BUZZ_AGENT_ACCOUNT": "existing-preset",
            })
            env.update(overrides)
            return subprocess.run(["bash", str(LAUNCHER)], env=env, capture_output=True, text=True)

    def test_single_account_and_both_pool_backends_keep_identity_scope(self):
        for backend, pool in [("codex", ""), ("codex", "codex-work"), ("claude", "claude-work")]:
            with self.subTest(backend=backend, pool=pool):
                result = self.launch(BUZZ_AGENT_BACKEND=backend, BUZZ_AGENT_ACCOUNT_POOL=pool)
                self.assertEqual(result.returncode, 0, result.stderr)
                args = json.loads(result.stdout)
                adapter = next(arg.split("=", 1)[1].split(",") for arg in args if arg.startswith("--agent-args="))
                flag, name = ("--account-pool", pool) if pool else ("--account", "existing-preset")
                self.assertEqual(adapter[adapter.index(flag) + 1], name)
                self.assertNotIn("--account" if pool else "--account-pool", adapter)
                self.assertEqual(adapter[adapter.index("--backend") + 1], backend)
                self.assertEqual(adapter[adapter.index("--session-scope") + 1], "a" * 64)

    def test_pool_does_not_require_a_single_account_and_rejects_delimiters(self):
        result = self.launch(BUZZ_AGENT_ACCOUNT="", BUZZ_AGENT_ACCOUNT_POOL="codex")
        self.assertEqual(result.returncode, 0, result.stderr)
        result = self.launch(BUZZ_AGENT_ACCOUNT_POOL="codex,--backend,claude")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no commas", result.stderr)

    def test_persistent_turn_fits_inside_bridge_deadline(self):
        dropin = LAUNCHER.parent / "systemd/buzz-slopd-codex@astra-persistent.service.d/timeouts.conf"
        env = dict(line.removeprefix("Environment=").split("=", 1)
                   for line in dropin.read_text().splitlines() if line.startswith("Environment="))
        result = self.launch(BUZZ_AGENT_ACCOUNT_POOL="codex-astra-persistent", **env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--turn-timeout,86400", result.stdout)
        self.assertGreaterEqual(int(env["BUZZ_ACP_IDLE_TIMEOUT"]), 86400)
        self.assertGreater(int(env["BUZZ_ACP_MAX_TURN_DURATION"]), 86400)
        self.assertNotIn("--turn-timeout", self.launch().stdout)
        for value in ("0", "-1", "1,--backend,claude"):
            self.assertNotEqual(self.launch(BUZZ_AGENT_TURN_TIMEOUT_SECS=value).returncode, 0)

    def test_opencode_overrides_reach_only_the_intended_backend(self):
        for service in ("slopd-opencode", "zai"):
            unit = LAUNCHER.parent / f"systemd/buzz-{service}-agent.service"
            line = next(line for line in unit.read_text().splitlines() if "OPENCODE_CONFIG_CONTENT=" in line)
            content = shlex.split(line)[0].split("=", 2)[2]
            config = json.loads(content)
            self.assertEqual(config["model"], "zai-coding-plan/glm-5.4")
            if service == "zai":
                self.assertEqual(config["small_model"], config["model"])
                self.assertEqual(config["agent"]["build"], {"model": config["model"], "variant": "max"})
                settings = config["provider"]["zai-coding-plan"]["models"]["glm-5.4"]
                self.assertEqual(settings["options"]["reasoningEffort"], "max")
            else:
                self.assertEqual(config["small_model"], "zai-coding-plan/glm-5.3-flash")
                for backend in ("opencode", "codex"):
                    result = self.launch(BUZZ_AGENT_BACKEND=backend, OPENCODE_CONFIG_CONTENT=content)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual("--inherit-env,OPENCODE_CONFIG_CONTENT" in result.stdout, backend == "opencode")


if __name__ == "__main__":
    unittest.main()
