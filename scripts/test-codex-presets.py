#!/usr/bin/env python3
"""Exercise the production slopd preset configuration writer."""

import importlib.util
from pathlib import Path
import tempfile
import tomllib
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "deploy/private-host/configure-codex-presets.py"
spec = importlib.util.spec_from_file_location("presets", SCRIPT)
presets = importlib.util.module_from_spec(spec)
spec.loader.exec_module(presets)

SOURCE = '''default_account = "codex"
[accounts.codex]
backend = "codex"
config_dir = "~/private-codex"
executable = ["/opt/codex", "--model", "old", "-c", 'model_reasoning_effort="high"', "--disable", "apps"]
[accounts.claude]
backend = "claude"
executable = "/opt/claude"
[backup]
auto_backup = false
'''


class PresetsTest(unittest.TestCase):
    def test_pins_and_repeat_install_preserve_existing_configuration(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.toml"
            path.write_text(SOURCE)
            presets.configure(path)
            first = path.read_text()
            parsed = tomllib.loads(first)
            original = tomllib.loads(SOURCE)
            for key, value in original.items():
                if key != "accounts":
                    self.assertEqual(parsed[key], value)
            for key, value in original["accounts"].items():
                self.assertEqual(parsed["accounts"][key], value)
            self.assertEqual(len(parsed["accounts"]), 7)
            for family, model, efforts in (
                ("sol", "gpt-6.2-sol", ("medium", "xhigh")),
                ("astra", "gpt-6.3-astra", ("medium", "xhigh", "persistent")),
            ):
                for effort in efforts:
                    account = parsed["accounts"][f"codex-{family}-{effort}"]
                    self.assertEqual(account["config_dir"], "~/private-codex")
                    self.assertEqual(account["executable"], [
                        "/opt/codex", "--disable", "apps", "--model", model,
                        "-c", f'model_reasoning_effort="{effort}"',
                    ])
            presets.configure(path)
            self.assertEqual(path.read_text(), first)
            self.assertEqual(path.with_suffix(".toml.before-codex-presets").read_text(), SOURCE)

    def test_short_and_long_overrides_preserve_other_options(self):
        source = {"executable": [
            "codex", "-mold", "-cmodel=old", "-c=model_reasoning_effort=low",
            "--config", 'model_provider="openai"', "--config=model=old",
            "-c", "check_for_update_on_startup=false",
        ]}
        account = presets.pinned_account(source, "gpt-6.3-astra", "persistent")
        self.assertEqual(account["executable"], [
            "codex", "--config", 'model_provider="openai"',
            "-c", "check_for_update_on_startup=false",
            "--model", "gpt-6.3-astra", "-c", 'model_reasoning_effort="persistent"',
        ])

    def test_existing_presets_upgrade_and_keep_login_order(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.toml"
            path.write_text(SOURCE + '''
# BEGIN BUZZ CODEX PRESETS
[accounts.codex-astra-medium]
executable = ["codex", "--model", "gpt-6-astra"]
# END BUZZ CODEX PRESETS
[accounts."codex-other.example"]
backend = "codex"
config_dir = "~/second-login"
executable = ["/opt/codex", "--model=old", '--config=model_reasoning_effort="low"', "--disable", "apps"]
[account_pools.codex]
accounts = ["codex-other.example", "codex"]
''')
            presets.configure(path)
            first = path.read_text()
            config = tomllib.loads(first)
            pools = config["account_pools"]
            self.assertEqual(len(pools), 6)
            for name in ("codex-astra-persistent", "codex-astra-medium", "codex-sol-xhigh"):
                other = f"{name}-other.example"
                self.assertEqual(pools[name]["accounts"], [other, name])
                primary, secondary = (config["accounts"][a] for a in (name, other))
                self.assertEqual(secondary["config_dir"], "~/second-login")
                self.assertEqual(secondary["executable"], primary["executable"])
                self.assertNotIn("gpt-6-astra", primary["executable"])
            presets.configure(path)
            self.assertEqual(path.read_text(), first)

    def test_unmanaged_pool_collision_leaves_file_untouched(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.toml"
            original = SOURCE + '''
[account_pools.codex]
accounts = ["codex"]
[account_pools.codex-astra-persistent]
accounts = ["codex"]
'''
            path.write_text(original)
            with self.assertRaisesRegex(ValueError, "unmanaged pool"):
                presets.configure(path)
            self.assertEqual(path.read_text(), original)

    def test_unmanaged_name_collision_leaves_file_untouched(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.toml"
            original = SOURCE + '\n[accounts.codex-sol-medium]\nbackend = "codex"\n'
            path.write_text(original)
            with self.assertRaisesRegex(ValueError, "unmanaged account"):
                presets.configure(path)
            self.assertEqual(path.read_text(), original)


if __name__ == "__main__":
    unittest.main()
