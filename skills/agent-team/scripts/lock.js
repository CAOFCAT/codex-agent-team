import { mkdir, open, readFile, stat, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function staleOwner(path, staleMs) {
  let pid;
  try {
    pid = JSON.parse(await readFile(path, 'utf8'))?.pid;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    // A writer might still be filling in the newly created file.
    const info = await stat(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    return info && Date.now() - info.mtimeMs > staleMs;
  }
  try { process.kill(pid, 0); } catch (error) { return error.code === 'ESRCH'; }
  return false;
}

async function recover(path, staleMs) {
  const guardPath = path + '.recovery';
  let guard;
  try {
    guard = await open(guardPath, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
  try {
    // Another contender may already have replaced the original lock.
    if (await staleOwner(path, staleMs)) await unlink(path);
    return true;
  } finally {
    await guard.close();
    await unlink(guardPath);
  }
}

export async function withFileLock(lockPath, fn, { staleMs = 5 * 60 * 1000, retryMs = 0 } = {}) {
  const deadline = Date.now() + retryMs;
  await mkdir(dirname(lockPath), { recursive: true });
  let handle;
  while (!handle) {
    try {
      handle = await open(lockPath, 'wx');
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (await staleOwner(lockPath, staleMs) && await recover(lockPath, staleMs)) continue;
      if (Date.now() < deadline) {
        await delay(30);
        continue;
      }
      const owner = await readFile(lockPath, 'utf8').catch(() => 'unknown owner');
      throw Object.assign(new Error(`team runtime is locked by another process (${owner})`), { code: 'TEAM_LOCKED' });
    }
  }
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now() }), 'utf8');
    return await fn();
  } finally {
    await handle.close().catch(() => undefined);
    await unlink(lockPath).catch(() => undefined);
  }
}
