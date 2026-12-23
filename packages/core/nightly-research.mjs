import { reviewDecisions } from "./decision-review.mjs";
import { readDecisions } from "./decision-log.mjs";
import { loadRiskPolicy } from "./risk-policy.mjs";
import { readResearchFile, writeResearchFile } from "./research-schedule.mjs";
import { getDataDirectory } from "./storage-path.mjs";

export const MORNING_BRIEF_FILE = "morning-brief.json";

function money(value) {
  return Number.isFinite(value) ? `$${value.toFixed(2)}` : "—";
}

export function buildMorningBrief({
  decisions = [],
  ledger = {},
  candidates = [],
  policy = {},
  review = null
} = {}) {
  const report = review || reviewDecisions({ decisions, ledger });
  const enabled = Boolean(policy?.nightlyResearchEnabled);
  const closed = (ledger?.trades || []).filter(trade => trade.side === "sell" || trade.side === "stop");
  const winners = closed.filter(trade => Number(trade.realizedPnl) > 0);
  const topCandidate = (Array.isArray(candidates) ? candidates : [])[0] || null;
  const worked = winners.length
    ? `${winners.length} kapanan paper işlem artıda kapandı; toplam sonuç ${money(report.realizedPnl)}.`
    : report.counts.executed
      ? `${report.counts.executed} paper işlem kayda geçti; henüz net artı kapanış yok.`
      : "Bugün tamamlanmış artı paper işlem yok; beklemek de bir karardır.";
  const protectedBy = report.topProtectiveRule
    ? `${report.topProtectiveRule.label} ${report.topProtectiveRule.count} kez sermayeyi korudu.`
    : "Kayda geçen koruyucu veto yok.";
  const takeaways = [];
  if (report.counts.vetoed) {
    takeaways.push("Veto edilen girişler kayıp değildir; kuralın neden durduğunu okumak paper disiplinin parçasıdır.");
  } else {
    takeaways.push("Az işlem, zayıf kurulumu zorlamamaktan gelebilir.");
  }
  if (topCandidate?.symbol) {
    takeaways.push(`${topCandidate.symbol} aday listesinin başında (${topCandidate.score ?? "—"}). Skor tek başına emir değildir.`);
  } else {
    takeaways.push("Aday listesi boşsa yeni paper giriş için acele etme.");
  }

  return {
    generatedAt: new Date().toISOString(),
    execution: "paper",
    liveExecution: "locked",
    enabled,
    title: "Sabah Özeti",
    worked,
    protectedBy,
    takeaways: takeaways.slice(0, 2),
    highlights: [
      worked,
      protectedBy,
      ...takeaways.slice(0, 2),
      "Canlı emir yolu kapalıdır. Bu özet yalnızca yerel paper kayıtlardan üretilir."
    ]
  };
}

export async function loadMorningBrief({
  directory = getDataDirectory(),
  reader = readResearchFile,
  writer = writeResearchFile,
  persist = true
} = {}) {
  const [decisions, ledger, candidates, policy] = await Promise.all([
    readDecisions({ directory, limit: 500 }),
    reader("paper-ledger.json", { trades: [], positions: [] }),
    reader("research-candidates.json", { candidates: [] }),
    loadRiskPolicy(reader)
  ]);
  const brief = buildMorningBrief({
    decisions: [...decisions].reverse(),
    ledger,
    candidates: candidates?.candidates || [],
    policy
  });
  if (persist) await writer(MORNING_BRIEF_FILE, { schema: "atlas.morning-brief.v1", ...brief });
  return brief;
}
