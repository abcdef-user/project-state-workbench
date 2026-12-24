import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProjectStateStore } from '../src/store.js';
import { readBoard } from '../../core/board.js';

function fixture(t) {
  const store = new ProjectStateStore();
  t.after(()=>store.close());
  const p={projectId:'P',actorId:'author'};
  const add=(taskId,options={},args={})=>store.createTask({...p,taskId,goal:'结果 '+taskId,options,...args});
  const rev=()=>store.getSurface({...p,view:'brief'}).revision;
  const manage=(action,id,kind='task',args={})=>store.manageItems({...p,action,items:[{kind,id}],expectedRevision:rev(),...args});
  const inspect=()=>store.inspectProject(p);
  return {s:store,p,add,rev,manage,inspect};
}

test('brief, configuration, phase and handoff share a snapshot, no empty project on read',t=>{
  const {s,p,add,rev,inspect}=fixture(t);
  s.applyBatch({...p,ops:[{op:'surface',view:'brief'},{op:'inspectProject'}]});
  assert.equal(s.db.prepare('SELECT count(*) n FROM projects').get().n,0);
  add('T1');
  assert.equal(inspect().goal,'');
  assert.equal(inspect().recentWork,'结果 T1');
  assert.equal(rev(),1);
  s.configureProject({...p,expectedRevision:1,settings:{goal:'交付菜单',aliases:['菜单'],phases:[{id:'a',name:'采购',tasks:['T1']}]}});
  s.configureProject({...p,expectedRevision:2,settings:{handoff:{current:'正在采购',next:'验收'}}});
  assert.equal(s.resolveProject('菜单','app'),'P');
  assert.equal(s.resolveProject(undefined,'app'),'P');
  assert.equal(inspect().goal,'交付菜单');
  assert.equal(inspect().next.phaseId,'a');
  assert.equal(inspect().handoff.next,'验收');
  assert.equal(s.getSurface(p).overview.goal,'交付菜单');
  assert.throws(()=>s.configureProject({...p,settings:{},expectedRevision:1}),{code:'REVISION_CONFLICT'});
  s.createTask({...p,projectId:'P2',taskId:'b',goal:'fine'});
  assert.throws(()=>s.resolveProject(undefined,'app'),{code:'PROJECT_CHOICE_REQUIRED'});
});

test('failed partial writes roll back using savepoints, bulk reads reflect earlier writes',t=>{
  const {s,p}=fixture(t);
  const v=s.applyBatch({...p,expectedRevision:0,continueOnError:true,ops:[
    {op:'configureProject',actorId:'me',settings:{phases:[{id:'a',name:'试做'}]}},
    {op:'createTask',taskId:'bad',goal:'x',options:{phaseId:'none'}},
    {op:'createTask',taskId:'ok',goal:'x',options:{phaseId:'a'}},
    {op:'surface',view:'brief'}]});
  assert.equal(v.failed,1);assert.equal(v.revision,2);
  assert.equal(v.results[3].result.next.taskId,'ok');
  assert.equal(s.getSurface(p).tasks.length,1);
  assert.equal(s.getSurface(p).recentEvents.length,2);
  assert.throws(()=>s.applyBatch({...p,ops:[{op:'createTask',taskId:'tx',goal:'tx'},{op:'createTask',taskId:'ok',goal:'dup'}]}));
  assert.equal(s.getSurface(p).tasks.length,1);
});

test('weights, priority, cycle prevention, block, review and evidence',t=>{
  const {s,p,add,rev,inspect}=fixture(t);
  s.configureProject({...p,expectedRevision:0,settings:{progressMode:'weighted',phases:[
    {id:'a',name:'样品',weight:1},{id:'b',name:'生产',weight:3}]}});
  add('a',{phaseId:'a',weight:4,priority:1});
  add('b',{phaseId:'b',dependsOn:['a'],priority:5,milestone:true},{acceptanceCriteria:['proof']});
  add('c',{phaseId:'a',weight:1,priority:4});
  add('admin',{administrative:true,priority:5});
  assert.equal(inspect().progress.count,3);
  assert.equal(inspect().next.taskId,'c');
  assert.throws(()=>s.claimTask({...p,taskId:'b',agentId:'me'}),{code:'DEPENDENCY_PENDING'});
  assert.throws(()=>s.completeTask({...p,taskId:'b',evidence:['proof']}),{code:'DEPENDENCY_PENDING'});
  const edit=(taskId,expectedTaskVersion,options)=>s.updateTask({...p,taskId,options,expectedTaskVersion,expectedRevision:rev()});
  assert.throws(()=>edit('a',1,{dependsOn:['b']}),{code:'DEPENDENCY_CYCLE'});
  s.completeTask({...p,taskId:'a',evidence:['验收']});
  assert.equal(inspect().progress.percent,20);
  assert.equal(inspect().next.taskId,'b');
  edit('b',1,{blockReason:'等待设备'});
  assert.equal(inspect().progress.blocked,1);
  assert.throws(()=>s.claimTask({...p,agentId:'me',taskId:'b'}),{code:'TASK_BLOCKED'});
  edit('b',2,{blockReason:'',review:true});
  assert.equal(inspect().progress.review,1);
  assert.throws(()=>s.completeTask({...p,taskId:'b',evidence:['no']}),{code:'ACCEPTANCE_CRITERIA_UNMET'});
  s.completeTask({...p,taskId:'b',evidence:['proof']});
  assert.equal(inspect().progress.percent,95);
  s.reopenTask({...p,reason:'new proof',taskId:'b',expectedRevision:rev(),expectedTaskVersion:4});
  assert.equal(inspect().progress.percent,20);
  s.configureProject({...p,expectedRevision:rev(),settings:{progressMode:'hidden'}});
  assert.equal(inspect().progress.percent,null);
});

