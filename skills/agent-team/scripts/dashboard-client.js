const labels = {
  staged: '待批准', idle: '空闲', running: '运行中', completed: '已完成',
  failed: '失败', pending: '等待依赖', claimed: '准备中', in_progress: '进行中',
  cancelled: '已取消', halted: '已暂停', ready: '可执行', queued: '排队中',
};

const svgNamespace = 'http://www.w3.org/2000/svg';
const get = (id) => document.getElementById(id);
const setText = (id, value) => { get(id).textContent = value; };
const time = (value) => value ? new Date(value).toLocaleTimeString() : '';
const label = (value) => labels[value] ?? value;
let selectedId;
let snapshot;
let previousContent;
let nodes = new Map();

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function summarize(output) {
  if (!output) return '';
  try { return JSON.parse(output)?.summary ?? output; } catch { return output; }
}

function taskStatus(team, task) {
  if (task.status === 'pending' && team.phase === 'staged') return 'staged';
  if (task.status === 'pending' && team.ready.includes(task.id)) return 'ready';
  if (team.phase === 'halted' && ['pending', 'claimed', 'in_progress'].includes(task.status)) return 'halted';
  if (task.status === 'pending' && task.dependencies.every((id) => team.tasks.find((item) => item.id === id)?.status === 'completed')) return 'queued';
  return task.status;
}

function drawDetail() {
  const task = snapshot.team.tasks.find(({ id }) => id === selectedId);
  if (!task) return;
  for (const [id, node] of nodes) node.setAttribute('aria-pressed', id === selectedId);
  const details = [task.assignee + ' · ' + label(taskStatus(snapshot.team, task))];
  if (task.dependencies.length) details.push('前置任务：' + task.dependencies.join('、'));
  if (task.description) details.push(task.description);
  if (task.acceptance?.length) details.push('验收标准\n' + task.acceptance.map((item) => '• ' + item).join('\n'));
  if (task.verify?.length) details.push('验证方法\n' + task.verify.join('\n'));
  if (task.output) {
    details.push('成员报告\n' + summarize(task.output));
    let result;
    try { result = JSON.parse(task.output); } catch { /* Plain text from an earlier run. */ }
    for (const [key, title] of [['acceptanceResults', '审查依据'], ['commandsRun', '已运行命令'], ['changedPaths', '变更文件']]) {
      if (Array.isArray(result?.[key]) && result[key].length) details.push(title + '\n' + result[key].join('\n'));
    }
  }
  get('detail').replaceChildren(element('h3', task.id + ' · ' + task.subject), element('p', details.join('\n\n')));
}

function drawEdges() {
  if (!snapshot) return;
  const bounds = get('graph').getBoundingClientRect();
  const edges = get('edges');
  edges.style.width = get('tasks').scrollWidth + 'px';
  const paths = [];
  for (const task of snapshot.team.tasks) {
    const to = nodes.get(task.id).getBoundingClientRect();
    for (const dependency of task.dependencies) {
      const from = nodes.get(dependency).getBoundingClientRect();
      const start = from.right - bounds.left;
      const end = to.left - bounds.left;
      const sourceY = from.top + from.height / 2 - bounds.top;
      const targetY = to.top + to.height / 2 - bounds.top;
      const midpoint = (start + end) / 2;
      const path = document.createElementNS(svgNamespace, 'path');
      path.setAttribute('d', 'M ' + start + ' ' + sourceY + ' C ' + midpoint + ' ' + sourceY + ' ' +
        midpoint + ' ' + targetY + ' ' + end + ' ' + targetY);
      paths.push(path);
    }
  }
  edges.replaceChildren(...paths);
}

