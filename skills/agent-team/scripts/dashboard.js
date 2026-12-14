import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findReadyTasks, loadTeam, teamRoot } from './state.js';
import { readInbox, teamIdPattern } from './coordination.js';

const dashboardHtmlPath = fileURLToPath(new URL('./dashboard.html', import.meta.url));
const dashboardScriptPath = fileURLToPath(new URL('./dashboard-client.js', import.meta.url));

export function openDashboardInBrowser(url, platform = process.platform) {
  const command = platform === 'win32'
    ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : platform === 'darwin'
      ? ['open', [url]]
      : ['xdg-open', [url]];
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command[1], { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}

function projectTeam(state) {
  return {
    id: state.id,
    goal: state.goal,
    phase: state.phase,
    backend: state.backend ?? 'cli',
    updatedAt: state.updatedAt,
    ready: findReadyTasks(state).map(({ id }) => id),
    members: state.members.map(({ name, role, status, currentTaskId, model, profile }) => ({
      name, role, status, currentTaskId, model, profile,
    })),
    tasks: state.tasks.map(({ id, kind, subject, description, assignee, dependencies, status, output, updatedAt, acceptance, verify }) => ({
      id, kind, subject, description, assignee, dependencies, status, output, updatedAt, acceptance, verify,
    })),
    failures: state.failures ?? [],
  };
}

export async function startDashboardServer({ workspace, teamId, teamDir, browserOpener = openDashboardInBrowser }) {
  if (teamDir === undefined && (typeof teamId !== 'string' || !teamIdPattern.test(teamId))) {
    throw new Error('Invalid team id');
  }
  const [html, script] = await Promise.all([readFile(dashboardHtmlPath), readFile(dashboardScriptPath)]);
  teamDir ??= join(teamRoot(workspace), 'teams', teamId);
  const server = createServer(async (request, response) => {
    if (request.headers.host !== '127.0.0.1:' + server.address().port) {
      sendJson(response, 403, { error: 'Local dashboard address required' });
      return;
    }
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' });
      response.end('Method not allowed');
      return;
    }
    if (request.url === '/api/status') {
      try {
        const team = projectTeam(await loadTeam(teamDir));
        sendJson(response, 200, { team, messages: (await readInbox(teamDir, 'captain')).slice(-30) });
      } catch (error) {
        if (error.code === 'ENOENT') sendJson(response, 404, { error: 'Team state not found' });
        else sendJson(response, 500, { error: 'Unable to read team state' });
      }
      return;
    }
    if (request.url === '/' || request.url === '/index.html') {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      response.end(html);
      return;
    }
    if (request.url === '/dashboard-client.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      response.end(script);
      return;
    }
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/`;
  let browserError = null;
  try {
    await browserOpener(url);
  } catch (error) {
    browserError = error.message;
  }

  let closed = false;
  return {
    url,
    browserError,
    async close({ finalRefreshGraceMs = 1100 } = {}) {
      if (closed) return;
      closed = true;
      if (finalRefreshGraceMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, finalRefreshGraceMs));
      }
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

export async function watchDashboard(teamDir) {
  await loadTeam(teamDir);
  const dashboard = await startDashboardServer({ teamDir });
  console.log('Agent Team dashboard: ' + dashboard.url);
  if (dashboard.browserError) console.error(dashboard.browserError);
  console.log('Press Ctrl+C to close the dashboard.');
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    await new Promise((resolve) => stop.signal.addEventListener('abort', resolve, { once: true }));
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await dashboard.close({ finalRefreshGraceMs: 0 });
  }
}
