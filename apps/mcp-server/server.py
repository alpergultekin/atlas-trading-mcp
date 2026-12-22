"""Read-only MCP adapter for the latest locally validated Atlas snapshot."""
import json
import math
import os
import platform
import re
from datetime import datetime, timezone
from pathlib import Path

try:
    from mcp.server import MCPServer
except ImportError:
    # Keep local development compatible with the pre-v2 official SDK.
    from mcp.server.fastmcp import FastMCP as MCPServer

server = MCPServer("Atlas Trading MCP")


def data_directory() -> Path:
    override = os.environ.get("ATLAS_TRADING_HOME")
    if override:
        directory = Path(override).expanduser()
    elif platform.system() == "Darwin":
        directory = Path.home() / "Library" / "Application Support" / "Atlas Trading"
    elif platform.system() == "Windows":
        directory = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "Atlas Trading"
    else:
        directory = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "atlas-trading"
    return directory


def load_snapshot(filename: str, schema: str, list_key: str, source: str | tuple[str, ...]) -> dict | None:
    try:
        file = data_directory() / filename
        if file.stat().st_size > 1_000_000:
            return None
        data = json.loads(file.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return None
        allowed_sources = source if isinstance(source, tuple) else (source,)
        if data.get("schema") != schema or data.get("source") not in allowed_sources or not isinstance(data.get(list_key), list) or len(data[list_key]) > 300:
            return None
        captured = datetime.fromisoformat(data["capturedAt"].replace("Z", "+00:00"))
        received = datetime.fromisoformat(data["receivedAt"].replace("Z", "+00:00"))
        if captured.utcoffset() is None or received.utcoffset() is None:
            return None
        if schema == "atlas.quote-snapshot.v1":
            for quote in data["quotes"]:
                if not isinstance(quote, dict) or not isinstance(quote.get("symbol"), str) or not re.fullmatch(r"[A-Z][A-Z0-9.-]{0,11}", quote["symbol"]):
                    return None
                price = quote.get("price")
                if isinstance(price, bool) or not isinstance(price, (int, float)) or not math.isfinite(price) or price <= 0:
                    return None
                if quote.get("market") not in (None, "US", "BIST") or quote.get("currency") not in (None, "USD", "TRY"):
                    return None
                change = quote.get("change")
                if change is not None and (isinstance(change, bool) or not isinstance(change, (int, float)) or not math.isfinite(change)):
                    return None
                if quote.get("changeUnit") not in (None, "value", "percent"):
                    return None
        return data
    except (OSError, ValueError, TypeError, KeyError):
        return None


def portfolio_snapshot() -> dict | None:
    return load_snapshot("latest-atlas-snapshot.json", "atlas.portfolio-snapshot.v1", "positions", "midas-atlas-visible-table")


def quote_snapshot() -> dict | None:
    return load_snapshot("latest-atlas-quotes.json", "atlas.quote-snapshot.v1", "quotes", ("midas-atlas-visible-quote-table", "midas-atlas-visible-watchlist"))


def freshness(data: dict) -> dict:
    captured = datetime.fromisoformat(data["capturedAt"].replace("Z", "+00:00"))
    received = datetime.fromisoformat(data["receivedAt"].replace("Z", "+00:00"))
    now = datetime.now(timezone.utc)
    age_seconds = (now - captured).total_seconds()
    receive_age_seconds = (now - received).total_seconds()
    stale = age_seconds < 0 or receive_age_seconds < 0 or age_seconds > 30 or receive_age_seconds > 30
    return {"connected": not stale, "stale": stale, "capture_age_seconds": round(max(0, age_seconds), 1), "source_timestamp": None}


@server.tool()
def get_atlas_connection_status() -> str:
    """Report freshness of locally captured Atlas positions and watchlist quotes."""
    portfolio = portfolio_snapshot()
    quotes = quote_snapshot()
    if not portfolio and not quotes:
        return json.dumps({"connected": False, "reason": "No validated local Atlas snapshot"})
    portfolio_status = freshness(portfolio) if portfolio else {"available": False}
    quote_status = freshness(quotes) if quotes else {"available": False}
    active_statuses = [item for item in (portfolio_status, quote_status) if item.get("available", True)]
    connected = any(item.get("connected", False) for item in active_statuses)
    return json.dumps({
        "connected": connected,
        "stale": bool(active_statuses) and not connected,
        "source_timestamp": None,
        "portfolio": portfolio_status,
        "watchlist_quotes": quote_status
    })


@server.tool()
def get_atlas_portfolio_snapshot() -> str:
    """Return the latest validated, visible positions snapshot. Contains no order actions."""
    data = portfolio_snapshot()
    if not data:
        return json.dumps({"available": False, "reason": "No validated local Atlas snapshot"})
    return json.dumps({"available": True, "snapshot": data}, ensure_ascii=False)


@server.tool()
def get_atlas_watchlist_quotes() -> str:
    """Return the latest locally captured, visible Atlas watchlist quotes. Captured time is not the market source timestamp."""
    data = quote_snapshot()
    if not data:
        return json.dumps({"available": False, "reason": "No validated local Atlas watchlist quote snapshot"})
    status = freshness(data)
    return json.dumps({"available": True, **status, "snapshot": data}, ensure_ascii=False)


if __name__ == "__main__":
    server.run()
