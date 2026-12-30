import { ACTIVE_MODE_IDS, COMING_SOON_MODE_IDS, MODE_IDS, PRIORITY_MODE_IDS, assertStrategyMode } from "./contract.mjs";
import { dayMode } from "./day.mjs";
import { breakoutMode } from "./breakout.mjs";
import { momentumMode } from "./momentum.mjs";
import { aggressiveMomentumMode } from "./aggressive-momentum.mjs";
import { swingMode } from "./swing.mjs";
import { sectorMode } from "./sector.mjs";
import { trendFollowingMode } from "./trend-following.mjs";
import { monthlyStrengthMode } from "./monthly-strength.mjs";
import { trendClubMode } from "./trend-club.mjs";

const MODES = [dayMode, breakoutMode, momentumMode, aggressiveMomentumMode, swingMode, trendFollowingMode, sectorMode, monthlyStrengthMode, trendClubMode].map(assertStrategyMode);

export function listStrategyModes() {
  return MODES.map(mode => ({
    id: mode.id,
    label: mode.label,
    timeframe: mode.timeframe,
    active: Boolean(mode.active),
    comingSoon: Boolean(mode.comingSoon),
    selectable: Boolean(mode.active),
    paperOnly: Boolean(mode.paperOnly),
    priority: PRIORITY_MODE_IDS.includes(mode.id) ? PRIORITY_MODE_IDS.indexOf(mode.id) + 1 : null,
    riskLevel: mode.riskLevel || (mode.id === "aggressive_momentum" ? "high" : "standard")
  }));
}

export function listPriorityModes() {
  return PRIORITY_MODE_IDS.map(id => {
    const mode = getStrategyMode(id);
    return {
      id,
      label: mode?.label || id,
      timeframe: mode?.timeframe || null,
      active: Boolean(mode?.active),
      priority: PRIORITY_MODE_IDS.indexOf(id) + 1
    };
  });
}

export function getStrategyMode(id) {
  return MODES.find(mode => mode.id === id) || null;
}

export function resolveActiveMode(id) {
  const mode = getStrategyMode(id);
  if (!mode) throw new Error("Bilinmeyen strateji modu");
  if (!mode.active) throw new Error(`${mode.label} yakında · henüz seçilemez`);
  return mode;
}

export { ACTIVE_MODE_IDS, COMING_SOON_MODE_IDS, MODE_IDS, PRIORITY_MODE_IDS };
export { dayMode, breakoutMode, momentumMode, aggressiveMomentumMode, swingMode, trendFollowingMode, sectorMode, monthlyStrengthMode, trendClubMode };
