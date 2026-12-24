import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdirSync, mkdtempSync, existsSync, writeFileSync, readFileSync, renameSync, rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {WorkspaceStoreRouter,assertBinding} from '../src/workspace-store.js';
const appDir=resolve(process.env.WORKBENCH_APP||'workbench/app');
const {ProjectManager}=await import(pathToFileURL(join(appDir,'manager.mjs')));
const {createWorkbench}=await import(pathToFileURL(join(appDir,'server.mjs')));
const {createReadOnlyViewer}=await import(pathToFileURL(join(appDir,'viewer.mjs')));
const setup=t=>{
  const root=mkdtempSync(join(tmpdir(),'shared-board-'));
  const workspaceRoot=join(root,'美食'), storageRoot=join(root,'store'),dataDirectory=join(root,'desk');
  mkdirSync(workspaceRoot);
  const options={storageRoot,dataDirectory,publishRunning:false,skipNativeOpen:true};
  const router=new WorkspaceStoreRouter({dataRoot:storageRoot});
  const {store,workspace}=router.open(workspaceRoot);
  const p={projectId:'menu',actorId:'ai'};
  const managers=[];
  const manager=()=>{const m=new ProjectManager(options);managers.push(m);return m;};
  t.after(()=>{for(const m of managers)m.close();router.close();rmSync(root,{recursive:true,force:true});});
  return {root,storageRoot,workspaceRoot,dataDirectory,options,router,store,workspace,p,manager};
};
test('moved workspace is manageable without recreating its directory and rebind survives restart',t=>{
  const {root,workspaceRoot,storageRoot,router,store,workspace,p,manager}=setup(t);
  store.createTask({...p,taskId:'T1',goal:'食谱'});
  store.configureProject({...p,projectId:'spare',expectedRevision:0,settings:{name:'备选'}});
  const moved=join(root,'moved');
  writeFileSync(join(workspaceRoot,'source.md'),'untouched','utf8');
  renameSync(workspaceRoot,moved);
  const m=manager(),item=m.catalog().projects.find(i=>i.projectId===p.projectId);
  assert.ok(item.missing&&item.hasDatabase&&item.canRebind);
  assert.equal(m.state(item.key).canEdit,false);
  m.manage({action:'manage-project',projectKey:item.key,operation:'archive',expectedRevision:1});
  m.manage({action:'manage-project',projectKey:item.key,operation:'restore',expectedRevision:2});
  assert.equal(existsSync(workspaceRoot),false);
  const body={action:'rebind-preview',workspaceRoot:moved,projectKey:item.key};
  const {projects,previousRoot}=m.manage(body).result;
  assert.equal(projects.length,2);
  assert.equal(previousRoot,workspace.rootPath);
  const commit={...body,action:'rebind',projects,previousRoot,confirmation:p.projectId};
  assert.throws(()=>m.manage({...commit,confirmation:'wrong'}),{code:'CONFIRMATION_REQUIRED'});
  store.createTask({...p,taskId:'T2',goal:'入口'});
  assert.throws(()=>m.manage(commit),{code:'REVISION_CONFLICT'});
  commit.projects=m.manage(body).result.projects;
  m.manage(commit);
  assert.throws(()=>assertBinding(workspace),{code:'WORKSPACE_MOVED'});
  assert.equal(existsSync(workspaceRoot),false);
  assert.equal(m.catalog().projects.length,2);
  const next=manager().catalog().projects;
  assert.equal(next.length,2);
  assert.ok(next.every(i=>i.workspaceRoot===moved&&!i.missing));
  assert.equal(readFileSync(join(moved,'source.md'),'utf8'),'untouched');
  const fresh=new WorkspaceStoreRouter({dataRoot:storageRoot});
  try {
    const {store:newStore,workspace:newRoot}=fresh.open(moved);
    assert.equal(newRoot.workspaceId,workspace.workspaceId);
    assert.equal(newStore.getSurface(p).tasks.length,2);
    mkdirSync(workspaceRoot);
    assert.throws(()=>router.open(workspaceRoot),{code:'WORKSPACE_MOVED'});
    const again={action:'rebind-preview',workspaceRoot,projectKey:next.find(e=>e.projectId===p.projectId).key};
    const back=m.manage(again).result;
    m.manage({...again,action:'rebind',confirmation:p.projectId,projects:back.projects,previousRoot:back.previousRoot});
    assert.equal(fresh.open(workspaceRoot).workspace.databasePath,workspace.databasePath);
  } finally {fresh.close();}
});

