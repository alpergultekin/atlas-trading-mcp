import os from "node:os";
import path from "node:path";

export function getDataDirectory(platform = process.platform, home = os.homedir(), env = process.env) {
  if (env.ATLAS_TRADING_HOME) {
    const override = env.ATLAS_TRADING_HOME.startsWith("~/")
      ? path.join(home, env.ATLAS_TRADING_HOME.slice(2))
      : env.ATLAS_TRADING_HOME;
    return path.resolve(override);
  }
  if (platform === "darwin") return path.join(home, "Library", "Application Support", "Atlas Trading");
  if (platform === "win32") return path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Atlas Trading");
  return path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "atlas-trading");
}

export function getSnapshotPath(platform, home, env) {
  return path.join(getDataDirectory(platform, home, env), "latest-atlas-snapshot.json");
}

export function getQuoteSnapshotPath(platform, home, env) {
  return path.join(getDataDirectory(platform, home, env), "latest-atlas-quotes.json");
}
