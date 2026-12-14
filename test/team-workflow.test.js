import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter, once } from 'node:events';
import { main } from '../skills/agent-team/scripts/index.js';

test('a native team reviews its draft, hands off reports, and resumes only unfinished work', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'codex-team-native-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const run = async (...args) => {
    let output;
    const mock = t.mock.method(console, 'log', (value) => { output = JSON.parse(value); });
    try {
      await main([...args, '--workspace', workspace, '--json']);
      return output;
    } finally {
      mock.mock.restore();
    }
  };
  const { team } = await run('create', '--goal', 'Review a change', '--backend', 'native');
  assert.equal(team.backend, 'native');
  await assert.rejects(run('claim', team.id, 'research'), /running/);
  await run('approve', team.id);
  await assert.rejects(run('claim', team.id, 'implement'), /not ready/);
  const { attemptId } = await run('claim', team.id, 'research');
  await run('message', team.id, 'implementer', '--text', 'Read the research notes', '--task', 'research', '--attempt', attemptId);
  assert.equal((await run('inbox', team.id, 'implementer')).messages[0].from, 'researcher');
  const resultPath = join(workspace, 'report.json');
  await writeFile(resultPath, JSON.stringify({
    status: 'completed', summary: 'Use the existing parser', commandsRun: [], changedPaths: [],
  }));
  await run('report', team.id, 'research', '--attempt', attemptId, '--result', resultPath);
  const first = await run('claim', team.id, 'implement');
  assert.equal(first.dependencies[0].summary, 'Use the existing parser');
  await run('stop', team.id);
  await run('resume', team.id);
  await assert.rejects(run('report', team.id, 'implement', '--attempt', first.attemptId, '--result', resultPath), /stale|active/);
  const second = await run('claim', team.id, 'implement');
  assert.notEqual(second.attemptId, first.attemptId);
  assert.equal((await run('status', team.id)).tasks[0].status, 'completed');
  await run('stop', team.id);
  await run('reassign', team.id, 'implement', 'reviewer');
  assert.equal((await run('status', team.id)).tasks[1].assignee, 'reviewer');
  await run('archive', team.id);
  assert.equal((await run('list')).teams[0].archived, true);
  assert.equal((await run('inbox', team.id, 'implementer')).messages[0].from, 'researcher');
});

test('CLI workers start downstream tasks without waiting for unrelated workers', { timeout: 5000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'codex-team-cli-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const launches = new EventEmitter();
  const seen = new Map();
  const services = {
    startCodexExec(options) {
      const task = options.prompt.match(/^Task: (.+)$/m)[1];
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => child.emit('close', null);
      const finish = async (summary) => {
        await writeFile(options.outputPath, JSON.stringify({
          status: 'completed', summary, commandsRun: [], changedPaths: [],
        }));
        child.emit('close', 0);
      };
      seen.set(task, { options, finish });
      launches.emit(task, seen.get(task));
      return child;
    },
  };
  let output;
  t.mock.method(console, 'log', (value) => { output = JSON.parse(value); });
  const plan = join(workspace, 'plan.json');
  await writeFile(plan, JSON.stringify({
    members: [
      { name: 'fast', model: 'fast-model', profile: 'official' },
      { name: 'slow' },
      { name: 'reviewer' },
    ],
    tasks: [
      { id: 'fast', subject: 'Fast', assignee: 'fast' },
      { id: 'slow', subject: 'Slow', assignee: 'slow' },
      { id: 'review', subject: 'Review', assignee: 'reviewer', dependencies: ['fast'] },
    ],
  }));
  const firstStarted = once(launches, 'Fast');
  const slowStarted = once(launches, 'Slow');
  const reviewStarted = once(launches, 'Review');
  await main(['create', '--workspace', workspace, '--goal', 'Test scheduling', '--plan', plan]);
  const teamId = output.team.id;
  const run = main(['approve', teamId, '--workspace', workspace, '--max-workers', '2'], services);
  try {
    const [[fast], [slow]] = await Promise.all([firstStarted, slowStarted]);
    assert.equal(fast.options.model, 'fast-model');
    assert.equal(fast.options.profile, 'official');
    await fast.finish('Evidence for review');
    const [review] = await reviewStarted;
    assert.match(review.options.prompt, /Evidence for review/);
    await review.finish('Reviewed');
    await slow.finish('Finished');
    await run;
    assert.equal(output.team.phase, 'completed');
  } finally {
    for (const { finish } of seen.values()) {
      // Let the runtime close promptly if an assertion fails before the regular report.
      await finish('Test cleanup').catch(() => undefined);
    }
  }
});

