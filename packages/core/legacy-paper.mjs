import fs from "node:fs/promises";
import path from "node:path";
import { getDataDirectory } from "./storage-path.mjs";

export const LEGACY_PAPER_FILES = Object.freeze([
  "paper-strategies.json",
  "paper-parallel.json",
  "intraday-paper-5m.json",
  "atlas-paper.json",
  "atlas-multi-paper.json",
  "daily-swing.json"
]);

export async function preserveLegacyPaperFiles({ directory = getDataDirectory() } = {}) {
  const legacyDir = path.join(directory, "legacy");
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const copied = [];
  for (const name of LEGACY_PAPER_FILES) {
    const source = path.join(directory, name);
    try {
      await fs.access(source);
    } catch {
      continue;
    }
    await fs.mkdir(legacyDir, { recursive: true, mode: 0o700 });
    const target = path.join(legacyDir, name);
    try {
      await fs.access(target);
    } catch {
      await fs.copyFile(source, target);
      copied.push(name);
    }
  }
  return {
    preserved: true,
    copied,
    originalsRetained: true,
    browserAccountMerged: false,
    note: "Eski paper dosyaları silinmedi. Tarayıcıdaki atlas-paper-account otomatik birleştirilmez."
  };
}
