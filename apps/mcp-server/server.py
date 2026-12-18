"""Read-only MCP adapter for the latest locally validated Atlas snapshot."""
import json
import os
import platform
from datetime import datetime, timezone
from pathlib import Path

from mcp.server import MCPServer

server = MCPServer("Atlas Trading MCP")


def snapshot_path() -> Path:
    override = os.environ.get("ATLAS_TRADING_HOME")
    if override:
        directory = Path(override).expanduser()
    elif platform.system() == "Darwin":
        directory = Path.home() / "Library" / "Application Support" / "Atlas Trading"
    elif platform.system() == "Windows":
        directory = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "Atlas Trading"
    else:
        directory = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "atlas-trading"
    return directory / "latest-atlas-snapshot.json"


def load_snapshot() -> dict | None:
    try:
        file = snapshot_path()
        if file.stat().st_size > 1_000_000:
            return None
        data = json.loads(file.read_text(encoding="utf-8"))
        if data.get("schema") != "atlas.portfolio-snapshot.v1" or not isinstance(data.get("positions"), list) or len(data["positions"]) > 300:
            return None
        datetime.fromisoformat(data["capturedAt"].replace("Z", "+00:00"))
        datetime.fromisoformat(data["receivedAt"].replace("Z", "+00:00"))
        return data
    except (OSError, ValueError, TypeError):
        return None


@server.tool()
def get_atlas_connection_status() -> str:
    """Report whether a recent locally captured Atlas snapshot exists."""
    data = load_snapshot()
    if not data:
        return json.dumps({"connected": False, "reason": "No validated local Atlas snapshot"})
    captured = datetime.fromisoformat(data["capturedAt"].replace("Z", "+00:00"))
    received = datetime.fromisoformat(data["receivedAt"].replace("Z", "+00:00"))
    now = datetime.now(timezone.utc)
    age_seconds = (now - captured).total_seconds()
    receive_age_seconds = (now - received).total_seconds()
    stale = age_seconds < 0 or receive_age_seconds < 0 or age_seconds > 30 or receive_age_seconds > 30
    return json.dumps({"connected": not stale, "stale": stale, "capture_age_seconds": round(max(0, age_seconds), 1), "source_timestamp": None, "source": data["source"]})


@server.tool()
def get_atlas_portfolio_snapshot() -> str:
    """Return the latest validated, visible positions snapshot. Contains no order actions."""
    data = load_snapshot()
    if not data:
        return json.dumps({"available": False, "reason": "No validated local Atlas snapshot"})
    return json.dumps({"available": True, "snapshot": data}, ensure_ascii=False)


if __name__ == "__main__":
    server.run()
