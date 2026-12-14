import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve, basename } from 'node:path';
import { withFileLock } from './lock.js';
import { createMemberState, createTaskState, createTeamState, findReadyTasks, loadTeam, saveTeam, teamRoot, transitionTask, validatePlan } from './state.js';
import { parseMemberResult } from './codex-runner.js';

export const teamIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export async function readJsonInput(path) {
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
}

export function checkBackend(backend, members) {
  if (!['cli', 'native'].includes(backend)) throw new Error('--backend must be cli or native');
  if (backend === 'native' && members.some((member) => member.model || member.profile)) {
    throw new Error('model/profile overrides require the CLI backend');
  }
}

export async function revisePlan(dir, state, plan) {
  if (state.phase !== 'staged') throw new Error('revise requires a staged team');
  const { members, tasks } = createTeamState(state.goal, plan);
  checkBackend(state.backend ?? 'cli', members);
  Object.assign(state, { members, tasks, updatedAt: new Date().toISOString() });
  await saveTeam(dir, state);
  await appendEvent(dir, 'team/revised');
}

export async function reassignTask(dir, state, taskId, assignee) {
  if (!['staged', 'halted'].includes(state.phase)) throw new Error('reassign requires a staged or halted team');
  const task = state.tasks.find(({ id }) => id === taskId);
  if (!task) throw new Error('unknown task: ' + taskId);
  if (['completed', 'cancelled'].includes(task.status)) throw new Error('cannot reassign a finished task');
  if (!state.members.some(({ name }) => name === assignee)) throw new Error('unknown team member: ' + assignee);
  const previousAssignee = task.assignee;
  task.assignee = assignee;
  transitionTask(state, taskId, 'pending', { attemptId: task.attemptId, output: null });
  task.attemptId = null;
  await saveTeam(dir, state);
  await appendEvent(dir, 'task/reassigned', { taskId, previousAssignee, assignee });
}

export async function addTask(dir, state, spec) {
  if (state.tasks.some(({ id }) => id === spec?.id)) throw new Error('new task id must be unique');
  validatePlan({ members: state.members, tasks: [...state.tasks, { ...spec, status: 'pending' }] }, state.retired);
  const task = createTaskState(spec);
  state.tasks.push(task);
  state.updatedAt = task.createdAt;
  await saveTeam(dir, state);
  await appendEvent(dir, 'task/created', { taskId: task.id, assignee: task.assignee, dependencies: task.dependencies });
  return task;
}

export function checkEditable(state) {
  if (!['running', 'halted'].includes(state.phase)) throw new Error('requires a running or halted team. Use revise for drafts');
  if (state.phase === 'running' && state.backend !== 'native') throw new Error('stop the CLI team before editing it');
}

export async function amendTask(dir, state, taskId, patch) {
  const task = state.tasks.find(({ id }) => id === taskId);
  if (!task || !['pending', 'failed'].includes(task.status)) throw new Error('amend requires a pending or failed task');
  const allowed = ['subject', 'description', 'dependencies', 'acceptance', 'verify'];
  if (!patch || typeof patch !== 'object' || !Object.keys(patch).length || Object.keys(patch).some((key) => !allowed.includes(key))) {
    throw new Error('amend accepts a patch with ' + allowed.join(', '));
  }
  const previous = Object.fromEntries(Object.keys(patch).map((key) => [key, task[key]]));
  const updated = { ...task, ...patch };
  validatePlan({ members: state.members, tasks: state.tasks.map((item) => item === task ? updated : item) }, state.retired);
  const normalized = createTaskState(updated);
  for (const key of Object.keys(patch)) task[key] = normalized[key];
  task.updatedAt = state.updatedAt = normalized.updatedAt;
  await saveTeam(dir, state);
  await appendEvent(dir, 'task/amended', { taskId, previous, patch, report: task.output });
}

