/**
 * Cross-workspace addressing, the DSH counterpart of the Codex adapter's
 * explicit `workspaceRoot` parameter.
 *
 * Two degrees of freedom are covered here:
 *   1. one workspace holds many projects (`projectId`, pre-existing);
 *   2. one conversation may address another workspace — permanently via
 *      `/shared workspace <path>`, or once via a call's own `workspaceRoot`.
 *
 * The service-level tests need no cordis at all; the last test drives the real
 * `apply()` with a minimal fake registrant context, so the tool schemas and the
 * command handler are exercised, not just the pure handlers.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SharedStateService } from '../lib/handlers.js';
import { apply, Config } from '../lib/index.js';

/** One isolated data root plus two workspace directories, `alpha` and `beta`. */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-shared-state-ws-'));
  const wsA = join(root, 'alpha');
  const wsB = join(root, 'beta');
  mkdirSync(wsA);
  mkdirSync(wsB);
  // Windows keeps the SQLite files locked until every handle is released.
  t.after(async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        rmSync(root, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  });
  return { dataRoot: join(root, 'data'), wsA, wsB };
}

const caller = (cwd, sessionId = 'session-a') => ({ cwd, sessionId, agentPreset: null });

/** Assert a thrown StateError carries a specific code (messages are prose). */
function throwsCode(run, code) {
  assert.throws(run, (error) => {
    assert.equal(error.code, code, `expected code ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

/** Minimal registrant context: enough of cordis for `apply()` to run. */
function fakeCtx() {
  const tools = new Map();
  const commands = [];
  const prompts = [];
  const disposers = [];
  const ctx = {
    effect: (fn) => { disposers.push(fn()); },
    tools: { register: (tool) => { tools.set(tool.name, tool); } },
    systemPrompt: { section: (entry) => prompts.push(entry), context: (entry) => prompts.push(entry) },
    inject: (deps, callback) => {
      if (deps.includes('commands')) callback({ commands: { register: (entry) => commands.push(entry) } });
    },
    get: () => undefined,
  };
  return { ctx, tools, commands, prompts, dispose: () => disposers.forEach((fn) => fn?.()) };
}

test('a declared workspace redirects reads and writes to that ledger', (t) => {
  const { dataRoot, wsA, wsB } = fixture(t);
  const service = new SharedStateService({ dataRoot, enabledByDefault: true });
  t.after(() => service.close());
  const a = caller(wsA, 'session-a');

  service.createTask(a, { taskId: 'task-alpha', goal: 'alpha work' });
  service.setWorkspace('session-a', wsB);
  service.createTask(a, { taskId: 'task-beta', goal: 'beta work' });

  const beta = service.surface(a, {});
  assert.equal(beta.workspace.name, 'beta');
  assert.deepEqual(beta.surface.tasks.map((task) => task.taskId), ['task-beta']);

  service.setWorkspace('session-a', '');
  const alpha = service.surface(a, {});
  assert.equal(alpha.workspace.name, 'alpha');
  assert.deepEqual(alpha.surface.tasks.map((task) => task.taskId), ['task-alpha']);
});

test("a call's workspaceRoot overrides the declaration for that call only", (t) => {
  const { dataRoot, wsA, wsB } = fixture(t);
  const service = new SharedStateService({ dataRoot, enabledByDefault: true });
  t.after(() => service.close());
  const a = caller(wsA, 'session-a');

  service.setWorkspace('session-a', wsB);
  assert.equal(service.surface(a, { workspaceRoot: wsA }).workspace.name, 'alpha');
  assert.equal(service.surface(a, {}).workspace.name, 'beta', 'the one-off override must not stick');
  assert.equal(service.surface(caller(wsA, 'session-b'), {}).workspace.name, 'alpha', 'other sessions are untouched');
});

test('the default project follows the addressed workspace name', (t) => {
  const { dataRoot, wsA, wsB } = fixture(t);
  const service = new SharedStateService({ dataRoot, enabledByDefault: true });
  t.after(() => service.close());
  const a = caller(wsA, 'session-a');

  service.setWorkspace('session-a', wsB);
  const status = service.status(a);
  assert.equal(status.workspace.name, 'beta');
  assert.equal(status.projectId, 'beta');
  assert.equal(status.declaredWorkspace, wsB);
  assert.equal(status.sessionWorkspace, wsA);
});

test('a declared project still wins over the addressed workspace name', (t) => {
  const { dataRoot, wsA, wsB } = fixture(t);
  const service = new SharedStateService({ dataRoot, enabledByDefault: true });
  t.after(() => service.close());
  const a = caller(wsA, 'session-a');

  service.setProject('session-a', '第二条线');
  service.setWorkspace('session-a', wsB);
  assert.equal(service.status(a).projectId, '第二条线');
});

test('cross-workspace writes do not leak into either ledger', (t) => {
  const { dataRoot, wsA, wsB } = fixture(t);
  const service = new SharedStateService({ dataRoot, enabledByDefault: true });
  t.after(() => service.close());

  service.createTask(caller(wsA, 'session-a'), { taskId: 'only-alpha', goal: 'g' });
  assert.equal(service.surface(caller(wsB, 'session-b'), {}).surface.tasks.length, 0, 'beta is still empty');
  assert.equal(service.surface(caller(wsA, 'session-a'), {}).surface.tasks.length, 1);
});

test('the read-only mirror lands in the addressed workspace', (t) => {
  const { dataRoot, wsA, wsB } = fixture(t);
  const service = new SharedStateService({ dataRoot, enabledByDefault: true });
  t.after(() => service.close());

  service.setWorkspace('session-a', wsB);
  service.createTask(caller(wsA, 'session-a'), { taskId: 'task-beta', goal: 'beta work' });

  const mirror = join(wsB, '.dsh', 'shared-state', 'beta.md');
  assert.ok(existsSync(mirror), 'beta mirror written');
  assert.match(readFileSync(mirror, 'utf8'), /task-beta/);
  assert.equal(existsSync(join(wsA, '.dsh')), false, 'alpha untouched');
});

test('a bad workspace path is refused before any store opens', (t) => {
  const { dataRoot, wsA } = fixture(t);
  const service = new SharedStateService({ dataRoot, enabledByDefault: true });
  t.after(() => service.close());

  throwsCode(() => service.setWorkspace('session-a', 'relative/dir'), 'INVALID_INPUT');
  throwsCode(() => service.setWorkspace('session-a', join(wsA, 'missing')), 'WORKSPACE_NOT_FOUND');
  throwsCode(() => service.surface(caller(wsA), { workspaceRoot: 'relative/dir' }), 'INVALID_INPUT');
  assert.equal(service.workspaceOf(caller(wsA)), null, 'a rejected declaration changes nothing');
});

test('an off conversation says where it WOULD land, and creates nothing', (t) => {
  const { dataRoot, wsA } = fixture(t);
  const service = new SharedStateService({ dataRoot, enabledByDefault: false, projectId: 'review' });
  t.after(() => service.close());

  const status = service.status(caller(wsA, 'session-off'));
  assert.equal(status.enabled, false);
  assert.equal(status.enableWith, '/shared on');
  assert.equal(status.workspace, null, 'the store must not be opened while off');
  assert.equal(status.projectId, null);
  assert.equal(status.configuredProject, 'review');
  assert.equal(status.declaredProject, 'review', 'config counts as the effective default');
  assert.equal(status.target.projectId, 'review');
  assert.equal(status.target.workspace.name, 'alpha');
  assert.equal(existsSync(status.target.databasePath), false, 'a probe must not create the database');
});

test('the command and the tool schemas carry the workspace dimension', async (t) => {
  const { dataRoot, wsA, wsB } = fixture(t);
  const config = Config['~standard'].validate({ dataRoot, enabledByDefault: true }).value;
  const { ctx, tools, commands, dispose } = fakeCtx();
  t.after(() => dispose());
  apply(ctx, config);

  assert.equal(tools.size, 10, 'all ten tools registered');
  for (const tool of tools.values()) {
    assert.ok(tool.parameters.properties.workspaceRoot, `${tool.name} exposes workspaceRoot`);
  }
  const command = commands.find((entry) => entry.name === 'shared');
  assert.ok(command, '/shared registered');

  const agent = { session: { id: 'sess-1', header: { cwd: wsA, agentPreset: null } } };

  // session-wide declaration
  assert.equal(command.handler({ agent, rawInput: `workspace ${wsB}` }).kind, 'success');
  const created = await tools.get('shared_state_create_task').execute({ taskId: 't-1', goal: 'g' }, { agent });
  assert.equal(created.workspace.name, 'beta');

  // one-off override beats the declaration without replacing it
  const overridden = await tools.get('shared_state_surface').execute({ workspaceRoot: wsA }, { agent });
  assert.equal(overridden.workspace.name, 'alpha');
  assert.equal((await tools.get('shared_state_surface').execute({}, { agent })).workspace.name, 'beta');

  // `""` clears the declaration (and does not create a workspace named `""`)
  assert.equal(command.handler({ agent, rawInput: 'workspace ""' }).kind, 'success');
  assert.equal((await tools.get('shared_state_surface').execute({}, { agent })).workspace.name, 'alpha');

  // the same unquoting applies to `/shared project ""`
  command.handler({ agent, rawInput: 'project demo' });
  assert.equal((await tools.get('shared_state_status').execute({}, { agent })).declaredProject, 'demo');
  command.handler({ agent, rawInput: 'project ""' });
  assert.equal((await tools.get('shared_state_status').execute({}, { agent })).declaredProject, null);

  // a bad path is reported as a command error, not thrown into the UI
  const refused = command.handler({ agent, rawInput: 'workspace relative/dir' });
  assert.equal(refused.kind, 'error');
  assert.match(refused.text, /INVALID_INPUT/);
});
