import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const candidates = [
  "apps/atlas-extension/manifest.json",
  "apps/atlas-extension/background.js",
  "apps/atlas-extension/content.js",
  "apps/native-host/host.mjs",
  "apps/core/local-server.mjs",
  "apps/dashboard/app.js",
  "apps/dashboard/daily-swing-ui.js",
  "apps/dashboard/crypto-ui.js",
  "apps/dashboard/notifications.mjs",
  "apps/dashboard/watchlist.mjs",
  "apps/dashboard/styles.css",
  "packages/core/atlas-parser.mjs",
  "packages/core/atlas-quote-parser.mjs",
  "packages/core/multi-asset-orb-paper.mjs",
  "packages/core/crypto/service.mjs",
  "packages/core/snapshot-status.mjs",
  "packages/core/portfolio-comparison.mjs",
  "packages/core/performance-series.mjs",
  "packages/core/bot-window-return.mjs"
];
const failures = [];
for (const relative of candidates) {
  const file = path.join(root, relative);
  const source = await fs.readFile(file, "utf8");
  if (relative.endsWith("manifest.json")) {
    const manifest = JSON.parse(source);
    const allowedHosts = new Set(["https://atlas.getmidas.com/*", "http://127.0.0.1:4173/*", "http://localhost:4173/*"]);
    if (manifest.host_permissions?.some(value => !allowedHosts.has(value))) failures.push("Extension has broad host permissions");
    if (manifest.permissions?.includes("cookies")) failures.push("Extension requests cookies permission");
    if (manifest.permissions?.includes("webRequest")) failures.push("Extension requests webRequest permission");
    if (manifest.permissions?.some(value => !["activeTab", "scripting", "nativeMessaging", "storage", "alarms"].includes(value))) failures.push("Extension requests an unreviewed permission");
  }
  if (/document\.cookie|localStorage\.getItem\(['"]token/i.test(source)) failures.push(`${relative} contains a suspicious credential or outbound-network pattern`);
  const remoteFetch = /fetch\((['"`])https?:\/\/(?!127\.0\.0\.1(?::\d+)?(?:\/|$)|localhost(?::\d+)?(?:\/|$))/i;
  if (remoteFetch.test(source)) failures.push(`${relative} contains a suspicious credential or outbound-network pattern`);
  if (/^\s*@import\s+url\(['"]?https?:\/\//im.test(source) || /url\(['"]?https?:\/\//i.test(source)) failures.push(`${relative} loads a remote asset`);
}
if (failures.length) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exit(1);
}
process.stdout.write("Static security checks passed. This is not a security audit.\n");
