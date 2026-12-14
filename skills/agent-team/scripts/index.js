import { access, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDashboardServer, watchDashboard } from './dashboard.js';
import {
  addTask, amendTask, appendEvent, changeMember, checkBackend, checkEditable, dependencyReports, readInbox,
  readJsonInput, reassignTask, resetUnfinished, revisePlan,
  sendTeamMessage, teamIdPattern, teamInbox, teamLock, updateNativeTeam,
} from './coordination.js';
import { buildMemberPrompt, parseMemberResult, startCodexExec } from './codex-runner.js';
import {
  createDefaultPlan,
  createTeamState,
  findReadyTasks,
  loadTeam,
  saveTeam,
  teamRoot,
  transitionTask,
} from './state.js';

function parseArgs(args) {
  const [command, ...rest] = args;
  const values = { command, positional: [], json: false, dashboard: false };
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === '--json') values.json = true;
    else if (token === '--dashboard') values.dashboard = true;
    else if (['--goal', '--plan', '--workspace', '--backend', '--text', '--attempt', '--task', '--task-file',
      '--result', '--template', '--max-workers', '--role', '--model', '--profile', '--replace-with'].includes(token)) {
      values[token.slice(2)] = rest[++index];
      if (values[token.slice(2)] === undefined || values[token.slice(2)].startsWith('--')) throw new Error(`${token} requires a value`);
    } else if (token.startsWith('--')) {
      throw new Error('unknown option: ' + token);
    } else values.positional.push(token);
  }
  if (command !== 'add-member' && (values.model !== undefined || values.profile !== undefined || values.role !== undefined)) {
    throw new Error('set member role/model/profile in a custom plan or use add-member');
  }
  if (values.backend !== undefined && command !== 'create') throw new Error('select --backend at team creation');
  if (values['max-workers'] !== undefined && !['approve', 'resume'].includes(command)) {
    throw new Error('set --max-workers on approve or resume');
  }
  return values;
}

function print(value, json) {
  if (json) console.log(JSON.stringify(value, null, 2));
  else if (typeof value === 'string') console.log(value);
  else console.log(JSON.stringify(value, null, 2));
}

function renderStatus(state) {
  return {
    id: state.id,
    goal: state.goal,
    phase: state.phase,
    backend: state.backend ?? 'cli',
    maxWorkers: state.maxWorkers ?? null,
    ready: findReadyTasks(state).map(({ id }) => id),
    members: state.members.map(({ name, role, status, currentTaskId, model, profile }) => ({
      name, role, status, currentTaskId, model, profile,
    })),
    tasks: state.tasks.map(({ id, kind = 'work', subject, description, assignee, dependencies, status, output, attempt, acceptance, verify }) => ({
      id, kind, subject, description, assignee, dependencies, status, output, attempt, acceptance, verify,
    })),
  };
}

async function listTeams(workspace) {
  const teams = [];
  for (const collection of ['teams', 'archives']) {
    const parent = join(teamRoot(workspace), collection);
    const entries = await readdir(parent, { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries.filter((entry) => entry.isDirectory())) {
      try {
        const { id, goal, phase, backend = 'cli', updatedAt } = await loadTeam(join(parent, entry.name));
        teams.push({ id, goal, phase, backend, updatedAt, archived: collection === 'archives' });
      } catch (error) {
        if (error.code !== 'ENOENT') teams.push({ id: entry.name, error: error.message });
      }
    }
  }
  return teams.sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''));
}

