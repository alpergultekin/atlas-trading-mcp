#!/usr/bin/env node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const idIndex = args.indexOf("--extension-id");
const extensionId = idIndex >= 0 ? args[idIndex + 1] : undefined;
if (!extensionId || !/^[a-p]{32}$/.test(extensionId)) {
  process.stderr.write("Usage: npm run install:native-host -- --extension-id <32-character Chrome extension ID>\n");
  process.exit(1);
}
if (!(["darwin", "linux"].includes(process.platform))) {
  process.stderr.write("This development installer supports macOS and Linux only.\n");
  process.exit(1);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const hostPath = path.join(here, "host.mjs");
const chromeManifestDirectory = process.platform === "darwin"
  ? path.join(os.homedir(), "Library", "Application Support", "Google", "Chrome", "NativeMessagingHosts")
  : path.join(os.homedir(), ".config", "google-chrome", "NativeMessagingHosts");
const manifestPath = path.join(chromeManifestDirectory, "com.alpergultekin.atlas_trading.json");
const manifest = {
  name: "com.alpergultekin.atlas_trading",
  description: "Local Atlas Trading snapshot bridge",
  path: hostPath,
  type: "stdio",
  allowed_origins: [`chrome-extension://${extensionId}/`]
};

await fs.mkdir(chromeManifestDirectory, { recursive: true, mode: 0o700 });
await fs.chmod(chromeManifestDirectory, 0o700).catch(() => {});
await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
await fs.chmod(manifestPath, 0o600).catch(() => {});
await fs.chmod(hostPath, 0o700).catch(() => {});
process.stdout.write(`Installed user-level Chrome Native Messaging manifest at ${manifestPath}\nRestart Chrome to load it. No Atlas credentials were read or stored.\n`);