export async function changeMember(dir, state, command, name, options) {
  const replacement = options['replace-with'];
  if (command === 'add-member') {
    if (state.retired?.includes(name)) throw new Error('member name is retired');
    const member = { name, role: options.role, model: options.model, profile: options.profile };
    validatePlan({ members: [...state.members, member], tasks: state.tasks }, state.retired);
    checkBackend(state.backend ?? 'cli', [member]);
    state.members.push(createMemberState(member, 'idle'));
  } else {
    const member = state.members.find((entry) => entry.name === name);
    if (!member) throw new Error('unknown team member: ' + name);
    if (member.currentTaskId || member.status === 'running') throw new Error('stop active work before removing its owner');
    if (state.members.length === 1) throw new Error('cannot remove the last member');
    const remaining = state.members.filter((entry) => entry !== member);
    const unfinished = state.tasks.filter((task) => task.assignee === name && !['completed', 'cancelled'].includes(task.status));
    if ((unfinished.length || replacement) && !remaining.some((entry) => entry.name === replacement)) {
      throw new Error('use --replace-with and another member name for unfinished tasks');
    }
    for (const task of unfinished) task.assignee = replacement;
    state.members = remaining;
    (state.retired ??= []).push(name);
    validatePlan(state, state.retired);
  }
  state.updatedAt = new Date().toISOString();
  await saveTeam(dir, state);
  await appendEvent(dir, command === 'add-member' ? 'member/added' : 'member/removed', { name, replacement });
}

export function teamLock(workspace, dir, change, options) {
  return withFileLock(join(teamRoot(workspace), 'locks', basename(dir) + '.lock'), change, options);
}

export function resetUnfinished(state, { retryFailed = true } = {}) {
  for (const task of state.tasks) {
    if (!['claimed', 'in_progress'].includes(task.status) && !(retryFailed && task.status === 'failed')) continue;
    transitionTask(state, task.id, 'pending', { attemptId: task.attemptId, output: null });
    task.attemptId = null;
  }
  if (retryFailed) delete state.failures;
}

export async function appendEvent(dir, type, data = {}) {
  const event = { id: randomUUID(), ts: new Date().toISOString(), type, data };
  await writeFile(join(dir, 'events.jsonl'), JSON.stringify(event) + '\n', { flag: 'a', encoding: 'utf8' });
}

export function dependencyReports(state, task) {
  return task.dependencies.map((id) => {
    const { subject, assignee, output } = state.tasks.find((candidate) => candidate.id === id);
    let summary = String(output ?? '');
    try { summary = parseMemberResult(output).summary; } catch { /* Older tasks may contain plain text. */ }
    return { id, subject, assignee, summary: summary.slice(0, 16000) };
  });
}

export async function readInbox(dir, recipient) {
  const mailbox = join(dir, 'mailbox');
  const entries = await readdir(mailbox).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const messages = await Promise.all(entries.filter((name) => /^\d{13}-[a-f\d-]{36}\.json$/.test(name))
    .sort().map(async (name) => JSON.parse(await readFile(join(mailbox, name), 'utf8'))));
  return messages.filter((message) => message.to === recipient || message.to === 'all');
}

function checkRecipient(state, recipient) {
  if (!['captain', 'all'].includes(recipient) && !state.members.some(({ name }) => name === recipient)) {
    throw new Error('unknown mailbox: ' + recipient);
  }
}

function activeTask(state, id, attempt) {
  const task = state.tasks.find((candidate) => candidate.id === id);
  if (state.phase !== 'running' || task?.status !== 'in_progress' || !attempt || task.attemptId !== attempt) {
    throw new Error('stale or inactive task attempt: ' + id);
  }
  return task;
}

