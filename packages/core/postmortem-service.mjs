import { reviewDecisions } from "./decision-review.mjs";
import { readDecisions } from "./decision-log.mjs";
import { readResearchFile, writeResearchFile } from "./research-schedule.mjs";
import { getDataDirectory } from "./storage-path.mjs";

export const POSTMORTEM_FILE = "postmortem.json";

export async function buildPostmortem({
  quotes = null,
  directory = getDataDirectory(),
  reader = readResearchFile,
  writer = writeResearchFile,
  persist = true
} = {}) {
  const [decisions, ledger] = await Promise.all([
    readDecisions({ directory, limit: 500 }),
    reader("paper-ledger.json", { trades: [], positions: [] })
  ]);
  const chronological = [...decisions].reverse();
  const report = reviewDecisions({ decisions: chronological, ledger, quotes });
  if (persist) await writer(POSTMORTEM_FILE, { schema: "atlas.postmortem.v1", ...report });
  return report;
}
