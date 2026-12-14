import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withFileLock } from '../skills/agent-team/scripts/lock.js';

test('withFileLock serializes a critical section and removes the lock', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-agent-team-lock-'));
  const lockPath = join(root, 'team.lock');
  const result = await withFileLock(lockPath, async () => 'locked');

  assert.equal(result, 'locked');
  await assert.rejects(readFile(lockPath), { code: 'ENOENT' });
});

test('withFileLock rejects an active lock', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-agent-team-lock-'));
  const lockPath = join(root, 'team.lock');
  await withFileLock(lockPath, async () => {
    await assert.rejects(withFileLock(lockPath, async () => undefined), /locked by another process/);
  });
});

test('an abandoned incomplete lock can be recovered without stealing a live lock', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-agent-team-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'team.lock');
  await writeFile(path, '{}');
  await utimes(path, 0, 0);
  await withFileLock(path, async () => {
    await utimes(path, 0, 0);
    await assert.rejects(withFileLock(path, async () => {}, { staleMs: 1 }), { code: 'TEAM_LOCKED' });
  });
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});