test('rebind refuses a folder with its own state and classification preserves legacy defaults',t=>{
  const {root,workspaceRoot,dataDirectory,workspace,router,store,p,manager}=setup(t);
  const other=join(root,'more');mkdirSync(other);router.open(other);
  store.createTask({...p,taskId:'T1',goal:'采购',acceptanceCriteria:['清单']});
  mkdirSync(dataDirectory);
  writeFileSync(join(dataDirectory,'bootstrap.json'),JSON.stringify({entries:[{workspaceRoot,databasePath:workspace.databasePath,
    projectId:p.projectId,initialSettings:{name:'厨房',goal:'准备菜单',phases:[{id:'a',name:'初期',tasks:[]}]}}]}),'utf8');
  const m=manager(),projectKey=m.catalog().projects[0].key;
  assert.throws(()=>m.manage({action:'rebind-preview',projectKey,workspaceRoot:other}),{code:'WORKSPACE_CONFLICT'});
  const {state}=m.change({action:'update-task',taskId:'T1',projectKey,goal:'采购',acceptanceCriteria:['清单'],
    options:{phaseId:'a'},expectedRevision:1,expectedTaskVersion:1});
  assert.equal(state.settings.name,'厨房');
  assert.equal(state.settings.goal,'准备菜单');
  assert.equal(state.tasks[0].phaseId,'a');
  assert.equal(store.inspectProject(p).goal,'准备菜单');
});
test('browser and plugin agree on exploration, brief, revision polling, read-only endpoints and file safety',async t=>{
  const {workspaceRoot,options,store,p}=setup(t);
  const file=join(workspaceRoot,'资料.md');
  writeFileSync(file,'keep','utf8');
  store.withConversation({conversationId:'a'},()=>store.recordContribution({...p,category:'document',refs:['资料.md'],title:'目录',summary:'牛肉做法'}));
  const app=await createWorkbench(options);
  let viewer;
  try {
    const json=async url=>{const res=await fetch(url);assert.equal(res.status,200);return res.json();};
    const row=(await json(app.baseUrl+'/api/projects')).projects[0];
    const endpoint='/api/state?project='+row.key;
    const before=await json(app.baseUrl+endpoint);
    assert.equal(before.project.goal,'');
    assert.equal(before.overview.recentWork,'目录');
    assert.equal(before.conversations[0].conversationId,'a');
    assert.deepEqual(before.issues,[]);
    const refresh=await json(app.baseUrl+endpoint+'&revision='+before.revision);
    assert.equal(refresh.unchanged,true);
    assert.ok(JSON.stringify(refresh).length<JSON.stringify(before).length/3);
    store.createTask({...p,taskId:'T',goal:'新任务',acceptanceCriteria:['验收']});
    const after=await json(app.baseUrl+endpoint+'&revision='+before.revision);
    assert.equal(after.tasks.length,1);
    assert.equal(after.overview.progress.nextTaskId,'T');
    viewer=await createReadOnlyViewer({upstream:app.baseUrl});
    const snapshot=await json(viewer.baseUrl+endpoint);
    assert.equal(snapshot.readOnly,true);
    assert.equal(snapshot.canEdit,false);
    assert.equal(snapshot.contributions[0].refs[0],'资料.md');
    assert.equal((await fetch(viewer.baseUrl+'/api/change',{method:'POST'})).status,405);
    assert.equal((await fetch(app.baseUrl+'/api/change',{method:'POST'})).status,403);
    const manage=(operation,revision)=>app.manager.manage({action:'manage-project',operation,projectKey:row.key,expectedRevision:revision,confirmation:p.projectId});
    manage('trash',2);manage('purge',3);
    assert.equal((await json(app.baseUrl+'/api/projects')).projects.length,0);
    assert.equal(readFileSync(file,'utf8'),'keep');
    assert.equal(existsSync(join(workspaceRoot,'项目状态','menu','当前状态.md')),true);
  } finally {await viewer?.close();await app.close();}
});

test('lazy history pages, read-only large library, original evidence and revision guards',async t=>{
  const {store,p,options}=setup(t);
  for(let i=0;i<112;i++)store.observeArtifact({...p,path:'档案/'+i,contentHash:'v1'});
  const decision='重复内容'.repeat(70)+'全文尾部';
  store.recordDecision({...p,subject:'菜单',decisionId:'D',decision,evidence:['完整依据']});
  store.recordOperation({...p,target:'档案/1',tool:'read',args:{},status:'succeeded',result:'x'.repeat(1000000)});
  const app=await createWorkbench(options);
  let view;
  try {
    const key=app.manager.catalog().projects[0].key;
    const state=app.manager.state(key);
    assert.equal(state.events.length,4);
    assert.equal(state.artifactCount,112);
    assert.ok(state.deferred.history&&state.deferred.library);
    assert.ok(JSON.stringify(state).length<20000);
    view=await createReadOnlyViewer({upstream:app.baseUrl});
    const url=view.baseUrl+'/api/details?project='+key+'&revision='+state.revision+'&section=';
    const details=async section=>{
      const response=await fetch(url+section); assert.equal(response.status,200);return response.json();
    };
    assert.deepEqual((await details('decision&id=D')).item.evidence,['完整依据']);
    assert.equal((await details('decision&id=D')).item.decision,decision);
    const lib=await details('library');assert.equal(lib.artifacts.length,112);
    assert.equal(lib.operations[0].result,undefined);
    const history=await details('history');
    assert.equal(history.nextOffset,80);
    const second=await details('history&offset='+history.nextOffset);
    assert.equal(second.nextOffset,null);
    assert.equal(second.events.at(-1).revision,1);
    assert.equal(new Set([...history.events,...second.events].map(e=>e.eventId)).size,state.revision);
    assert.equal((await details('history&at=3')).events.length,3);
    store.createTask({...p,taskId:'new',goal:'t'});
    assert.equal((await fetch(url+'library')).status,409);
  } finally {await view?.close();await app.close();}
});

test('larger conversation collections load on demand and cached snapshots remain isolated',t=>{
  const {store,p,manager}=setup(t);
  const m=manager();
  const add=i=>store.withConversation({conversationId:'one'},()=>store.recordContribution({...p,title:'食谱 '+i,category:'document',summary:'摘要'.repeat(1000)}));
  for(let n=0;n<36;n++)add(n);
  const key=m.catalog().projects[0].key;
  const state=m.state(key);
  assert.equal(state.deferred.library,true);
  assert.equal(state.contributionCount,36);
  assert.equal(state.contributions.length,3);
  assert.equal(state.conversations[0].count,36);
  state.contributions[0].title='client-side change';
  assert.equal(m.state(key).contributions[0].title,'食谱 35');
  assert.equal(m.state(key,36).unchanged,true);
  const detail=m.details(key,{section:'library',revision:36});
  assert.equal(detail.contributions.length,36);
  assert.equal(detail.conversations[0].items.length,36);
  add(36);
  assert.equal(m.state(key,36).contributionCount,37);
});
