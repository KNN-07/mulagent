"""Code tree and data path hashing helpers."""

from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path
from typing import Iterable


def _run_git(cwd: Path, args: list[str]) -> subprocess.CompletedProcess[bytes] | None:
    try:
        return subprocess.run(
            ["git", *args],
            cwd=str(cwd),
            capture_output=True,
            check=False,
            timeout=15,
        )
    except (OSError, subprocess.SubprocessError):
        return None


def hash_code_tree(cwd: str | os.PathLike[str] | None = None) -> str:
    """Use HEAD only for a clean repository root, otherwise hash the files under cwd."""
    root = (Path(cwd) if cwd is not None else Path.cwd()).resolve()
    top = _run_git(root, ["rev-parse", "--show-toplevel"])
    if (
        top is not None
        and top.returncode == 0
        and Path(os.fsdecode(top.stdout.rstrip(b"\r\n"))).resolve() == root
    ):
        status = _run_git(root, ["status", "--porcelain"])
        if status is not None and status.returncode == 0 and not status.stdout:
            head = _run_git(root, ["rev-parse", "HEAD"])
            if head is not None and head.returncode == 0:
                return head.stdout.decode("ascii").strip()

    hasher = hashlib.sha256()
    if root.exists():
        files = sorted(
            p for p in root.rglob("*") if p.is_file() and ".git" not in p.parts and "__pycache__" not in p.parts
        )
        for path in files:
            rel = path.relative_to(root).as_posix()
            hasher.update(rel.encode("utf-8"))
            hasher.update(b"\0")
            with path.open("rb") as fh:
                while chunk := fh.read(65536):
                    hasher.update(chunk)
            hasher.update(b"\0")
    return f"tree-{hasher.hexdigest()[:16]}"


def hash_data_paths(paths: Iterable[str | os.PathLike[str]]) -> str | None:
    """Compute a deterministic SHA-256 digest over one or more files or directories."""
    normalized = sorted(str(Path(p)) for p in paths if str(p).strip())
    if not normalized:
        return None

    hasher = hashlib.sha256()
    for raw in normalized:
        target = Path(raw)
        hasher.update(raw.encode("utf-8"))
        hasher.update(b"\0")
        if not target.exists():
            hasher.update(b"MISSING\0")
            continue
        if target.is_file():
            _hash_file(hasher, target)
        elif target.is_dir():
            for child in sorted(p for p in target.rglob("*") if p.is_file()):
                rel = child.relative_to(target).as_posix()
                hasher.update(rel.encode("utf-8"))
                hasher.update(b"\0")
                _hash_file(hasher, child)
    return hasher.hexdigest()[:16]


def _hash_file(hasher: "hashlib._Hash", path: Path) -> None:
    with path.open("rb") as fh:
        while chunk := fh.read(65536):
            hasher.update(chunk)
    hasher.update(b"\0")