test('the Captain can add a dependent task while a native team is running', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'codex-team-dynamic-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const run = async (...args) => {
    let output;
    const mock = t.mock.method(console, 'log', (value) => { output = JSON.parse(value); });
    try { await main([...args, '--workspace', workspace, '--json']); return output; }
    finally { mock.mock.restore(); }
  };
  const { team } = await run('create', '--goal', 'Research and audit', '--backend', 'native', '--template', 'research');
  await run('approve', team.id);
  const resultPath = join(workspace, 'report.json');
  const { attemptId } = await run('claim', team.id, 'research');
  await assert.rejects(run('add-task', team.id, '--task', JSON.stringify({
    id: 'bad', assignee: 'fact-checker',
  })), /subject/);
  await writeFile(join(workspace, '追加任务.json'), '\uFEFF' + JSON.stringify({
    id: 'late-audit', subject: 'Audit the new finding', assignee: 'fact-checker',
    dependencies: ['research'], acceptance: ['Report any correction.'], verify: ['Check the source.'],
  }));
  await run('add-task', team.id, '--task-file', '追加任务.json');
  await assert.rejects(run('add-task', team.id, '--task-file', '追加任务.json'), /unique/);
  assert.equal((await run('status', team.id)).ready.includes('late-audit'), false);
  await writeFile(resultPath, JSON.stringify({
    status: 'completed', summary: 'Current published price', commandsRun: [], changedPaths: [],
  }));
  await run('report', team.id, 'research', '--attempt', attemptId, '--result', resultPath);
  assert.equal((await run('status', team.id)).ready.includes('late-audit'), true);
  const next = await run('claim', team.id, 'late-audit');
  assert.equal(next.dependencies[0].summary, 'Current published price');
});

test('serial CLI work stops without starting another member and resumes with a new attempt', { timeout: 10000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'codex-team-serial-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const started = new EventEmitter();
  let active = 0;
  let peak = 0;
  const prompts = [];
  const services = {
    startCodexExec({ prompt, outputPath }) {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
      child.kill = () => child.emit('close', null);
      child.once('close', () => { active -= 1; });
      peak = Math.max(++active, peak);
      prompts.push(prompt);
      if (prompts.length === 1) started.emit('first');
      else setTimeout(async () => {
        await writeFile(outputPath, JSON.stringify({ status: 'completed', summary: 'OK', commandsRun: [], changedPaths: [] }));
        child.emit('close', 0);
      }, 20);
      return child;
    },
  };
  let output;
  t.mock.method(console, 'log', (value) => { output = JSON.parse(value); });
  const run = (...args) => main([...args, '--workspace', workspace, '--json'], services);
  await run('create', '--goal', 'One at a time', '--template', 'research');
  const { id } = output.team;
  const first = once(started, 'first');
  const initial = run('approve', id, '--max-workers', '1');
  await first;
  await run('stop', id);
  await initial;
  assert.equal(output.team.phase, 'halted');
  assert.equal(output.team.tasks[0].status, 'pending');
  assert.equal(prompts.length, 1);
  await run('resume', id);
  assert.equal(peak, 1);
  assert.equal(output.team.phase, 'completed');
  assert.deepEqual(output.team.tasks.map(({ attempt }) => attempt), [2, 1, 1]);
  assert.match(prompts[1], /scripts[\\/]cli\.js/);
});

test('native serial runs enforce capacity and allow a new limit on resume', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'codex-team-capacity-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  let output;
  t.mock.method(console, 'log', (value) => { output = JSON.parse(value); });
  const run = (...args) => main([...args, '--workspace', workspace, '--json']);
  await run('create', '--goal', 'Limit concurrency', '--template', 'research', '--backend', 'native');
  const { id } = output.team;
  await run('approve', id, '--max-workers', '1');
  await run('claim', id, 'research');
  assert.deepEqual(output.team.ready, []);
  await assert.rejects(run('claim', id, 'fact-check'), /not ready/);
  await run('stop', id);
  assert.equal(output.team.tasks[0].status, 'pending');
  await run('resume', id, '--max-workers', '2');
  await run('claim', id, 'research');
  assert.deepEqual(output.team.ready, ['fact-check']);
});