export async function sendTeamMessage(dir, state, { recipient, text, taskId, attempt }) {
  if (state.phase !== 'running') throw new Error('messaging requires a running team');
  checkRecipient(state, recipient);
  if (typeof text !== 'string' || !text.trim() || text.length > 16000) {
    throw new Error('message must contain 1–16000 characters');
  }
  const task = taskId || attempt ? activeTask(state, taskId, attempt) : null;
  const mailbox = join(dir, 'mailbox');
  await mkdir(mailbox, { recursive: true });
  const id = randomUUID();
  const message = {
    id, at: new Date().toISOString(), from: task?.assignee ?? 'captain', to: recipient,
    taskId: task?.id ?? null, attemptId: task?.attemptId ?? null, text: text.trim(),
  };
  const filename = join(mailbox, Date.now() + '-' + id + '.json');
  await writeFile(filename + '.tmp', JSON.stringify(message), { encoding: 'utf8', flag: 'wx' });
  await rename(filename + '.tmp', filename);
  return message;
}

export async function updateNativeTeam(dir, state, command, values, workspace) {
  if (state.backend !== 'native') throw new Error('this command requires a native team');
  const taskId = values.positional?.[1];
  let result = {};
  switch (command) {
    case 'approve':
      if (state.phase !== 'staged') throw new Error('approve requires a staged team');
      state.phase = state.tasks.every(({ status }) => ['completed', 'cancelled'].includes(status)) ? 'completed' : 'running';
      break;
    case 'resume':
      if (!['halted', 'running'].includes(state.phase)) throw new Error('resume requires a halted or interrupted team');
      resetUnfinished(state);
      state.phase = 'running';
      break;
    case 'stop':
      if (state.phase !== 'running') throw new Error('stop requires a running team');
      resetUnfinished(state, { retryFailed: false });
      state.phase = 'halted';
      break;
    case 'claim': {
      if (state.phase !== 'running') throw new Error('claim requires a running team');
      const task = findReadyTasks(state).find((candidate) => candidate.id === taskId);
      if (!task) throw new Error('task is not ready: ' + taskId);
      const member = state.members.find(({ name }) => name === task.assignee);
      const attemptId = randomUUID();
      task.attempt += 1;
      transitionTask(state, taskId, 'in_progress', { attemptId });
      member.status = 'running';
      member.currentTaskId = taskId;
      result = { task, member, attemptId, dependencies: dependencyReports(state, task), messages: (await readInbox(dir, member.name)).slice(-10) };
      break;
    }
    case 'report': {
      const task = activeTask(state, taskId, values.attempt);
      if (!values.result) throw new Error('report requires --result <file>');
      const report = parseMemberResult((await readFile(resolve(workspace, values.result), 'utf8')).replace(/^\uFEFF/, ''), task);
      transitionTask(state, taskId, report.status, { attemptId: values.attempt, output: JSON.stringify(report) });
      const member = state.members.find(({ name }) => name === task.assignee);
      member.status = report.status === 'failed' ? 'failed' : 'idle';
      member.currentTaskId = null;
      if (!findReadyTasks(state).length && !state.tasks.some((task) => task.status === 'in_progress')) {
        state.phase = state.tasks.every(({ status }) => ['completed', 'cancelled'].includes(status)) ? 'completed' : 'halted';
      }
      result = { task };
      break;
    }
    default:
      throw new Error('unknown native team command');
  }
  if (['approve', 'resume'].includes(command) && values.maxWorkers !== undefined) state.maxWorkers = values.maxWorkers;
  if (['approve', 'resume', 'stop'].includes(command)) {
    for (const member of state.members) {
      member.status = 'idle';
      member.currentTaskId = null;
    }
  }
  state.updatedAt = new Date().toISOString();
  await saveTeam(dir, state);
  await appendEvent(dir, 'native/' + command, { taskId, attemptId: result.attemptId ?? values.attempt });
  return result;
}

export async function teamInbox(dir, recipient) {
  const state = await loadTeam(dir);
  if (!state.retired?.includes(recipient)) checkRecipient(state, recipient);
  return { recipient, messages: await readInbox(dir, recipient) };
}
