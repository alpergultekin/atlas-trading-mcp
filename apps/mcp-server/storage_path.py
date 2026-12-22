"""Atlas Trading data-directory resolution. Keep in lockstep with packages/core/storage-path.mjs."""
from __future__ import annotations

import os
import platform
from pathlib import Path


def _absolute(path: Path) -> Path:
    return Path(os.path.abspath(os.path.normpath(path)))


def data_directory(platform_name: str | None = None, home: str | Path | None = None, env: dict | None = None) -> Path:
    environ = os.environ if env is None else env
    home_path = Path.home() if home is None else Path(home)
    system = platform.system() if platform_name is None else platform_name
    override = environ.get("ATLAS_TRADING_HOME")
    if override:
        override_text = str(override)
        resolved = home_path / override_text[2:] if override_text.startswith("~/") else Path(override_text)
        return _absolute(resolved)
    if system in ("darwin", "Darwin"):
        return home_path / "Library" / "Application Support" / "Atlas Trading"
    if system in ("win32", "Windows"):
        local = environ.get("LOCALAPPDATA") or str(home_path / "AppData" / "Local")
        return Path(local) / "Atlas Trading"
    xdg = environ.get("XDG_DATA_HOME") or str(home_path / ".local" / "share")
    return Path(xdg) / "atlas-trading"
