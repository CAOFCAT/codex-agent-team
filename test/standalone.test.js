import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

test('a copied skill runs from a separate workspace without the project CLI', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'agent-team-copy-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const install = join(temp, 'skills', 'agent-team');
  const cwd = join(temp, '独立 项目');
  await mkdir(cwd);
  await cp(new URL('../skills/agent-team/', import.meta.url), install, { recursive: true });
  const run = async (...args) => {
    const { stdout } = await execute(process.execPath, [join(install, 'scripts', 'cli.js'), ...args, '--json'], {
      cwd, windowsHide: true, encoding: 'utf8',
    });
    return JSON.parse(stdout);
  };
  const { version } = await run('--version');
  assert.equal(version, JSON.parse(await readFile(join(install, 'scripts', 'package.json'), 'utf8')).version);
  const { team } = await run('create', '--backend', 'native', '--goal', '独立安装');
  const { id } = team;
  assert.equal(team.phase, 'staged');
  const plan = { members: [{ name: 'writer' }], tasks: [{ id: 'first', subject: 'Write notes', assignee: 'writer' }] };
  await writeFile(join(cwd, 'plan.json'), JSON.stringify(plan));
  await run('revise', id, '--plan', 'plan.json');
  await run('approve', id);
  const { attemptId } = await run('claim', id, 'first');
  await run('message', id, 'captain', '--task', 'first', '--attempt', attemptId, '--text', '完成');
  const result = { status: 'completed', summary: '检查完成', commandsRun: [], changedPaths: [] };
  await writeFile(join(cwd, 'result.json'), JSON.stringify(result));
  await run('report', id, 'first', '--attempt', attemptId, '--result', 'result.json');
  await run('archive', id);
  assert.equal((await run('inbox', id)).messages[0].text, '完成');
  assert.equal((await run('status', id)).phase, 'completed');
  assert.equal((await run('list')).teams[0].archived, true);
  assert.equal((await readFile(join(cwd, '.codex-team', '.gitignore'), 'utf8')).trim(), '*');
});
