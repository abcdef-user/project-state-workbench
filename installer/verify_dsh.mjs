import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import CommandRuntime from '@deepseek-ai/dsh-commands';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import ToolRuntime from '@deepseek-ai/dsh-tools';
import { createWorkbench } from '../workbench/app/server.mjs';

const [entry, root] = process.argv.slice(2);
const plugin = await import(pathToFileURL(entry));
const workspace = join(root, '验证 工作区');
await mkdir(workspace);
const ctx = new Context();
await ctx.plugin(SystemPrompt);
await ctx.plugin(ToolRuntime, { mode: 'native' });
await ctx.plugin(CommandRuntime);
let command;
const register = ctx.commands.register.bind(ctx.commands);
ctx.commands.register = definition => {
  if (definition.name === 'shared') command = definition;
  return register(definition);
};
const fiber = await ctx.plugin(plugin);
try {
  const agent = { session: { id: 'installer', header: { cwd: workspace } } };
  const signal = new AbortController().signal;
  const execute = (name, args) => ctx.tools.execute({ name, arguments: args, callId: name, agent, signal });
  const denied = await execute('shared_state_surface', {});
  assert.match(JSON.stringify(denied.content), /SHARED_STATE_DISABLED/);
  assert.equal((await command.handler({
    commandId: 'installer', rawInput: 'on', agent, signal, attachments: [],
  })).kind, 'success');
  const goal = '从安装后的 DSH 共享到工作台';
  const created = await execute('shared_state_create_task', { projectId: 'installer', taskId: 'dsh', goal });
  assert.equal(created.isError, false, JSON.stringify(created));
  const workbenchData = join(process.env.LOCALAPPDATA, 'ProjectStateWorkbench', 'data');
  const app = await createWorkbench({ dataDirectory: workbenchData, storageRoot: join(workbenchData, 'workspaces') });
  try {
    const catalog = await fetch(app.baseUrl + '/api/projects').then(response => response.json());
    const project = catalog.projects.find(item => item.projectId === 'installer');
    assert.equal(project?.taskCount, 1, JSON.stringify(catalog));
    const state = await fetch(app.baseUrl + '/api/state?' + new URLSearchParams({ project: project.key }))
      .then(response => response.text());
    assert.ok(state.includes(goal));
  } finally {
    await app.close();
  }
} finally {
  await fiber.dispose();
}
console.log('PASS: /shared on enabled the installed adapter and the workbench read the DSH task');