test('cleanup hides children, checks revision, undo restores previous state, purge preserves unrelated tasks',t=>{
  const {s,p,add,rev,manage}=fixture(t);
  add('A',{administrative:false});add('B');
  const task={...p,taskId:'A'};
  s.observeArtifact({...task,path:'menu',contentHash:'v1'});
  s.recordOperation({...task,tool:'parse',target:'menu',args:{},status:'succeeded',operationId:'op'});
  s.recordDecision({...task,decision:'T',subject:'choice',decisionId:'d'});
  const archived=manage('archive','A');
  assert.equal(s.getSurface(p).tasks.length,1);
  assert.equal(s.getSurface(p).decisions.length,0);
  assert.equal(s.getSurface(p).artifacts.length,0);
  assert.equal(s.getSurface(p).operations.length,0);
  assert.throws(()=>s.getOperation({...p,operationId:'op'}),{code:'ITEM_INACTIVE'});
  assert.throws(()=>s.manageItems({...p,items:archived.undo,action:'undo',expectedRevision:2}),{code:'REVISION_CONFLICT'});
  const trash=manage('trash','A');
  assert.equal(s.inspectProject({...p,section:'items'}).items[0].id,'A');
  s.manageItems({...p,items:trash.undo,action:'undo',expectedRevision:rev()});
  assert.equal(s.inspectProject({...p,section:'items',visibility:'archived'}).items.length,1);
  manage('restore','A');
  assert.equal(s.getSurface(p).decisions[0].decisionId,'d');
  assert.throws(()=>manage('purge','A','task',{confirmation:'P'}),{code:'INVALID_STATE'});
  manage('trash','A');
  assert.throws(()=>manage('purge','A'),{code:'CONFIRMATION_REQUIRED'});
  manage('purge','A','task',{confirmation:'P'});
  assert.equal(s.getSurface(p).tasks[0].taskId,'B');
  assert.equal(s.db.prepare('SELECT count(*) n FROM operations').get().n,0);
  assert.deepEqual(s.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('bulk safeguards, dependency protection and project tombstone',t=>{
  const {s,p,add,rev,manage}=fixture(t);
  add('a');add('b',{dependsOn:['a']});
  s.claimTask({...p,agentId:'author',taskId:'a'});
  assert.throws(()=>manage('trash','P','project'),{code:'TASK_CLAIMED'});
  s.releaseTask({...p,taskId:'a',reason:'stop'});
  manage('trash','a');
  assert.throws(()=>manage('purge','a','task',{confirmation:'P'}),{code:'DEPENDENCY_EXISTS'});
  manage('restore','a');
  assert.throws(()=>s.manageItems({...p,action:'archive',expectedRevision:rev(),items:[{kind:'task',id:'a'},{kind:'task',id:'x'}]}));
  assert.equal(s.getSurface(p).tasks.length,2);
  manage('hide','P','project');
  assert.throws(()=>add('c'),{code:'ITEM_INACTIVE'});
  manage('restore','P','project');
  manage('trash','P','project');
  manage('purge','P','project',{confirmation:'P'});
  assert.throws(()=>add('z'),{code:'PROJECT_REMOVED'});
  assert.deepEqual(s.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('merge preview, rename, dependencies, duplicate guard and file conflicts',t=>{
  const {s,p,add}=fixture(t);
  add('t');
  const other={...p,projectId:'source'};
  s.createTask({...other,taskId:'t',goal:'old'});
  s.createTask({...other,taskId:'z',goal:'old2',options:{dependsOn:['t']}});
  const args={...p,sourceId:'source'};
  const before=s.mergeProject(args);
  assert.equal(before.renamed.length,1);
  const art={...other,path:'f',contentHash:'old',taskId:'t'};
  s.observeArtifact(art);
  assert.throws(()=>s.mergeProject({...p,...before,confirmation:'source',preview:false}),{code:'REVISION_CONFLICT'});
  s.observeArtifact({...art,projectId:'P',contentHash:'different'});
  const commit=()=>s.mergeProject({...p,...s.mergeProject(args),confirmation:'source',preview:false});
  assert.throws(commit,{code:'ARTIFACT_CONFLICT'});
  s.observeArtifact({...art,projectId:'P'});
  s.recordOperation({...other,taskId:'t',tool:'t',target:'file',args:{},status:'succeeded'});
  s.recordDecision({...other,taskId:'t',decision:'d',subject:'test'});
  const merged=commit();
  assert.equal(merged.archived,'source');
  const state=s.getSurface(p);
  assert.equal(state.tasks.length,3);
  assert.equal(state.tasks.find(t=>t.taskId==='z').dependsOn[0],before.renamed[0].to);
  assert.equal(state.operations[0].taskId,before.renamed[0].to);
  assert.equal(s.inspectProject(other).visibility,'archived');
  assert.deepEqual(s.db.prepare('PRAGMA foreign_key_check').all(),[]);
  s.manageItems({...other,action:'restore',expectedRevision:s.inspectProject(other).revision,items:[{kind:'project',id:'source'}]});
  assert.throws(commit,{code:'ALREADY_MERGED'});
});

test('quality checks for idle work, unassigned tasks, duplicates and altered output',t=>{
  const {s,p,add}=fixture(t);
  s.configureProject({...p,settings:{phases:[{id:'first',name:'start'}]},expectedRevision:0});
  add('A');add('B',{}, {goal:'结果 A'});
  s.db.prepare("UPDATE tasks SET updated_at='2001-01-01' WHERE task_id='B'").run();
  s.observeArtifact({...p,path:'result',taskId:'A',contentHash:'v1'});
  s.completeTask({...p,taskId:'A',evidence:['file']});
  s.observeArtifact({...p,path:'result',contentHash:'v2'});
  const issues=readBoard(s.db,'P').issues;
  for (const code of ['changed','idle','unassigned','duplicate','criteria'])
    assert.ok(issues.some(i=>i.code===code),code);
});

test('bulk purge allows selected dependency chains only, independent of selection order',t=>{
  const {s,p,add,rev}=fixture(t);
  add('a');add('b',{dependsOn:['a']});add('c',{dependsOn:['b']});
  const apply=(action,ids)=>s.manageItems({...p,items:ids.map(id=>({kind:'task',id})),expectedRevision:rev(),action,confirmation:'P'});
  apply('trash',['a','b','c']);
  assert.throws(()=>apply('purge',['a','b']),{code:'DEPENDENCY_EXISTS'});
  assert.equal(s.inspectProject({...p,section:'items'}).items.length,3);
  apply('purge',['a','b','c']);
  assert.equal(s.inspectProject({...p,section:'items'}).items.length,0);
  assert.deepEqual(s.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('clearing an abandoned start needs an explicit reason, operation id, revision and separate call',t=>{
  const {s,p,add,rev,manage}=fixture(t);
  add('a');
  const op={...p,taskId:'a',tool:'compile',operationId:'abc',target:'files',actorId:'previous',args:{},status:'started',result:'partial'};
  s.recordOperation(op);
  s.db.prepare("UPDATE operations SET created_at='2001-01-01'").run();
  assert.ok(s.inspectProject({...p,section:'checks'}).items.some(i=>i.code==='operation'));
  assert.throws(()=>manage('trash','a'),{code:'OPERATION_IN_PROGRESS'});
  const end={...p,action:'abandon',expectedRevision:rev(),items:[{kind:'operation',id:'abc'}],reason:'已向执行人确认停止',confirmation:'abc'};
  assert.throws(()=>s.manageItems({...end,confirmation:'other'}),{code:'CONFIRMATION_REQUIRED'});
  assert.throws(()=>s.manageItems({...end,reason:''}),{code:'INVALID_INPUT'});
  assert.throws(()=>s.manageItems({...end,expectedRevision:0}),{code:'REVISION_CONFLICT'});
  assert.throws(()=>s.applyBatch({...p,expectedRevision:rev(),ops:[{...end,op:'manageItems'}]}),{code:'INVALID_INPUT'});
  const closed=s.manageItems(end);
  assert.equal(closed.previousActor,'previous');
  assert.equal(s.getSurface(p).recentEvents[0].payload.reason,end.reason);
  assert.equal(JSON.parse(s.getOperation({...p,operationId:'abc'}).resultJson),'partial');
  assert.throws(()=>s.recordOperation({...op,status:'succeeded'}),{code:'INVALID_OPERATION_TRANSITION'});
  assert.throws(()=>s.manageItems({...end,expectedRevision:rev()}),{code:'INVALID_STATE'});
  manage('trash','a');
  assert.equal(s.getSurface(p).tasks.length,0);
});
