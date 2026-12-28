#!/usr/bin/env python3
"""Pin the named Buzz accounts and their failover pools in slopd."""

import json
import os
from pathlib import Path
import sys
import tempfile
import tomllib

BEGIN = "# BEGIN BUZZ CODEX PRESETS"
END = "# END BUZZ CODEX PRESETS"
MODELS = {
    "sol": ("gpt-6.2-sol", ("medium", "xhigh")),
    "astra": ("gpt-6.3-astra", ("medium", "xhigh", "persistent")),
}


def presets():
    for family, (model, efforts) in MODELS.items():
        for effort in efforts:
            yield f"{family}-{effort}", model, effort


def pinned_account(source, model, effort):
    executable = source["executable"]
    args = [executable] if isinstance(executable, str) else executable[:]

    def is_pin(override):
        return override.partition("=")[0].strip() in ("model", "model_reasoning_effort")

    # Retain authentication, sandbox, hooks and host-specific CLI options.
    pinned = args[:1]
    index = 1
    while index < len(args):
        arg = args[index]
        if arg in ("--model", "-m"):
            index += 2
            continue
        if arg.startswith(("--model=", "-m")):
            index += 1
            continue
        if arg in ("-c", "--config") and index + 1 < len(args):
            if not is_pin(args[index + 1]):
                pinned.extend(args[index:index + 2])
            index += 2
            continue
        if arg.startswith("--config=") and is_pin(arg.removeprefix("--config=")):
            index += 1
            continue
        if arg.startswith("-c") and is_pin(arg[2:].removeprefix("=")):
            index += 1
            continue
        pinned.append(arg)
        index += 1
    return {
        **source,
        "backend": "codex",
        "executable": pinned + ["--model", model, "-c", f'model_reasoning_effort="{effort}"'],
    }


def configure(path):
    original = path.read_text()
    text = original
    if BEGIN in text:
        before, managed = text.split(BEGIN, 1)
        _, after = managed.split(END, 1)
        text = before.rstrip() + after
    config = tomllib.loads(text)
    pools = config.get("account_pools", {})
    members = pools.get("codex", {}).get("accounts", [])
    lines = [BEGIN]
    for preset, model, effort in presets():
        name = f"codex-{preset}"
        generated = {}
        for member in dict.fromkeys(["codex", *members]):
            account_name = name if member == "codex" else f"{name}-{member.removeprefix('codex-')}"
            if account_name in config["accounts"]:
                raise ValueError(f"Refusing to overwrite unmanaged account {account_name}")
            generated[member] = account_name
            account = pinned_account(config["accounts"][member], model, effort)
            lines.append(f"\n[accounts.{json.dumps(account_name)}]")
            for key, value in account.items():
                # These account fields are strings, booleans or argv arrays.
                lines.append(f"{json.dumps(key)} = {json.dumps(value)}")
        if members:
            if name in pools:
                raise ValueError(f"Refusing to overwrite unmanaged pool {name}")
            lines.append(f"\n[account_pools.{name}]")
            lines.append(f"accounts = {json.dumps([generated[m] for m in members])}")
    lines.append(END)
    updated = text.rstrip() + "\n\n" + "\n".join(lines) + "\n"
    tomllib.loads(updated)
    if original == updated:
        return
    backup = path.with_name(path.name + ".before-codex-presets")
    if not backup.exists():
        with open(backup, "x", opener=lambda p, f: os.open(p, f, 0o600)) as stream:
            stream.write(original)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        stream.write(updated)
    try:
        os.chmod(temporary, path.stat().st_mode & 0o777)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    configure(Path(sys.argv[1]))
    for spec in presets():
        print(*spec)
