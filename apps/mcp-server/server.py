"""Read-only MCP adapter for the latest locally validated Atlas snapshot."""
import json
import math
import re
from datetime import datetime, timezone

from storage_path import data_directory

try:
    from mcp.server import MCPServer
except ImportError:
    # Keep local development compatible with the pre-v2 official SDK.
    from mcp.server.fastmcp import FastMCP as MCPServer

server = MCPServer("Atlas Trading MCP")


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


def read_json_file(filename: str):
    try:
        file = data_directory() / filename
        if not file.exists() or file.stat().st_size > 1_000_000:
            return None
        return json.loads(file.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return None


@server.tool()
def get_bot_status() -> str:
    """Read-only paper bot status. Does not start, stop, or change risk limits."""
    state = read_json_file("bot-state.json") or {}
    policy = read_json_file("risk-policy.json") or {}
    ledger = read_json_file("paper-ledger.json") or {}
    return json.dumps({
        "available": True,
        "execution": "paper",
        "liveExecution": "locked",
        "running": bool(state.get("running")),
        "mode": state.get("mode"),
        "killSwitch": bool(policy.get("killSwitch")),
        "cash": ledger.get("cash"),
        "positions": ledger.get("positions") or [],
        "lastReason": state.get("lastReason")
    }, ensure_ascii=False)


@server.tool()
def get_risk_policy() -> str:
    """Read-only user risk policy. MCP cannot change limits or the kill switch."""
    policy = read_json_file("risk-policy.json")
    if not policy:
        return json.dumps({"available": False, "reason": "No saved risk policy"})
    return json.dumps({"available": True, "policy": policy, "writable": False}, ensure_ascii=False)


def conviction_slot_info(source: dict | None) -> dict:
    policy = read_json_file("risk-policy.json") or {}
    ledger = read_json_file("paper-ledger.json") or {}
    conviction = source.get("conviction") if isinstance(source, dict) and isinstance(source.get("conviction"), dict) else {}
    positions = ledger.get("positions") if isinstance(ledger.get("positions"), list) else []
    min_score = conviction.get("minConvictionScore", policy.get("minConvictionScore", 65))
    max_slots = conviction.get("maxConcurrentPositions", policy.get("maxConcurrentPositions", 1))
    open_positions = conviction.get("openPositions", len(positions))
    enabled = conviction.get("enabled")
    if enabled is None:
        enabled = policy.get("convictionEnabled", True) is not False
    return {
        "enabled": bool(enabled),
        "minConvictionScore": min_score,
        "maxConcurrentPositions": max_slots,
        "openPositions": open_positions,
        "selectedSymbol": conviction.get("selectedSymbol"),
        "passedFilters": conviction.get("passedFilters"),
        "checks": conviction.get("checks") or [],
        "verdict": conviction.get("verdict")
    }


def read_jsonl_tail(filename: str, limit: int = 200) -> list:
    try:
        file = data_directory() / filename
        if not file.exists() or file.stat().st_size > 2_000_000:
            return []
        rows = []
        for line in file.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue
        return rows[-limit:]
    except OSError:
        return []


@server.tool()
def get_stock_candidates() -> str:
    """Read-only paper research candidates and market regime. Does not place orders."""
    saved = read_json_file("research-candidates.json")
    if isinstance(saved, dict) and isinstance(saved.get("candidates"), list):
        return json.dumps({
            "available": True,
            "execution": "paper",
            "liveExecution": "locked",
            "regime": saved.get("regime"),
            "regimeDetail": saved.get("regimeDetail"),
            "candidates": saved.get("candidates")[:20],
            "generatedAt": saved.get("generatedAt")
        }, ensure_ascii=False)
    policy = read_json_file("risk-policy.json") or {}
    quotes = quote_snapshot() or {}
    symbols = []
    for item in (policy.get("allowedSymbols") or []) + [quote.get("symbol") for quote in quotes.get("quotes") or []]:
        if isinstance(item, str) and item not in symbols:
            symbols.append(item)
    return json.dumps({
        "available": False,
        "reason": "Aday taraması henüz yerel panoda çalışmadı",
        "execution": "paper",
        "liveExecution": "locked",
        "symbols": symbols[:40]
    }, ensure_ascii=False)


@server.tool()
def get_postmortem_summary() -> str:
    """Read-only nightly paper post-mortem. Does not change the ledger or risk policy."""
    saved = read_json_file("postmortem.json")
    if isinstance(saved, dict) and isinstance(saved.get("highlights"), list):
        return json.dumps({
            "available": True,
            "execution": "paper",
            "liveExecution": "locked",
            **{key: saved.get(key) for key in (
                "generatedAt", "counts", "byMode", "byVetoRule", "topProtectiveRule",
                "bestMode", "worstMode", "avoidedLosses", "missedGains", "realizedPnl", "highlights",
                "convictionBlocks"
            )}
        }, ensure_ascii=False)
    decisions = read_jsonl_tail("decision-log.jsonl", 200)
    ledger = read_json_file("paper-ledger.json") or {}
    executed = [item for item in decisions if item.get("action") in ("buy", "sell") and (item.get("quantity") or 0) > 0]
    holds = [item for item in decisions if item.get("action") == "hold"]
    vetoed = [item for item in decisions if item.get("action") == "buy" and not (item.get("quantity") or 0)]
    return json.dumps({
        "available": True,
        "execution": "paper",
        "liveExecution": "locked",
        "counts": {
            "decisions": len(decisions),
            "executed": len(executed),
            "holds": len(holds),
            "vetoed": len(vetoed),
            "closedTrades": len([trade for trade in (ledger.get("trades") or []) if trade.get("side") in ("sell", "stop")])
        },
        "highlights": [
            f"İnceleme: {len(executed)} gerçekleşen paper işlem, {len(holds)} bekleme, {len(vetoed)} risk vetosu.",
            "Ayrıntılı gün sonu özeti dashboard açıldığında yerel dosyaya yazılır."
        ]
    }, ensure_ascii=False)


@server.tool()
def get_mode_signals() -> str:
    """Read-only latest paper mode screen, signal, and risk-gate trace. Does not place orders."""
    saved = read_json_file("mode-signals.json")
    state = read_json_file("bot-state.json") or {}
    if isinstance(saved, dict) and (saved.get("topSignal") or saved.get("screenedCount") is not None):
        return json.dumps({
            "available": True,
            "execution": "paper",
            "liveExecution": "locked",
            "mode": saved.get("mode") or state.get("mode"),
            "regime": saved.get("regime"),
            "screenedCount": saved.get("screenedCount"),
            "scanReason": saved.get("scanReason"),
            "candidates": (saved.get("candidates") or [])[:8],
            "topSignal": saved.get("topSignal"),
            "riskGate": saved.get("riskGate"),
            "conviction": conviction_slot_info(saved),
            "dataSource": saved.get("dataSource"),
            "sessionPhase": saved.get("sessionPhase"),
            "generatedAt": saved.get("generatedAt")
        }, ensure_ascii=False)
    pipeline = state.get("lastPipeline") if isinstance(state.get("lastPipeline"), dict) else None
    if pipeline:
        return json.dumps({
            "available": True,
            "execution": "paper",
            "liveExecution": "locked",
            "mode": pipeline.get("mode") or state.get("mode"),
            "regime": pipeline.get("regime"),
            "screenedCount": pipeline.get("screenedCount"),
            "scanReason": pipeline.get("scanReason"),
            "topSignal": pipeline.get("topSignal"),
            "riskGate": pipeline.get("riskGate"),
            "conviction": conviction_slot_info(pipeline),
            "dataSource": pipeline.get("dataSource"),
            "sessionPhase": pipeline.get("sessionPhase")
        }, ensure_ascii=False)
    return json.dumps({
        "available": False,
        "reason": "Mod sinyali henüz yerel paper döngüsünde üretilmedi",
        "execution": "paper",
        "liveExecution": "locked",
        "mode": state.get("mode")
    }, ensure_ascii=False)


@server.tool()
def get_paper_backtest_summary() -> str:
    """Read-only shared-engine paper backtest and quant edge summary. Does not place orders or write the ledger."""
    saved = read_json_file("paper-backtest.json")
    policy = read_json_file("risk-policy.json") or {}
    if isinstance(saved, dict) and saved.get("schema") == "atlas.paper-backtest.v1":
        return json.dumps({
            "available": bool(saved.get("available", True)),
            "execution": "paper",
            "liveExecution": "locked",
            "writable": False,
            "educational": True,
            "sameEngine": True,
            "engine": saved.get("engine") or ["runSignalPipeline", "runRiskGate", "PaperExecutor"],
            "mode": saved.get("mode"),
            "symbol": saved.get("symbol"),
            "convictionEnabled": saved.get("convictionEnabled", policy.get("convictionEnabled", True) is not False),
            "tradeCount": saved.get("tradeCount"),
            "winRate": saved.get("winRate"),
            "expectancy": saved.get("expectancy"),
            "maxDrawdownPct": saved.get("maxDrawdownPct"),
            "profitFactor": saved.get("profitFactor"),
            "vetoCount": saved.get("vetoCount"),
            "edge": saved.get("edge"),
            "summary": saved.get("summary"),
            "generatedAt": saved.get("generatedAt")
        }, ensure_ascii=False)
    return json.dumps({
        "available": False,
        "reason": "Paper backtest henüz yerel panoda çalışmadı",
        "execution": "paper",
        "liveExecution": "locked",
        "writable": False,
        "educational": True,
        "mode": policy.get("mode"),
        "convictionEnabled": policy.get("convictionEnabled", True) is not False
    }, ensure_ascii=False)


@server.tool()
def get_decision_log() -> str:
    """Read-only recent paper decision log entries."""
    try:
        file = data_directory() / "decision-log.jsonl"
        if not file.exists() or file.stat().st_size > 2_000_000:
            return json.dumps({"available": False, "reason": "No decision log"})
        lines = [line for line in file.read_text(encoding="utf-8").splitlines() if line.strip()]
        decisions = []
        for line in lines[-50:]:
            try:
                decisions.append(json.loads(line))
            except ValueError:
                continue
        return json.dumps({"available": True, "execution": "paper", "decisions": decisions[-50:]}, ensure_ascii=False)
    except OSError:
        return json.dumps({"available": False, "reason": "Decision log unreadable"})


if __name__ == "__main__":
    server.run()
