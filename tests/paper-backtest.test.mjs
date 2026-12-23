import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { BACKTEST_ENGINE_PATH, runPaperBacktest } from "../packages/core/paper-backtest.mjs";
import { runSignalPipeline } from "../packages/core/signal-pipeline.mjs";
import { runRiskGate } from "../packages/core/risk-gate.mjs";
import { createPaperExecutor } from "../packages/core/executors.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

function dailyBars(closes, { volume = 1_000_000, range = 0.3, start = "2026-06-01T20:00:00.000Z" } = {}) {
  return closes.map((close, index) => ({
    time: Date.parse(start) + index * 86_400_000,
    open: close,
    high: close + range,
    low: Math.max(0.5, close - range),
    close,
    volume: typeof volume === "function" ? volume(index, closes.length) : volume
  }));
}

function swingSeries() {
  const closes = [
    ...Array.from({ length: 60 }, (_, index) => 50 + index * 0.5),
    ...Array.from({ length: 30 }, (_, index) => 79.2 + (index % 4) * 0.05)
  ];
  return dailyBars(closes, { range: 0.15 });
}

test("paper backtest uses the same pipeline, risk gate, and PaperExecutor path", async () => {
  const source = await fs.readFile(new URL("../packages/core/paper-backtest.mjs", import.meta.url), "utf8");
  assert.match(source, /runSignalPipeline/);
  assert.match(source, /runRiskGate/);
  assert.match(source, /createPaperExecutor/);
  assert.deepEqual(BACKTEST_ENGINE_PATH, ["runSignalPipeline", "runRiskGate", "PaperExecutor"]);

  const calls = { pipeline: 0, gate: 0, execute: 0 };
  const nvda = swingSeries();
  const spy = dailyBars(Array.from({ length: nvda.length }, (_, index) => 100 + index * 0.2));
  const report = await runPaperBacktest({
    mode: "swing",
    symbol: "NVDA",
    dailyBars: { NVDA: nvda, SPY: spy, QQQ: spy },
    policy: DEFAULT_RISK_POLICY,
    engine: {
      runSignalPipeline: (...args) => {
        calls.pipeline += 1;
        return runSignalPipeline(...args);
      },
      runRiskGate: (...args) => {
        calls.gate += 1;
        return runRiskGate(...args);
      },
      createPaperExecutor: () => {
        const executor = createPaperExecutor();
        return {
          ...executor,
          execute: async args => {
            calls.execute += 1;
            return executor.execute(args);
          }
        };
      }
    }
  });

  assert.equal(report.liveLocked, true);
  assert.equal(report.execution, "paper");
  assert.equal(report.sameEngine, true);
  assert.equal(report.educational, true);
  assert.equal(report.convictionEnabled, true);
  assert.ok(report.replayedBars > 0);
  assert.ok(calls.pipeline > 0);
  assert.ok(calls.gate > 0);
  assert.equal(report.engineCalls.pipeline, calls.pipeline);
  assert.equal(report.engineCalls.gate, calls.gate);
  assert.match(report.summary, /Eğitim backtest|Canlı defter değişmedi/);
  assert.equal(typeof report.vetoCount, "number");
  assert.ok(report.edge?.rationale);
});

test("paper backtest stays educational when history is too short", async () => {
  const report = await runPaperBacktest({
    mode: "swing",
    symbol: "SPY",
    dailyBars: { SPY: dailyBars([100, 101, 102]) },
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(report.available, false);
  assert.match(report.summary, /Yetersiz günlük mum|eğitim/i);
  assert.equal(report.liveExecution, "locked");
});

test("MCP server stays read-only and exposes the paper backtest summary tool", async () => {
  const source = await fs.readFile(new URL("../apps/mcp-server/server.py", import.meta.url), "utf8");
  assert.match(source, /def get_paper_backtest_summary/);
  assert.match(source, /Does not place orders or write the ledger/);
  assert.equal(/place_order|submit_order|buy_stock|sell_stock/.test(source), false);
});

test("paper backtest runs the shared engine for trend_following", async () => {
  const closes = Array.from({ length: 230 }, (_, index) => 40 + index * 0.28);
  const nvda = dailyBars(closes, {
    range: 0.4,
    volume: (index, total) => index === total - 1 ? 2_200_000 : 1_100_000
  });
  const spy = dailyBars(Array.from({ length: nvda.length }, (_, index) => 100 + index * 0.12));
  const report = await runPaperBacktest({
    mode: "trend_following",
    symbol: "NVDA",
    dailyBars: { NVDA: nvda, SPY: spy, QQQ: spy },
    policy: { ...DEFAULT_RISK_POLICY, convictionEnabled: false }
  });
  assert.equal(report.available, true);
  assert.equal(report.mode, "trend_following");
  assert.equal(report.sameEngine, true);
  assert.equal(report.liveLocked, true);
  assert.match(report.summary, /trend_following|Eğitim|Canlı defter/);
});

test("paper backtest runs the shared engine for aggressive_momentum", async () => {
  const closes = Array.from({ length: 90 }, (_, index) => 50 + index * 0.18);
  const nvda = dailyBars(closes, { range: 0.3, volume: 2_500_000 });
  const spy = dailyBars(Array.from({ length: nvda.length }, (_, index) => 100 + index * 0.1));
  const report = await runPaperBacktest({
    mode: "aggressive_momentum",
    symbol: "NVDA",
    dailyBars: { NVDA: nvda, SPY: spy, QQQ: spy },
    policy: { ...DEFAULT_RISK_POLICY, convictionEnabled: false, maxOpenPositions: 3 }
  });
  assert.equal(report.available, true);
  assert.equal(report.mode, "aggressive_momentum");
  assert.equal(report.sameEngine, true);
  assert.equal(report.liveLocked, true);
});

test("paper backtest respects convictionEnabled without writing a live ledger file", async () => {
  const nvda = swingSeries();
  const spy = dailyBars(Array.from({ length: nvda.length }, (_, index) => 100 + index * 0.2));
  const report = await runPaperBacktest({
    mode: "swing",
    symbol: "NVDA",
    dailyBars: { NVDA: nvda, SPY: spy, QQQ: spy },
    policy: { ...DEFAULT_RISK_POLICY, convictionEnabled: false }
  });
  assert.equal(report.convictionEnabled, false);
  assert.equal(report.liveLocked, true);
});
