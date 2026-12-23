import { hold } from "./contract.mjs";

function comingSoonMode({ id, label, timeframe }) {
  return {
    id,
    label,
    timeframe,
    active: false,
    comingSoon: true,
    decide() {
      return hold(`${label} yakında · bu sürümde pasif`);
    }
  };
}

export const trendFollowingMode = comingSoonMode({ id: "trend_following", label: "Trend takibi", timeframe: "1d" });
