// End-to-end check against chosen local adapters, with an isolated workspace.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

const [mcp,dsh,worker]=process.argv.slice(2);
assert.ok(mcp && dsh && worker,'Pass the MCP .js entry, DSH lib/index.js and wsl-worker.mjs');
const {SharedStateService}=await import(pathToFileURL(resolve(dsh)));
const root=mkdtempSync(join(tmpdir(),'verify-shared-state-'));
const workspaceRoot=join(root,'工作区'),dataRoot=join(root,'workspaces');
mkdirSync(workspaceRoot);
const client=new Client({name:'verify-local-runtime',version:'1.0.0'});
const env={...process.env,PROJECT_STATE_ROOT:dataRoot,PROJECT_STATE_STRUCTURED_CONTENT:'0'};
delete env.PROJECT_STATE_DB;
const transport=new StdioClientTransport({command:process.execPath,args:[resolve(mcp)],env});
const service=new SharedStateService({dataRoot,enabledByDefault:true,mirrorDir:'.dsh/shared-state'});
let child;
try {
  await client.connect(transport);
  assert.equal(client.getServerVersion().version,'0.6.0');
  const tools=(await client.listTools()).tools.map(t=>t.name);
  assert.equal(tools.length,18);
  const call=async (name,args)=>{
    const reply=await client.callTool({name:'project_'+name,arguments:args});
    if(reply.isError) throw new Error(JSON.parse(reply.content[0].text).code);
    return JSON.parse(reply.content[0].text);
  };
  const a=await call('open_session',{workspaceRoot,projectId:'菜单',conversationTitle:'试做'});
  const p={sessionToken:a.sessionToken,actorId:'test-mcp'};
  assert.equal(a.overview.revision,0);
  const first=await call('apply_batch',{...p,expectedRevision:0,compact:true,ops:[
    {op:'createTask',taskId:'T',goal:'试做',acceptanceCriteria:['实际试做']},
    {op:'recordContribution',category:'document',title:'试做过程',summary:'工序与用料',refs:['记录.md'],taskId:'T'}
  ]});
  assert.equal(first.revision,2);
  const caller={cwd:workspaceRoot,sessionId:'second'};
  const second=await service.applyBatch(caller,{expectedRevision:2,ops:[
    {op:'configureProject',actorId:'invalid',settings:{handoff:{next:'核对用料'}}},
    {op:'recordContribution',actorId:'invalid',conversationId:'invalid',category:'finding',title:'选材',summary:'食材应当季'},
    {op:'inspectProject',section:'conversations'},
    {op:'surface',view:'brief'}
  ]});
  assert.equal(second.projectId,'菜单');
  assert.equal(second.results[2].result.total,2);
  const brief=second.results[3].result.surface;
  assert.equal(brief.progress.count,1);
  assert.equal(brief.handoff.by,'dsh:second');
  assert.equal(brief.contributions[0].conversationId,'dsh:second');
  assert.match(readFileSync(second.results[3].result.mirror,'utf8'),/核对用料/);
  const options=Buffer.from(JSON.stringify({storageRoot:dataRoot,dataDirectory:join(root,'board')})).toString('base64');
  child=spawn(process.execPath,[resolve(worker),options],{stdio:['pipe','pipe','inherit'],windowsHide:true});
  const output=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  const read=async()=>{const {value}=await output.next();assert.ok(value,'worker closed');return JSON.parse(value);};
  assert.equal((await read()).ready,true);
  const rpc=async(method,args={})=>{
    child.stdin.write(JSON.stringify({id:1,method,args})+'\n');
    const reply=await read();
    assert.equal(reply.ok,true,reply.error?.message);
    return reply.result;
  };
  const {projects}=await rpc('catalog');
  assert.equal(projects.length,1);
  const key=projects[0].key;
  const state=await rpc('state',{key});
  assert.equal(state.revision,4);
  assert.equal(state.tasks[0].taskId,'T');
  assert.equal(state.conversations.length,2);
  const detail=await rpc('details',{key,options:{section:'library',revision:4}});
  assert.equal(detail.contributions[0].actorId,'dsh:second');
  assert.equal(detail.contributions[1].conversationId,a.conversationId);
  const reply=await rpc('change',{projectKey:key,action:'save-handoff',expectedRevision:4,handoff:{next:'按清单采购'}});
  assert.equal(reply.state.revision,5);
  assert.equal((await call('get_surface',{...p,view:'brief'})).handoff.next,'按清单采购');
  assert.equal(service.surface(caller,{}).surface.revision,5);
  service.createTask({...caller,projectId:'另一个'},{taskId:'S',goal:'另一个方向'});
  assert.throws(()=>service.surface(caller,{}),{code:'PROJECT_CHOICE_REQUIRED'});
  await call('close_session',{sessionToken:a.sessionToken});
  console.log('PASS MCP 0.6.0, 18 tools, DSH attribution, independent conversations, workspace routing, board/bridge read-write, revision and scope');
} finally {
  if(child && child.exitCode===null){
    const exited=once(child,'exit');
    child.stdin.end();
    await exited;
  }
  service.close();
  await client.close();
  if(dirname(root)===resolve(tmpdir()) && basename(root).startsWith('verify-shared-state-')) rmSync(root,{recursive:true,force:true});
}
