"""Code tree and data path hashing helpers."""

from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path
from typing import Iterable


def _run_git(cwd: Path, args: list[str]) -> bytes | None:
    try:
        return subprocess.run(
            ["git", *args],
            cwd=str(cwd),
            capture_output=True,
            check=True,
            timeout=15,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return None


def _hash_code_files(hasher: "hashlib._Hash", root: Path, files: Iterable[Path]) -> None:
    for path in sorted(files):
        rel = os.fsencode(path.relative_to(root).as_posix())
        if path.is_symlink():
            hasher.update(b"\0link\0" + rel + b"\0" + os.fsencode(os.readlink(path)) + b"\0")
        elif path.is_file():
            hasher.update(rel + b"\0")
            _hash_file(hasher, path)


def hash_code_tree(cwd: str | os.PathLike[str] | None = None) -> str:
    """Hash a Git root's revision and changes, or a staged job's own files."""
    root = (Path(cwd) if cwd is not None else Path.cwd()).resolve()
    receipt = os.environ.get("MULAGENT_RECEIPT_DIR")
    output = (root / receipt).resolve() if receipt else None
    if output == root or (output and not output.is_relative_to(root)):
        output = None

    def included(path: Path) -> bool:
        parts = path.relative_to(root).parts
        return not (
            ".git" in parts
            or "__pycache__" in parts
            or ".mulagent-output" in parts
            or (output and path.is_relative_to(output))
        )

    hasher = hashlib.sha256()
    top = _run_git(root, ["rev-parse", "--show-toplevel"])
    if top and Path(os.fsdecode(top.rstrip(b"\r\n"))).resolve() == root:
        exclusions = [":(exclude,glob)**/.mulagent-output/**", ":(exclude,glob)**/__pycache__/**"]
        if output:
            exclusions.append(":(exclude,literal)" + output.relative_to(root).as_posix())
        head = _run_git(root, ["rev-parse", "--verify", "HEAD"])
        if head:
            commit = head.decode("ascii").strip()
            if _run_git(root, ["status", "--porcelain", "--", *exclusions]) == b"":
                return commit
            diff = _run_git(root, ["diff", "HEAD", "--binary", "--no-ext-diff", "--", *exclusions])
            others = _run_git(
                root, ["ls-files", "--others", "--exclude-standard", "-z", "--", *exclusions]
            )
            if diff is not None and others is not None:
                paths = (root / os.fsdecode(name) for name in others.split(b"\0") if name)
                hasher.update(commit.encode("ascii") + b"\0diff\0" + diff)
                _hash_code_files(hasher, root, paths)
                return f"{commit[:12]}+dirty-{hasher.hexdigest()[:12]}"

        # An unborn HEAD or unavailable diff still needs Git's ignore rules.
        listing = _run_git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
        if listing is None:
            raise OSError("Could not list Git worktree files")
        files = (root / os.fsdecode(name) for name in listing.split(b"\0") if name)
    else:
        files = root.rglob("*")
    _hash_code_files(hasher, root, (path for path in files if included(path)))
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