function drawGraph(team) {
  const byId = new Map(team.tasks.map((task) => [task.id, task]));
  const levels = new Map();
  function level(id) {
    if (!levels.has(id)) {
      levels.set(id, Math.max(0, ...byId.get(id).dependencies.map((dependency) => 1 + level(dependency))));
    }
    return levels.get(id);
  }
  const columns = [];
  const focusedId = document.activeElement?.dataset.taskId;
  nodes = new Map();
  for (const task of team.tasks) {
    const column = level(task.id);
    if (!columns[column]) {
      columns[column] = element('div', undefined, 'stage');
      columns[column].append(element('span', '阶段 ' + (column + 1), 'stage-label'));
    }
    const status = taskStatus(team, task);
    const button = element('button', undefined, 'task ' + status);
    button.type = 'button';
    button.dataset.taskId = task.id;
    button.append(
      element('span', (task.kind === 'review' ? '审查 · ' : '') + task.id, 'task-id'),
      element('h3', task.subject),
      element('div', task.assignee, 'task-owner'),
      element('span', label(status), 'badge ' + status),
    );
    button.addEventListener('click', () => {
      selectedId = task.id;
      drawDetail();
    });
    nodes.set(task.id, button);
    columns[column].append(button);
  }
  get('tasks').replaceChildren(...columns);
  if (!byId.has(selectedId)) selectedId = team.tasks[0]?.id;
  drawDetail();
  if (focusedId) nodes.get(focusedId)?.focus({ preventScroll: true });
  drawEdges();
}

function drawMembers(team) {
  const members = team.members.map((member) => {
    const row = element('div', undefined, 'member');
    const info = element('div');
    const route = [member.profile, member.model].filter(Boolean).join(' / ') ||
      (team.backend === 'native' ? '继承当前会话' : '继承 CLI 配置');
    info.append(element('div', member.name, 'member-name'), element('div', member.role, 'role'), element('div', route, 'role'));
    row.append(element('span', member.name[0].toUpperCase(), 'avatar'), info, element('span', label(member.status), 'member-state'));
    return row;
  });
  get('members').replaceChildren(...members);
}

function drawInbox(team, messages) {
  const reports = team.tasks.filter(({ output }) => output).map((task) => ({
    from: task.assignee, at: task.updatedAt, taskId: task.id, text: summarize(task.output),
  }));
  const recent = [...messages, ...reports].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 20);
  setText('message-count', recent.length ? '最近 ' + recent.length + ' 条' : '');
  const cards = recent.map((message) => {
    const card = element('article', undefined, 'message');
    card.append(
      element('div', message.from + ' · ' + time(message.at), 'message-head'),
      element('p', message.text),
    );
    if (message.taskId) card.append(element('small', message.taskId));
    return card;
  });
  get('messages').replaceChildren(...(recent.length ? cards : [element('p', '暂无消息', 'empty')]));
}

function draw(data) {
  snapshot = data;
  const { team, messages = [] } = data;
  const count = (status) => team.tasks.filter((task) => taskStatus(team, task) === status).length;
  const total = team.tasks.length;
  const completed = count('completed');
  const percentage = Math.round(100 * completed / total) + '%';
  document.title = team.goal + ' · Agent Teams';
  setText('team-name', team.id);
  setText('goal', team.goal);
  setText('updated', label(team.phase) + ' · ' + time(team.updatedAt));
  setText('top-meta', team.members.length + ' 名成员');
  setText('task-count', total + ' 项任务');
  setText('progress-count', completed + ' / ' + total);
  setText('progress-percent', percentage);
  setText('member-count', team.members.length);
  get('ring').style.setProperty('--progress', percentage);
  get('bar').style.width = percentage;
  get('stats').replaceChildren(...['in_progress', 'ready', 'queued', 'pending', 'halted', 'failed', 'cancelled'].flatMap((status) => {
    const number = count(status);
    return number ? [element('span', label(status) + ' ' + number)] : [];
  }));
  drawMembers(team);
  drawGraph(team);
  drawInbox(team, messages);
  setText('connection', team.failures?.length ? team.failures.join(' · ') : '本机 · 只读');
}

async function refresh() {
  try {
    const response = await fetch('/api/status', { cache: 'no-store' });
    if (!response.ok) throw new Error(String(response.status));
    const content = await response.text();
    if (content !== previousContent) {
      draw(JSON.parse(content));
      previousContent = content;
    }
    setText('live', label(snapshot.team.phase));
  } catch {
    setText('live', snapshot ? '离线 · 最后一次同步' : '等待团队状态');
  } finally {
    setTimeout(refresh, 1000);
  }
}

new ResizeObserver(drawEdges).observe(get('tasks'));
refresh();