async function findTeamDir(workspace, id, includeArchive = false) {
  const root = teamRoot(workspace);
  if (id) {
    if (!teamIdPattern.test(id)) throw new Error('Invalid team id');
    const dir = join(root, 'teams', id);
    if (includeArchive) {
      try { await access(dir); } catch (error) {
        if (error.code === 'ENOENT') return join(root, 'archives', id);
        throw error;
      }
    }
    return dir;
  }
  const entries = await readdir(join(root, 'teams'), { withFileTypes: true }).catch(() => []);
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const state = await loadTeam(join(root, 'teams', entry.name));
      if (state.phase !== 'completed' && state.phase !== 'archived') candidates.push(join(root, 'teams', entry.name));
    } catch {
      // Invalid directories are diagnosed explicitly by doctor.
    }
  }
  if (candidates.length === 0) throw new Error('no active team found');
  if (candidates.length > 1) throw new Error('multiple active teams found; provide a team id');
  return candidates[0];
}

async function doctor(workspace) {
  const checks = [];
  checks.push({ name: 'node-version', ok: Number(process.versions.node.split('.')[0]) >= 22, detail: process.versions.node });
  const bin = process.env.CODEX_BIN || 'codex';
  const help = await new Promise((resolveResult) => {
    const child = spawn(bin, ['exec', '--help'], { cwd: workspace, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.once('error', (error) => resolveResult({ ok: false, detail: error.message }));
    child.once('close', (code) => resolveResult({ ok: code === 0, detail: code === 0 ? 'codex exec is available' : stderr.trim() || `exit ${code}` }));
  });
  checks.push({ name: 'codex-exec', ...help });
  const root = teamRoot(workspace);
  try {
    await mkdir(root, { recursive: true });
    await access(root, constants.R_OK | constants.W_OK);
    checks.push({ name: 'workspace-state', ok: true, detail: root });
  } catch (error) {
    checks.push({ name: 'workspace-state', ok: false, detail: error.message });
  }
  const activeRoot = join(root, 'teams');
  const entries = await readdir(activeRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.filter((item) => item.isDirectory())) {
    try {
      const state = await loadTeam(join(activeRoot, entry.name));
      checks.push({ name: `team:${entry.name}`, ok: true, detail: state.phase });
    } catch (error) {
      checks.push({ name: `team:${entry.name}`, ok: false, detail: error.message });
    }
  }
  return { ok: checks.every((check) => check.ok), checks };
}

async function create(values, workspace) {
  const goal = values.goal;
  if (!goal) throw new Error('create requires --goal <text>');
  if (values.plan && values.template) throw new Error('use either --plan or --template');
  if (values.template && !['engineering', 'research'].includes(values.template)) throw new Error('unknown team template');
  const plan = values.plan
    ? await readJsonInput(resolve(workspace, values.plan))
    : createDefaultPlan(goal, values.template);
  const state = createTeamState(goal, plan);
  const backend = values.backend ?? 'cli';
  checkBackend(backend, state.members);
  state.backend = backend;
  const root = join(teamRoot(workspace), 'teams', state.id);
  await mkdir(root, { recursive: true });
  await writeFile(join(teamRoot(workspace), '.gitignore'), '*\n', { flag: 'wx' }).catch((error) => {
    if (error.code !== 'EEXIST') throw error;
  });
  await teamLock(workspace, root, async () => {
    await saveTeam(root, state);
    await appendEvent(root, 'team/staged');
  });
  return { message: 'Plan created. Review it, then run agent-team approve <team-id>. No members were started.', team: renderStatus(state) };
}

async function stopTeam(state, root) {
  resetUnfinished(state, { retryFailed: false });
  state.phase = 'halted';
  state.haltedAt = new Date().toISOString();
  state.updatedAt = state.haltedAt;
  for (const member of state.members) {
    member.status = member.status === 'completed' ? 'completed' : 'idle';
    member.pid = null;
    member.currentTaskId = null;
  }
  await saveTeam(root, state);
  await appendEvent(root, 'team/halted');
  return state;
}

async function stopRequested(root) {
  return access(join(root, 'stop.request')).then(() => true, (error) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

async function runMember({ workspace, state, root, task, member, signal, launch }) {
  const runId = randomUUID();
  const runRoot = join(root, 'runs', runId);
  const attemptId = randomUUID();
  task.attempt += 1;
  task.attemptId = attemptId;
  transitionTask(state, task.id, 'claimed', { attemptId });
  member.status = 'running';
  member.currentTaskId = task.id;
  member.runId = runId;
  await mkdir(runRoot, { recursive: true });
  const schemaPath = join(runRoot, 'result.schema.json');
  const reviewFields = task.kind === 'review' ? {
    verdict: { type: 'string', enum: ['pass', 'changes_requested'] },
    acceptanceResults: { type: 'array', items: { type: 'string' } },
  } : {};
  await writeFile(schemaPath, `${JSON.stringify({
    type: 'object',
    additionalProperties: false,
    required: ['status', 'summary', 'commandsRun', 'changedPaths', ...Object.keys(reviewFields)],
    properties: {
      status: { type: 'string', enum: ['completed', 'failed'] },
      summary: { type: 'string' },
      commandsRun: { type: 'array', items: { type: 'string' } },
      changedPaths: { type: 'array', items: { type: 'string' } },
      ...reviewFields,
    },
  }, null, 2)}\n`, 'utf8');
  const prompt = buildMemberPrompt({
    state, member, task, workspace, attemptId,
    dependencies: dependencyReports(state, task), messages: await readInbox(root, member.name),
  });
  await writeFile(join(runRoot, 'prompt.md'), prompt, 'utf8');
  if (signal.aborted) return;
  transitionTask(state, task.id, 'in_progress', { attemptId });
  const outputPath = join(runRoot, 'result.txt');
  const child = launch({ workspace, outputPath, schemaPath, prompt, model: member.model, profile: member.profile });
  member.pid = child.pid ?? null;

  const stdoutPath = join(runRoot, 'stdout.log');
  const stderrPath = join(runRoot, 'stderr.log');
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const exit = new Promise((resolveResult) => {
    child.once('error', (error) => resolveResult({ error }));
    child.once('close', (exitCode) => resolveResult({ exitCode }));
  });
  let forceStop;
  const stopChild = () => {
    child.kill();
    forceStop = setTimeout(() => child.kill('SIGKILL'), 3000);
    forceStop.unref();
  };
  signal.addEventListener('abort', stopChild, { once: true });
  let outcome;
  try {
    await saveTeam(root, state);
    await appendEvent(root, 'member/start', { member: member.name, taskId: task.id, runId, attemptId, pid: child.pid });
    outcome = await exit;
  } catch (error) {
    stopChild();
    await exit;
    throw error;
  } finally {
    signal.removeEventListener('abort', stopChild);
    clearTimeout(forceStop);
  }
  const { exitCode, error: spawnError } = outcome;
  if (spawnError) {
    const error = spawnError;
    transitionTask(state, task.id, 'failed', { attemptId, output: error.message });
    member.status = 'failed';
    member.currentTaskId = null;
    member.pid = null;
    await saveTeam(root, state);
    await appendEvent(root, 'task/failed', { member: member.name, taskId: task.id, runId, attemptId, error: error.message });
    return false;
  }
  await Promise.all([
    writeFile(stdoutPath, stdout, 'utf8'),
    writeFile(stderrPath, stderr, 'utf8'),
  ]);
  if (signal.aborted) return;
  let finalMessage = '';
  try { finalMessage = await readFile(outputPath, 'utf8'); } catch { /* command may exit before creating its last-message file */ }
  let memberResult;
  let resultError;
  try { memberResult = parseMemberResult(finalMessage, task); } catch (error) { resultError = error.message; }
  const completed = exitCode === 0 && memberResult?.status === 'completed';
  const output = memberResult
    ? JSON.stringify(memberResult)
    : (stderr.trim() || resultError || `codex exec exited with ${exitCode}`);
  transitionTask(state, task.id, completed ? 'completed' : 'failed', {
    attemptId,
    output,
  });
  member.status = completed ? 'idle' : 'failed';
  member.currentTaskId = null;
  member.pid = null;
  await saveTeam(root, state);
  await appendEvent(root, completed ? 'task/completed' : 'task/failed', { member: member.name, taskId: task.id, runId, attemptId, exitCode });
  return completed;
}

async function schedule(state, root, workspace, { maxWorkers = state.maxWorkers ?? Infinity, launch = startCodexExec } = {}) {
  await unlink(join(root, 'stop.request')).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  state.phase = 'running';
  state.maxWorkers = Number.isFinite(maxWorkers) ? maxWorkers : null;
  state.updatedAt = new Date().toISOString();
  for (const member of state.members) Object.assign(member, { status: 'idle', currentTaskId: null, pid: null });
  await saveTeam(root, state);
  const failures = [];
  const active = new Map();
  const controller = new AbortController();
  const checkStop = setInterval(() => {
    stopRequested(root).then((requested) => {
      if (requested) controller.abort();
    }).catch((error) => {
      failures.push(error.message);
      controller.abort();
    });
  }, 300);
  try {
    while (!controller.signal.aborted) {
      if (await stopRequested(root)) {
        controller.abort();
        break;
      }
      const assigned = new Set();
      for (const task of findReadyTasks(state)) {
        if (active.size >= maxWorkers) break;
        const member = state.members.find(({ name }) => name === task.assignee);
        if (assigned.has(member.name)) continue;
        assigned.add(member.name);
        const work = runMember({ workspace, state, root, task, member, signal: controller.signal, launch })
          .catch((error) => {
            failures.push(error.message);
            controller.abort();
          })
          .finally(() => active.delete(task.id));
        active.set(task.id, work);
      }
      if (!active.size) break;
      await Promise.race(active.values());
    }
  } finally {
    clearInterval(checkStop);
    await Promise.all(active.values());
    resetUnfinished(state, { retryFailed: false });
    for (const member of state.members.filter(({ status }) => status === 'running')) {
      Object.assign(member, { status: 'idle', currentTaskId: null, pid: null });
    }
  }
  const allCompleted = state.tasks.every((task) => task.status === 'completed' || task.status === 'cancelled');
  state.phase = allCompleted ? 'completed' : 'halted';
  state.updatedAt = new Date().toISOString();
  if (failures.length) state.failures = failures;
  await saveTeam(root, state);
  await appendEvent(root, state.phase === 'completed' ? 'team/completed' : 'team/halted', { failures });
  return { team: renderStatus(state), failures };
}

async function runWithOptionalDashboard({ workspace, id, enabled, dashboardFactory, run }) {
  let dashboard = null;
  let dashboardError = null;
  if (enabled) {
    try {
      dashboard = await dashboardFactory({ workspace, teamId: id });
    } catch (error) {
      dashboardError = error.message;
    }
  }
  try {
    const result = await run();
    if (!enabled) return result;
    return {
      ...result,
      dashboard: dashboard
        ? { url: dashboard.url, browserError: dashboard.browserError }
        : { error: dashboardError || 'Dashboard could not be started' },
    };
  } finally {
    if (dashboard) await dashboard.close().catch(() => undefined);
  }
}

async function approve(workspace, id, options = {}) {
  const dir = await findTeamDir(workspace, id);
  const initial = await loadTeam(dir);
  if (initial.backend === 'native') {
    if (options.dashboard) throw new Error('open a native team with the separate dashboard command');
    return nativeCommand(workspace, dir, 'approve', options);
  }
  return runWithOptionalDashboard({
    workspace, id: initial.id, enabled: options.dashboard, dashboardFactory: options.dashboardFactory ?? startDashboardServer,
    run: () => teamLock(workspace, dir, async () => {
      const state = await loadTeam(dir);
      if (state.phase !== 'staged' && state.phase !== 'halted') throw new Error(`team cannot be approved from phase ${state.phase}`);
      if (state.phase === 'halted') resetUnfinished(state);
      await appendEvent(dir, 'team/approved');
      return schedule(state, dir, workspace, options);
    }),
  });
}

async function resume(workspace, id, options = {}) {
  const dir = await findTeamDir(workspace, id);
  const initial = await loadTeam(dir);
  if (initial.backend === 'native') {
    if (options.dashboard) throw new Error('open a native team with the separate dashboard command');
    return nativeCommand(workspace, dir, 'resume', options);
  }
  return runWithOptionalDashboard({
    workspace, id: initial.id, enabled: options.dashboard, dashboardFactory: options.dashboardFactory ?? startDashboardServer,
    run: () => teamLock(workspace, dir, async () => {
      const state = await loadTeam(dir);
      if (!['halted', 'running'].includes(state.phase)) throw new Error(`team cannot be resumed from phase ${state.phase}`);
      resetUnfinished(state);
      await appendEvent(dir, 'team/resume');
      return schedule(state, dir, workspace, options);
    }),
  });
}

async function nativeCommand(workspace, dir, command, values = { positional: [] }) {
  return teamLock(workspace, dir, async () => {
    const state = await loadTeam(dir);
    const result = await updateNativeTeam(dir, state, command, values, workspace);
    return { ...result, team: renderStatus(state) };
  }, { retryMs: 3000 });
}

export async function main(args, services = {}) {
  const values = parseArgs(args);
  const workspace = resolve(values.workspace || process.cwd());
  const maxWorkers = values['max-workers'] === undefined ? undefined : Number(values['max-workers']);
  if (maxWorkers !== undefined && (!Number.isSafeInteger(maxWorkers) || maxWorkers < 1)) {
    throw new Error('--max-workers must be a positive integer');
  }
  const runOptions = {
    dashboard: values.dashboard,
    dashboardFactory: services.startDashboardServer,
    launch: services.startCodexExec,
    maxWorkers,
  };
  switch (values.command) {
    case 'create':
      return print(await create(values, workspace), values.json);
    case 'status': {
      const dir = await findTeamDir(workspace, values.positional[0], true);
      return print(renderStatus(await loadTeam(dir)), values.json);
    }
    case 'list':
      return print({ teams: await listTeams(workspace) }, values.json);
    case 'dashboard': {
      const dir = await findTeamDir(workspace, values.positional[0], true);
      await watchDashboard(dir);
      return;
    }
    case '--version': {
      const { version } = await readJsonInput(new URL('./package.json', import.meta.url));
      return print(values.json ? { version } : version, values.json);
    }
    case 'help':
    case '--help':
    case undefined:
      return print(`agent-team <command> [--workspace PATH] [--json]
  create --goal TEXT [--backend native|cli] [--template engineering|research | --plan FILE]
  revise TEAM --plan FILE
  approve TEAM [--max-workers N] [--dashboard]
  resume TEAM [--max-workers N] [--dashboard]
  list | status [TEAM] | stop TEAM | dashboard TEAM | archive TEAM | doctor | --version
  reassign TEAM TASK MEMBER
  add-member TEAM NAME [--role TEXT] [--model MODEL] [--profile PROFILE]
  remove-member TEAM NAME [--replace-with MEMBER]
  add-task TEAM (--task-file FILE | --task JSON)
  amend TEAM TASK --task-file PATCH_FILE
  claim TEAM TASK
  report TEAM TASK --attempt ID --result FILE
  message TEAM RECIPIENT --text TEXT [--task TASK --attempt ID]
  inbox TEAM [MEMBER]
Native teams use claim/report and a separate dashboard command.
CLI teams (default) run codex exec automatically and support --dashboard.`, false);
    case 'revise':
    case 'reassign':
    case 'add-member':
    case 'remove-member':
    case 'amend':
    case 'add-task': {
      const [id, taskId, assignee] = values.positional;
      const dir = await findTeamDir(workspace, id);
      const liveEdit = !['revise', 'reassign'].includes(values.command);
      if (liveEdit) checkEditable(await loadTeam(dir));
      const result = await teamLock(workspace, dir, async () => {
        const state = await loadTeam(dir);
        if (liveEdit) checkEditable(state);
        if (values.command === 'revise') {
          if (!values.plan) throw new Error('revise requires --plan <file>');
          await revisePlan(dir, state, await readJsonInput(resolve(workspace, values.plan)));
        } else if (values.command === 'add-member' || values.command === 'remove-member') {
          await changeMember(dir, state, values.command, taskId, values);
        } else if (values.command === 'amend') {
          if (!values['task-file']) throw new Error('amend requires --task-file <file>');
          await amendTask(dir, state, taskId, await readJsonInput(resolve(workspace, values['task-file'])));
        } else if (values.command === 'add-task') {
          if (Boolean(values.task) === Boolean(values['task-file'])) {
            throw new Error('add-task requires exactly one of --task-file <file> or --task <json>');
          }
          const task = values.task ? JSON.parse(values.task) : await readJsonInput(resolve(workspace, values['task-file']));
          await addTask(dir, state, task);
        } else {
          await reassignTask(dir, state, taskId, assignee);
        }
        return { team: renderStatus(state) };
      }, { retryMs: liveEdit ? 3000 : 0 });
      return print(result, values.json);
    }
    case 'claim':
    case 'report': {
      const dir = await findTeamDir(workspace, values.positional[0]);
      return print(await nativeCommand(workspace, dir, values.command, values), values.json);
    }
    case 'message': {
      const [id, recipient] = values.positional;
      const dir = await findTeamDir(workspace, id);
      const send = async () => sendTeamMessage(dir, await loadTeam(dir), {
        recipient, text: values.text, taskId: values.task, attempt: values.attempt,
      });
      const state = await loadTeam(dir);
      const message = state.backend === 'native' ? await teamLock(workspace, dir, send, { retryMs: 3000 }) : await send();
      return print({ message }, values.json);
    }
    case 'inbox': {
      const [id, recipient = 'captain'] = values.positional;
      const dir = await findTeamDir(workspace, id, true);
      return print(await teamInbox(dir, recipient), values.json);
    }
    case 'approve':
      return print(await approve(workspace, values.positional[0], runOptions), values.json);
    case 'resume':
      return print(await resume(workspace, values.positional[0], runOptions), values.json);
    case 'stop': {
      const dir = await findTeamDir(workspace, values.positional[0]);
      const initial = await loadTeam(dir);
      if (initial.backend === 'native') return print(await nativeCommand(workspace, dir, 'stop'), values.json);
      if (initial.phase !== 'running') throw new Error('stop requires a running team');
      try {
        const state = await teamLock(workspace, dir, async () => {
          const current = await loadTeam(dir);
          return current.phase === 'running' ? stopTeam(current, dir) : current;
        });
        return print({ team: renderStatus(state) }, values.json);
      } catch (error) {
        if (error.code !== 'TEAM_LOCKED') throw error;
        await writeFile(join(dir, 'stop.request'), '', 'utf8');
        return print({ message: 'Stop requested. Check status before resuming.', team: renderStatus(await loadTeam(dir)) }, values.json);
      }
    }
    case 'archive': {
      const dir = await findTeamDir(workspace, values.positional[0]);
      const result = await teamLock(workspace, dir, async () => {
        const state = await loadTeam(dir);
        if (!['halted', 'completed'].includes(state.phase)) throw new Error('stop or complete the team before archiving it');
        const destination = join(teamRoot(workspace), 'archives', basename(dir));
        await mkdir(join(teamRoot(workspace), 'archives'), { recursive: true });
        await rename(dir, destination);
        return { archived: state.id, path: destination };
      });
      return print(result, values.json);
    }
    case 'doctor':
      return print(await doctor(workspace), values.json);
    default:
      throw new Error('unknown command. Run agent-team --help for usage.');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`agent-team: ${error.message}`);
    process.exitCode = 1;
  });
}
