"""Safe edits of projects.json: validate first, replace atomically, keep the previous version.

    nyrosoft-status registry list
    nyrosoft-status registry validate [FILE]
    nyrosoft-status registry apply MANIFEST.json        upsert a project and its components (idempotent)
    nyrosoft-status registry add-service --project ID --id ID --kind bot --name-uz … --name-ru …
                                         --desc-uz … --desc-ru … --check '{"type": "systemd", "unit": "x.service"}'
    nyrosoft-status registry retire ID                  stop monitoring; the history stays
    nyrosoft-status deploy-check PROJECT                the last step of every deploy (see README)

A manifest is one project object as in projects.json (id, name, description, url, kind,
domains, units, ports, components). Components are matched by id: a known id is updated,
a new one is added with "added" = today, ones the manifest does not mention are left alone
(pass --retire-missing to retire them). Running the same apply twice changes nothing.
"""
from __future__ import annotations

import fcntl
import json
import os
import shutil
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

import statuspage as sp

HISTORY_KEEP = 30


def history_dir(path: Path) -> Path:
    return path.parent / ".registry-history"


@contextmanager
def locked(path: Path):
    """One writer at a time (deploy scripts may run in parallel)."""
    lock = path.parent / ".projects.lock"
    with open(lock, "w") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def read(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def write(path: Path, data: dict) -> bool:
    """Validate, keep the old file in .registry-history/, replace atomically. False when nothing changed."""
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return False
    fd, temporary = tempfile.mkstemp(prefix=".projects.", suffix=".json", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        sp.load_registry(Path(temporary))  # raises ValueError: the live file is never touched
        if path.exists():
            history = history_dir(path)
            history.mkdir(exist_ok=True)
            shutil.copy2(path, history / f"projects-{datetime.now().strftime('%Y%m%dT%H%M%S')}.json")
            for old in sorted(history.glob("projects-*.json"))[:-HISTORY_KEEP]:
                old.unlink()
        os.chmod(temporary, 0o644)
        os.replace(temporary, path)
        return True
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def upsert_project(data: dict, manifest: dict, *, retire_missing: bool = False, today: str | None = None) -> list[str]:
    """Merge one project manifest into the registry dict. Returns what changed, for the log."""
    today = today or datetime.now().strftime("%Y-%m-%d")
    changes: list[str] = []
    pid = manifest.get("id")
    projects = data.setdefault("projects", [])
    project = next((p for p in projects if p.get("id") == pid), None)
    if project is None:
        project = {"id": pid, "components": []}
        projects.insert(max(0, len(projects) - 1) if projects and projects[-1].get("kind") == "shared" else len(projects),
                        project)
        changes.append(f"+ project {pid}")
    for key, value in manifest.items():
        if key in ("id", "components"):
            continue
        if project.get(key) != value:
            project[key] = value
            changes.append(f"~ project {pid}.{key}")
    known = {c.get("id"): c for c in project.setdefault("components", [])}
    owner = {c.get("id"): p.get("id") for p in projects for c in p.get("components", [])}
    for component in manifest.get("components") or []:
        cid = component.get("id")
        if owner.get(cid) not in (None, pid):
            raise ValueError(f"component id {cid} already belongs to project {owner[cid]}")
        if cid in known:
            merged = {**component, "added": known[cid].get("added", component.get("added", today))}
            if merged != known[cid]:
                known[cid].clear()
                known[cid].update(merged)
                changes.append(f"~ {pid}/{cid}")
        else:
            project["components"].append({**component, "added": component.get("added", today)})
            changes.append(f"+ {pid}/{cid}")
    if retire_missing:
        listed = {c.get("id") for c in manifest.get("components") or []}
        for cid, component in known.items():
            if cid not in listed and component.get("status") != "retired":
                component["status"] = "retired"
                changes.append(f"- {pid}/{cid} (retired, history kept)")
    return changes


def retire(data: dict, cid: str) -> list[str]:
    for project in data.get("projects", []):
        for component in project.get("components", []):
            if component.get("id") == cid:
                if component.get("status") == "retired":
                    return []
                component["status"] = "retired"
                return [f"- {project['id']}/{cid} (retired, history kept)"]
    raise ValueError(f"no component {cid}")


def command(args, path: Path, out=print) -> int:
    action = args.registry_action
    try:
        if action == "validate":
            target = Path(args.file) if args.file else path
            site, groups, components, planned = sp.load_registry(target)
            out(f"✓ {target}: {len(groups)} projects, {len(components)} active components"
                + (f", {len(planned)} planned" if planned else ""))
            return 0
        if action == "list":
            data = read(path)
            for project in data.get("projects", []):
                out(f"{project['id']}  ({project.get('kind', 'project')})  {project.get('name', {}).get('uz', '')}")
                for c in project.get("components", []):
                    types = "+".join(ch.get("type", "?") for ch in (c.get("checks") or [c.get("check", {})]))
                    out(f"  {c['id']:<28} {c.get('kind', '?'):<10} {types:<20} {c.get('status', 'active')}")
            return 0
        with locked(path):
            data = read(path)
            if action == "apply":
                manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
                changes = upsert_project(data, manifest, retire_missing=args.retire_missing)
            elif action == "add-service":
                component = {"id": args.id, "kind": args.kind,
                             "name": {"uz": args.name_uz, "ru": args.name_ru},
                             "description": {"uz": args.desc_uz, "ru": args.desc_ru},
                             "checks": [json.loads(c) for c in args.check]}
                for key in ("icon", "criticality"):
                    if getattr(args, key):
                        component[key] = getattr(args, key)
                manifest = {"id": args.project, "components": [component]}
                if args.project_name_uz:
                    manifest.update(name={"uz": args.project_name_uz, "ru": args.project_name_ru or args.project_name_uz},
                                    description={"uz": args.project_desc_uz or args.project_name_uz,
                                                 "ru": args.project_desc_ru or args.project_desc_uz or args.project_name_uz},
                                    kind=args.project_kind)
                changes = upsert_project(data, manifest)
            elif action == "retire":
                changes = retire(data, args.id)
            else:
                raise ValueError(f"unknown action {action}")
            changed = write(path, data)
    except (ValueError, json.JSONDecodeError, OSError) as exc:
        out(f"✗ {exc}")
        out("  projects.json was not changed.")
        return 2
    for line in changes:
        out(line)
    out("✓ projects.json updated; the running monitor picks it up within a minute." if changed
        else "✓ nothing to change.")
    return 0


def add_parser(actions) -> None:
    registry = actions.add_parser("registry", help="list, validate and edit projects.json safely")
    sub = registry.add_subparsers(dest="registry_action", metavar="list|validate|apply|add-service|retire",
                                  required=True)
    sub.add_parser("list", help="projects and components")
    validate = sub.add_parser("validate", help="check a registry file (default: projects.json)")
    validate.add_argument("file", nargs="?")
    apply = sub.add_parser("apply", help="upsert one project from a manifest file")
    apply.add_argument("manifest")
    apply.add_argument("--retire-missing", action="store_true", help="retire components the manifest omits")
    add = sub.add_parser("add-service", help="upsert one component")
    add.add_argument("--project", required=True)
    add.add_argument("--id", required=True)
    add.add_argument("--kind", required=True, choices=sp.KINDS)
    add.add_argument("--name-uz", required=True)
    add.add_argument("--name-ru", required=True)
    add.add_argument("--desc-uz", required=True)
    add.add_argument("--desc-ru", required=True)
    add.add_argument("--check", action="append", required=True, help="JSON, repeatable")
    add.add_argument("--icon")
    add.add_argument("--criticality", choices=sp.CRITICALITY)
    add.add_argument("--project-name-uz", help="creates the project when it is new")
    add.add_argument("--project-name-ru")
    add.add_argument("--project-desc-uz")
    add.add_argument("--project-desc-ru")
    add.add_argument("--project-kind", default="project", choices=sp.GROUP_KINDS)
    retired = sub.add_parser("retire", help="stop monitoring a component; its history stays")
    retired.add_argument("id")


def deploy_check(project: str, public_file: Path, registry: Path, *, wait: float = 150.0, out=print,
                 sleep=time.sleep) -> int:
    """Last step of a deploy: the project is registered and the running monitor reports every component.

    Exit 0: all components observed and up. 1: observed but not all up, or not observed in time. 2: not registered."""
    try:
        _, groups, components, _ = sp.load_registry(registry)
    except ValueError as exc:
        out(f"✗ projects.json: {exc}")
        return 2
    mine = [c for c in components if c.group == project]
    if not any(g.id == project for g in groups) or not mine:
        out(f"✗ project {project} has no active components in projects.json. Register it first:")
        out("  nyrosoft-status registry apply <manifest.json>   (README.md, «Yangi loyiha qo'shish»)")
        return 2
    changed_at = registry.stat().st_mtime
    deadline = time.time() + wait
    while True:
        try:
            document = json.loads(public_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            document = {}
        rows = {c.get("id"): c for c in document.get("components", [])}
        checked = document.get("last_check_at")
        fresh = checked and datetime.fromisoformat(checked).timestamp() > changed_at
        seen = [c for c in mine if c.id in rows and rows[c.id].get("status") != "unknown"]
        if fresh and len(seen) == len(mine):
            break
        if time.time() >= deadline:
            out(f"✗ the monitor has not reported every component of {project} within {wait:.0f} s "
                f"({len(seen)}/{len(mine)}). Is nyrosoft-status.service running? journalctl -u nyrosoft-status")
            return 1
        sleep(5)
    bad = 0
    for component in mine:
        status = rows[component.id]["status"]
        bad += status != "operational"
        out(f"  {'✓' if status == 'operational' else '✗'} {component.id:<28} {status}")
    out(f"{'✓' if not bad else '✗'} {project}: {len(mine) - bad}/{len(mine)} working on {sp.SITE_URL}")
    return 1 if bad else 0
