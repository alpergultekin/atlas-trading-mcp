import { applyLedgerOrder } from "./paper-ledger.mjs";

export const EXECUTOR_IDS = Object.freeze(["paper", "broker"]);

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

export function resolveExecutor(id = "paper") {
  if (id === "paper" || id == null || id === "") return createPaperExecutor();
  if (id === "broker" || id === "live") {
    const broker = createBrokerExecutor();
    throw Object.assign(new Error("Canlı yürütücü devre dışı · BrokerExecutor seçilemez"), { executor: broker.id, enabled: false });
  }
  throw new Error("Bilinmeyen yürütücü");
}

export function describeExecutors() {
  return {
    active: "paper",
    liveLocked: true,
    paper: { id: "paper", enabled: true },
    broker: { id: "broker", enabled: false, reason: "Canlı yürütücü kilitli" }
  };
}
