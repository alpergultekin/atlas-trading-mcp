import { applyLedgerOrder } from "./paper-ledger.mjs";
import { isDomCalibrationValid } from "./order-panel-schema.mjs";

export const EXECUTOR_IDS = Object.freeze(["paper", "broker", "browser_dry_run", "browser_live"]);

export function createPaperExecutor() {
  return {
    id: "paper",
    enabled: true,
    live: false,
    async execute({ ledger, order }) {
      if (!order || !["buy", "sell", "stop"].includes(order.side)) throw new Error("Geçersiz paper emri");
      const next = applyLedgerOrder({
        ledger,
        side: order.side,
        symbol: order.symbol,
        quantity: order.quantity,
        price: order.price,
        stop: order.stop,
        target: order.target,
        reason: order.reason,
        time: order.time,
        mode: "paper"
      });
      return { ledger: next, executed: true, execution: "paper" };
    }
  };
}

export function createBrokerExecutor() {
  return {
    id: "broker",
    enabled: false,
    live: true,
    async execute() {
      throw new Error("Canlı yürütücü devre dışı · yetkili aracı kurum API'si yok ve paper-first kapısı kilitli");
    }
  };
}

export function liveGuardrailBlock({
  mode,
  side,
  notionalUsd,
  killSwitch = false,
  liveGuardrails,
  schema,
  liveOrdersToday = 0
} = {}) {
  if (mode !== "browser_live") return null;
  if (killSwitch) return "Kill Switch açık · canlı tarayıcı emri kuyruğa alınmadı";
  const rails = liveGuardrails || {};
  const maxValue = Number(rails.maxLiveOrderValue);
  const maxPerDay = Number(rails.maxLiveOrdersPerDay);
  if (!(Number(notionalUsd) > 0)) return "Canlı emir tutarı geçersiz";
  // The value cap limits new exposure. A position that gained value must still be sellable.
  const isExit = side === "sell" || side === "stop";
  if (!isExit && Number.isFinite(maxValue) && Number(notionalUsd) > maxValue + 1e-8) {
    return `Canlı emir tutarı limiti aşıldı · en fazla $${maxValue}`;
  }
  // Nor may a used-up daily allowance hold back a stop-loss; the Kill Switch above still does.
  if (!isExit && Number.isFinite(maxPerDay) && liveOrdersToday >= maxPerDay) {
    return `Günlük canlı emir limiti doldu · en fazla ${maxPerDay}`;
  }
  if (rails.requireDomCalibration !== false && !isDomCalibrationValid(schema)) {
    return "DOM kalibrasyonu yok · Tarayıcı Canlı emir kilitli";
  }
  return null;
}

export function createBrowserOrderExecutor({
  queue,
  mode = "browser_dry_run",
  getPolicy = async () => ({}),
  getSchema = async () => ({}),
  nowFn = () => Date.now()
} = {}) {
  if (!queue) throw new Error("Tarayıcı emir kuyruğu gerekli");
  const live = mode === "browser_live";
  return {
    id: live ? "browser_live" : "browser_dry_run",
    enabled: true,
    live,
    async execute({ order, ledger } = {}) {
      const policy = await getPolicy();
      const schema = await getSchema();
      if (policy?.killSwitch) {
        throw new Error("Kill Switch açık · tarayıcı emri kuyruğa alınmadı");
      }
      const notionalUsd = Number(order?.notionalUsd ?? (Number(order?.quantity) * Number(order?.price || order?.expectedPrice)));
      if (live) {
        const blocked = liveGuardrailBlock({
          mode: "browser_live",
          side: order?.side,
          notionalUsd,
          killSwitch: Boolean(policy?.killSwitch),
          liveGuardrails: policy?.liveGuardrails,
          schema,
          liveOrdersToday: queue.liveOrdersToday(new Date(nowFn()).toISOString().slice(0, 10))
        });
        if (blocked) throw new Error(blocked);
      }
      const queued = await queue.enqueue({
        clientOrderId: order?.clientOrderId,
        sleeveId: order?.sleeveId,
        mode: live ? "browser_live" : "browser_dry_run",
        assetClass: order?.assetClass,
        symbol: order?.symbol,
        side: order?.side === "stop" ? "sell" : order?.side,
        notionalUsd,
        quantity: order?.quantity,
        expectedPrice: order?.expectedPrice ?? order?.price,
        maxSlippagePercent: order?.maxSlippagePercent ?? policy?.liveGuardrails?.maxSlippagePercent ?? 0.5,
        baseline: order?.baseline,
        bookOnResult: order?.bookOnResult === true,
        intent: { stop: order?.stop, target: order?.target, reason: order?.reason }
      });
      return {
        ledger,
        executed: false,
        queued: true,
        duplicate: queued.duplicate,
        execution: live ? "browser_live" : "browser_dry_run",
        order: queued.order
      };
    }
  };
}

export function resolveExecutor(id = "paper", options = {}) {
  if (id === "paper" || id == null || id === "") return createPaperExecutor();
  if (id === "broker" || id === "live") {
    const broker = createBrokerExecutor();
    throw Object.assign(new Error("Canlı yürütücü devre dışı · BrokerExecutor seçilemez"), { executor: broker.id, enabled: false });
  }
  if (id === "browser_dry_run" || id === "browser_live") return createBrowserOrderExecutor({ ...options, mode: id });
  throw new Error("Bilinmeyen yürütücü");
}

export function describeExecutors() {
  return {
    active: "paper",
    liveLocked: true,
    paper: { id: "paper", enabled: true },
    broker: { id: "broker", enabled: false, reason: "Canlı yürütücü kilitli" },
    browser_dry_run: { id: "browser_dry_run", enabled: true },
    browser_live: { id: "browser_live", enabled: true, reason: "Yalnızca opt-in kova ve güvenlik limitleriyle" }
  };
}
