#!/usr/bin/env python3
"""Sync hprof profiles into Orca bots named after them.

Python equivalent of scripts/orca-bot-skills.ts; both produce identical bot skill folders and
marker files. Standard library only (Python 3.9+).

An Orca bot keeps its abilities as real folders in ~/.orca/bots/<name>/skills/ and Orca links them
for the agent the bot runs on; it ignores symlinked skill folders. So each profile's selected
skills are copied there. Re-run to re-sync after a skill or profile changes.

Only folders recorded in skills/.hprof-managed.json are replaced or removed; a skill folder the
bot already had is never overwritten. Bots are created through Orca: --propose runs
`orca bot create --offer` (from an Orca bot's chat) for every profile without a bot, and nothing
exists until the owner presses Create bot.

    python3 scripts/orca_bot_skills.py (--all | --profile NAME ...) [--propose [--agent claude]] [--dry-run]
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import unicodedata
from pathlib import Path

MARKER = ".hprof-managed.json"
SKILL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


def die(message):
    print(f"orca-bot-skills: {message}", file=sys.stderr)
    sys.exit(1)


def bot_folder_name(name):
    """Orca's folder name for a bot's display name (shared/bots/bot-folder-name.js, Orca 1.4.299)."""
    text = unicodedata.normalize("NFKD", name).lower()
    text = "".join(ch for ch in text if not unicodedata.category(ch).startswith("M"))
    slug = re.sub(r"[^a-z0-9]+", "-", text).strip("-")[:40].rstrip("-")
    if not slug:
        return "bot"
    return f"{slug}-bot" if re.match(r"^(con|prn|aux|nul|com\d|lpt\d)$", slug) else slug


def run(cmd, args):
    try:
        result = subprocess.run([cmd, *args], capture_output=True, text=True)
    except OSError as error:
        die(f"{cmd} could not run: {error}")
    if result.returncode != 0:
        die(f"{cmd} {args[0]} failed: {(result.stderr or result.stdout).strip()}")
    return result.stdout


def marker_text(value):
    """Match JavaScript's JSON.stringify(value, null, 2) plus a trailing newline."""
    return json.dumps(value, indent=2, ensure_ascii=False) + "\n"


def main():
    # Report lines end in "\n" on every platform, as in the Bun version (Windows text streams default to "\r\n").
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(newline="\n")
    parser = argparse.ArgumentParser(description="Copy hprof profile skills into Orca bots named after them.")
    parser.add_argument("--profile", action="append", default=[])
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--propose", action="store_true",
                        help="from an Orca bot chat, propose a bot for each profile that has none")
    parser.add_argument("--agent", default="claude", help="agent a proposed bot runs on (default: claude)")
    parser.add_argument("--bots-dir", help="Orca bot homes (default: ~/.orca/bots)")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if not args.all and not args.profile:
        parser.print_usage()
        sys.exit(2)

    hprof_bin = os.environ.get("HPROF_BIN", "hprof")
    orca_bin = os.environ.get("ORCA_CLI_COMMAND", "orca")
    bots_dir = Path(os.path.abspath(args.bots_dir)) if args.bots_dir else Path.home() / ".orca" / "bots"

    if os.environ.get("HPROF_CONFIG"):
        registration = Path(os.path.abspath(os.environ["HPROF_CONFIG"]))
    else:
        config = os.environ.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
        registration = Path(os.path.abspath(Path(config) / "hprof" / "default.json"))
    if not registration.exists():
        die(f"no registered hprof configuration at {registration}; run hprof register first")
    manifest_path = json.loads(registration.read_text("utf-8"))["manifest"]
    manifest_profiles = json.loads(Path(manifest_path).read_text("utf-8")).get("profiles", {})
    profiles = list(manifest_profiles) if args.all else args.profile
    for profile in profiles:
        if profile not in manifest_profiles:
            die(f"profile {json.dumps(profile)} is not in {manifest_path}")

    failed = False
    for profile in profiles:
        home = bots_dir / bot_folder_name(profile)
        if not home.exists():
            if not args.propose:
                print(f'{profile}: no bot at {home}; create one named "{profile}" in Orca '
                      "(or re-run with --propose from a bot chat)")
                continue
            purpose = manifest_profiles[profile].get("purpose") or f"Work as the {profile} harness profile"
            cmd = ["bot", "create", "--offer", "--name", profile, "--purpose", purpose, "--agent", args.agent, "--json"]
            if args.dry_run:
                print(f"{profile}: would propose: {orca_bin} {' '.join(cmd)}")
            else:
                run(orca_bin, cmd)
                print(f"{profile}: proposed a bot; press Create bot in the chat, then re-run to copy its skills")
            continue

        skills_dir = home / "skills"
        marker_file = skills_dir / MARKER
        managed = json.loads(marker_file.read_text("utf-8")) if marker_file.exists() else {"profile": profile, "skills": {}}
        wanted = []
        for skill in json.loads(run(hprof_bin, ["resolve", manifest_path, profile, "--json"]))["selected"]:
            if not SKILL_NAME.match(skill["name"]):
                die(f"skill name {json.dumps(skill['name'])} in {profile} is not a safe folder name")
            wanted.append(skill)
        nxt = {"profile": profile, "skills": {}}
        changes = []

        for skill in wanted:
            name = skill["name"]
            dest = skills_dir / name
            owned = name in managed["skills"]
            if dest.exists() and not owned:
                print(f"{profile}: kept the bot's own {name}; not replaced", file=sys.stderr)
                failed = True
                continue
            nxt["skills"][name] = skill["fingerprint"]
            if owned and managed["skills"][name] == skill["fingerprint"] and dest.exists():
                continue
            changes.append(f"{'update' if dest.exists() else 'add'} {name}")
            if args.dry_run:
                continue
            skills_dir.mkdir(parents=True, exist_ok=True)
            # Orca's scanner skips dot folders, so a half-written copy is never loaded.
            staging = skills_dir / f".hprof-staging-{name}"
            shutil.rmtree(staging, ignore_errors=True)
            shutil.copytree(skill["path"], staging, symlinks=False, ignore=shutil.ignore_patterns(".git"))
            shutil.rmtree(dest, ignore_errors=True)
            staging.rename(dest)
        for name in managed["skills"]:
            if name in nxt["skills"]:
                continue
            changes.append(f"remove {name}")
            if not args.dry_run:
                shutil.rmtree(skills_dir / name, ignore_errors=True)

        text = marker_text(nxt)
        marker_changed = not marker_file.exists() or marker_file.read_text("utf-8") != text
        if not changes and not marker_changed:
            print(f"{profile}: unchanged ({len(wanted)} skills)")
            continue
        if not args.dry_run:
            # newline="\n": byte-identical to the Bun version's marker on Windows too (write_text gains newline= only in 3.10).
            with open(marker_file, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(text)
        print(f"{profile}: {'would ' if args.dry_run else ''}{', '.join(changes) if changes else 'record managed skills'}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
