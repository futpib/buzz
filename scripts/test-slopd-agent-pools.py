#!/usr/bin/env python3
"""Exercise the production bridge's account/pool argument selection."""

import json
import os
from pathlib import Path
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


if __name__ == "__main__":
    unittest.main()
