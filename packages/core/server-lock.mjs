import fs from "node:fs/promises";
import path from "node:path";

export const SERVER_LOCK_NAME = "server.lock";

export function serverLockPath(directory) {
  return path.join(directory, SERVER_LOCK_NAME);
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function readLockPid(lockPath) {
  try {
    const pid = Number((await fs.readFile(lockPath, "utf8")).trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export async function acquireServerLock(directory, { pid = process.pid } = {}) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const lockPath = serverLockPath(directory);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const handle = await fs.open(lockPath, "wx", 0o600);
      try {
        await handle.writeFile(`${pid}\n`, "utf8");
      } finally {
        await handle.close();
      }
      return lockPath;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const existingPid = await readLockPid(lockPath);
      if (existingPid && isPidAlive(existingPid)) {
        const locked = new Error(`Atlas Trading yerel sunucusu zaten çalışıyor (PID ${existingPid}). Aynı veri klasöründe ikinci bir örnek başlatılamaz.`);
        locked.code = "ELOCKED";
        throw locked;
      }
      await fs.unlink(lockPath).catch(unlinkError => {
        if (unlinkError?.code !== "ENOENT") throw unlinkError;
      });
    }
  }
  throw new Error("Atlas Trading yerel sunucu kilidi alınamadı. Veri klasöründeki server.lock dosyasını kontrol edin.");
}

export async function releaseServerLock(lockPath, { pid = process.pid } = {}) {
  if (!lockPath) return;
  const existingPid = await readLockPid(lockPath);
  if (existingPid !== pid) return;
  await fs.unlink(lockPath).catch(error => {
    if (error?.code !== "ENOENT") throw error;
  });
}