test('members can join, hand off outstanding tasks and retire without erasing history', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'codex-team-members-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  let output;
  t.mock.method(console, 'log', (value) => { output = JSON.parse(value); });
  const run = (...args) => main([...args, '--workspace', workspace, '--json']);
  await run('create', '--goal', 'Hand off', '--backend', 'native');
  const { id } = output.team;
  await run('approve', id);
  await run('claim', id, 'research');
  const { attemptId } = output;
  await run('add-member', id, 'helper', '--role', 'Collect evidence');
  await run('message', id, 'researcher', '--text', 'Keep this note');
  await assert.rejects(run('remove-member', id, 'researcher', '--replace-with', 'helper'), /active/);
  await writeFile(join(workspace, 'result.json'), JSON.stringify({
    status: 'completed', summary: 'Found evidence', commandsRun: [], changedPaths: [],
  }));
  await run('report', id, 'research', '--attempt', attemptId, '--result', 'result.json');
  await run('remove-member', id, 'researcher');
  assert.equal(output.team.tasks[0].assignee, 'researcher');
  assert.ok(!output.team.members.some(({ name }) => name === 'researcher'));
  await run('inbox', id, 'researcher');
  assert.equal(output.messages[0].text, 'Keep this note');
  await assert.rejects(run('message', id, 'researcher', '--text', 'new'), /unknown mailbox/);
  await assert.rejects(run('add-member', id, 'researcher'), /retired/);
  await assert.rejects(run('remove-member', id, 'implementer'), /replace-with/);
  await run('remove-member', id, 'implementer', '--replace-with', 'helper');
  await run('claim', id, 'implement');
  assert.equal(output.member.name, 'helper');
});

test('a review needs evidence to pass and can wait for a repair on retry', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'codex-team-review-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  let output;
  t.mock.method(console, 'log', (value) => { output = JSON.parse(value); });
  const run = (...args) => main([...args, '--workspace', workspace, '--json']);
  await writeFile(join(workspace, 'plan.json'), JSON.stringify({
    members: [{ name: 'author' }, { name: 'reviewer' }],
    tasks: [{ id: 'check', kind: 'review', subject: 'Review', assignee: 'reviewer', acceptance: ['Tests pass'] }],
  }));
  await run('create', '--backend', 'native', '--goal', 'Review', '--plan', 'plan.json');
  const { id } = output.team;
  await run('approve', id);
  await run('claim', id, 'check');
  const report = async (taskId, attempt, result) => {
    await writeFile(join(workspace, 'report.json'), JSON.stringify({
      status: 'completed', summary: 'Review notes', commandsRun: [], changedPaths: [], ...result,
    }));
    return run('report', id, taskId, '--attempt', attempt, '--result', 'report.json');
  };
  const { attemptId } = output;
  await assert.rejects(report('check', attemptId, { verdict: 'pass' }), /acceptanceResults/);
  await report('check', attemptId, { verdict: 'changes_requested', summary: 'Missing test' });
  assert.equal(output.team.phase, 'halted');
  await run('add-task', id, '--task', JSON.stringify({ id: 'fix', subject: 'Add test', assignee: 'author' }));
  await writeFile(join(workspace, 'patch.json'), JSON.stringify({ dependencies: ['fix'] }));
  await run('amend', id, 'check', '--task-file', 'patch.json');
  await run('resume', id);
  assert.deepEqual(output.team.ready, ['fix']);
  await run('claim', id, 'fix');
  await report('fix', output.attemptId, { summary: 'Added a test' });
  await run('claim', id, 'check');
  assert.equal(output.dependencies[0].summary, 'Added a test');
  await report('check', output.attemptId, { verdict: 'pass', acceptanceResults: ['All 3 tests passed'] });
  assert.equal(output.team.phase, 'completed');
});

test('CLI review requests block downstream work even after a zero exit code', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'codex-team-gate-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  let output;
  t.mock.method(console, 'log', (value) => { output = JSON.parse(value); });
  const tasks = [
    { id: 'check', kind: 'review', subject: 'Check', assignee: 'qa', acceptance: ['All tests pass'] },
    { id: 'final', subject: 'Final', assignee: 'editor', dependencies: ['check'] },
  ];
  await writeFile(join(workspace, 'plan.json'), JSON.stringify({ members: [{name: 'qa'}, {name: 'editor'}], tasks }));
  await main(['create', '--goal', 'Review', '--workspace', workspace, '--plan', 'plan.json']);
  let launches = 0;
  let schema;
  await main(['approve', output.team.id, '--workspace', workspace], {
    startCodexExec({ outputPath, schemaPath }) {
      launches++;
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
      setImmediate(async () => {
        schema = JSON.parse(await readFile(schemaPath, 'utf8'));
        await writeFile(outputPath, JSON.stringify({
          status: 'completed', verdict: 'changes_requested', summary: 'One test failed',
          acceptanceResults: ['Failing test'], commandsRun: ['npm test'], changedPaths: [],
        }));
        child.emit('close', 0);
      });
      return child;
    },
  });
  assert.ok(schema.required.includes('verdict'));
  assert.ok(schema.required.includes('acceptanceResults'));
  assert.equal(launches, 1);
  assert.equal(output.team.phase, 'halted');
  assert.deepEqual(output.team.tasks.map((task) => task.status), ['failed', 'pending']);
});
