import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createTeamState, findReadyTasks, transitionTask } from '../skills/agent-team/scripts/state.js';
import { dependencyReports } from '../skills/agent-team/scripts/coordination.js';

test('the README example waits for all three price reports before review', async () => {
  const plan = JSON.parse(await readFile(new URL('../examples/token-pricing.json', import.meta.url), 'utf8'));
  const state = createTeamState('Compare text API pricing', plan);
  assert.equal(state.phase, 'staged');
  assert.deepEqual(findReadyTasks(state), []);
  state.phase = 'running';
  const initial = findReadyTasks(state);
  assert.deepEqual(initial.map(task => task.assignee).sort(), ['deepseek', 'doubao', 'kimi']);
  for (const task of initial) {
    assert.equal(findReadyTasks(state).some(candidate => candidate.id === 'audit'), false);
    transitionTask(state, task.id, 'in_progress');
    transitionTask(state, task.id, 'completed', {
      output: JSON.stringify({ status: 'completed', summary: task.subject, commandsRun: [], changedPaths: [] }),
    });
  }
  const ready = findReadyTasks(state);
  assert.deepEqual(ready.map(task => task.id), ['audit']);
  assert.equal(ready[0].kind, 'review');
  assert.equal(ready[0].assignee, 'reviewer');
  assert.deepEqual(dependencyReports(state, ready[0]).map(report => report.summary).sort(), ['DeepSeek', 'Doubao', 'Kimi']);
});
