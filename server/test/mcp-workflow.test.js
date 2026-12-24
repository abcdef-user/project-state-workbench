import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {WorkspaceStoreRouter} from '../src/workspace-store.js';

async function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'mcp-board-'));
  const root=join(dir,'state'),workspaceRoot=join(dir,'美食');
  mkdirSync(workspaceRoot);
  const client=new Client({name:'board-tests',version:'1.0.0'});
  const env={...process.env,PROJECT_STATE_ROOT:root,PROJECT_STATE_STRUCTURED_CONTENT:'0'};
  delete env.PROJECT_STATE_DB;
  const server=process.env.STATE_TEST_SERVER||resolve('server/src/mcp-server.js');
  const transport=new StdioClientTransport({command:process.execPath,args:[server],env});
  const router=new WorkspaceStoreRouter({dataRoot:root});
  t.after(async()=>{await client.close();router.close();rmSync(dir,{recursive:true,force:true});});
  await client.connect(transport);
  const call=async(name,args,expected)=>{
    const out=await client.callTool({name:'project_'+name,arguments:args});
    assert.equal(out.structuredContent,undefined);
    const result=JSON.parse(out.content[0].text);
    if(expected) {assert.ok(out.isError);assert.equal(result.code,expected);}
    else assert.ok(!out.isError,result.message);
    return result;
  };
  const open=(projectId,extra={},error)=>call('open_session',{workspaceRoot,projectId,brief:true,...extra},error);
  return {call,open,client,router,workspaceRoot};
}
test('MCP two conversations, scoped access, non-duplicated payload, readback, archive, undo and conflicts',async t=>{
  const {call,open,client,workspaceRoot,router}=await setup(t);
  const names=(await client.listTools()).tools.map(t=>t.name);
  for(const n of ['inspect','configure','contribute','edit_task','manage','merge','apply_batch'])assert.ok(names.includes('project_'+n));
  const a=await open('美食',{conversationTitle:'探店'});
  assert.equal(a.overview.revision,0);
  assert.notEqual(a.conversationId,a.sessionToken);
  const p={sessionToken:a.sessionToken,actorId:'ai'};
  const note={category:'finding',title:'菌类',summary:'记录口味',refs:['notes/原始记录.md']};
  const first=await call('contribute',{...p,...note});
  const b=await open();
  assert.equal(b.overview.contributions[0].contributionId,first.contributionId);
  assert.equal(b.overview.contributions[0].conversationId,a.conversationId);
  assert.notEqual(a.conversationId,b.conversationId);
  assert.equal(b.overview.progress.percent,null);
  const pb={sessionToken:b.sessionToken,actorId:'ai'};
  const ack=await call('apply_batch',{...pb,expectedRevision:1,compact:true,ops:[
    {op:'configureProject',settings:{name:'餐桌',aliases:['美食计划'],phases:[{id:'phase-a',name:'菜单'}],handoff:{next:'落实预算'}}},
    {op:'createTask',taskId:'A',goal:'确定菜单',options:{phaseId:'phase-a',milestone:true},acceptanceCriteria:['有结果']},
    {op:'createTask',taskId:'B',goal:'其他任务',acceptanceCriteria:['核对']},
    {op:'recordDecision',taskId:'B',decisionId:'D',subject:'关联',decision:'其他任务的决定'},
    {op:'observeArtifact',taskId:'B',path:'other.txt',contentHash:'v1'},
    {op:'recordOperation',taskId:'B',tool:'read',target:'other.txt',args:{},result:'结果仅属于B',status:'succeeded'},
    {op:'recordContribution',...note,title:'补充',taskId:'B'},
    {op:'surface',view:'brief'}
  ]});
  assert.equal(ack.failed,0);
  assert.equal(ack.revision,8);
  assert.ok(ack.results[6].result.contributionId);
  assert.equal(ack.results[7].result.next.taskId,'A');
  assert.equal((await open('美食计划')).scope.projectId,'美食');
  const library=await call('inspect',{...p,section:'library',conversationId:a.conversationId,query:'原始记录'});
  assert.equal(library.total,1);
  const threads=await call('inspect',{...p,section:'conversations'});
  assert.equal(threads.total,2);
  assert.ok(!JSON.stringify(threads).includes(a.sessionToken));
  const taskSession=await open('美食',{taskId:'A'});
  const task={sessionToken:taskSession.sessionToken,actorId:'ai'};
  assert.equal(taskSession.overview.task.taskId,'A');
  await call('inspect',{...task,section:'library'},'SESSION_SCOPE_VIOLATION');
  await call('apply_batch',{...task,ops:[{op:'inspectProject',section:'settings'}]},'SESSION_SCOPE_VIOLATION');
  await call('apply_batch',{...task,ops:[{op:'surface',taskId:null}]},'SESSION_SCOPE_VIOLATION');
  await call('apply_batch',{...task,ops:[{op:'updateTask',projectId:'bad',taskId:'A'}]},'SESSION_SCOPE_VIOLATION');
  await call('record_decision',{...task,decisionId:'D',subject:'test',decision:'test'},'SESSION_SCOPE_VIOLATION');
  await call('observe_artifact',{...task,path:'other.txt',contentHash:'v2'},'SESSION_SCOPE_VIOLATION');
  const restricted=await call('get_surface',task);
  assert.equal(restricted.tasks.length,1);
  assert.equal(restricted.overview,undefined);
  assert.ok(!JSON.stringify(restricted).includes('其他任务'));
  const local=await call('record_operation',{...task,tool:'read',target:'other.txt',args:{},result:'A',status:'succeeded'});
  assert.equal(local.operation.result,'A');
  await call('configure',{...p,settings:{name:'no'},expectedRevision:8},'REVISION_CONFLICT');
  const edited=await call('edit_task',{...task,taskId:'A',options:{priority:5},expectedTaskVersion:1,expectedRevision:9});
  assert.equal(edited.task.version,2);
  const item={kind:'contribution',id:first.contributionId};
  const archived=await call('manage',{...p,items:[item],action:'archive',expectedRevision:10});
  const list=await call('inspect',{...pb,section:'items',kind:'contribution',visibility:'archived'});
  assert.equal(list.items[0].id,item.id);
  await call('manage',{...p,items:archived.undo,action:'undo',expectedRevision:archived.revision});
  const {store}=router.open(workspaceRoot);
  assert.equal(store.inspectProject({projectId:'美食'}).handoff.next,'落实预算');
  const serialized=JSON.stringify(store.getSurface({projectId:'美食'}));
  for(const session of [a,b,taskSession])assert.ok(!serialized.includes(session.sessionToken));
  await call('close_session',p);
  await call('get_surface',p,'SHARED_STATE_DISABLED');
});
test('MCP merge uses two opened scopes and an explicit preview, no accidental default project',async t=>{
  const {call,open}=await setup(t);
  const a=await open('美食'),b=await open('spare');
  for(const session of [a,b])await call('create_task',{sessionToken:session.sessionToken,taskId:'T1',goal:'test'});
  await open(undefined,{},'PROJECT_CHOICE_REQUIRED');
  const opts={sessionToken:a.sessionToken,sourceSessionToken:b.sessionToken,actorId:'ai'};
  const preview=await call('merge',opts);
  assert.equal(preview.renamed.length,1);
  const commit={...opts,preview:false,expectedRevision:1,sourceRevision:1};
  await call('merge',commit,'CONFIRMATION_REQUIRED');
  await call('merge',{...commit,confirmation:'spare'});
  assert.equal((await call('get_surface',opts)).tasks.length,2);
  assert.equal((await call('get_surface',{sessionToken:b.sessionToken})).visibility,'archived');
});
test('measure verbose vs brief reads and compact batch on identical 12-deliverable fixtures',async t=>{
  const {call,open}=await setup(t);
  const bytes=x=>Buffer.byteLength(JSON.stringify(x));
  const ops=Array.from({length:12},(_,i)=>[
    {op:'createTask',taskId:'T'+i,goal:'研究与归纳 '+i,acceptanceCriteria:['核对原文','撰写摘要']},
    {op:'recordContribution',category:'document',taskId:'T'+i,title:'资料 '+i,summary:'保留研究依据和候选方案。'.repeat(12),refs:['资料/'+i+'.md']},
    {op:'recordDecision',subject:'议题 '+i,decision:'需确认的可行性与材料。'.repeat(16),taskId:'T'+i}
  ]).flat();
  const run=async(id,compact)=>{
    const {sessionToken}=await open(id);
    const reply=await call('apply_batch',{sessionToken,ops,compact,actorId:'ai',expectedRevision:0});
    assert.equal(reply.applied,36);
    return {sessionToken,size:bytes(reply)};
  };
  const full=await run('full',false),compact=await run('lean',true);
  const standardBytes=bytes(await call('get_surface',{sessionToken:full.sessionToken}));
  const briefBytes=bytes(await call('get_surface',{sessionToken:full.sessionToken,view:'brief'}));
  t.diagnostic(JSON.stringify({standardBytes,briefBytes,batchBytes:full.size,compactBytes:compact.size}));
  assert.ok(briefBytes<standardBytes/2);
  assert.ok(compact.size<full.size*0.7);
});
