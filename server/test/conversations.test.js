import assert from 'node:assert/strict';
import test from 'node:test';
import { ProjectStateStore } from '../src/store.js';
import { SURFACE_BYTES } from '../src/surface.js';

const p={projectId:'美食',actorId:'assistant'};
const note={category:'finding',title:'市场记录',summary:'本周笋价有变化',refs:['研究/价格.md','https://example.org/markets']};
function setup(t){
  const s=new ProjectStateStore();
  t.after(()=>s.close());
  const thread=(id,action)=>s.withConversation({conversationId:id,conversationTitle:'对话 '+id},action);
  const inspect=(section,extra={})=>s.inspectProject({...p,section,...extra});
  const manage=(action,kind,id)=>s.manageItems({...p,action,expectedRevision:inspect('overview').revision,
    items:[{kind,id}],confirmation:p.projectId});
  return {s,thread,inspect,manage};
}
test('exploration starts with a reference, no invented goal, plan or conversation on read',t=>{
  const {s,thread,inspect}=setup(t);
  thread('empty',()=>s.getSurface({...p,view:'brief'}));
  assert.equal(inspect('conversations').total,0);
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM projects').get().n,0);
  const c=thread('a',()=>s.recordContribution({...p,...note}));
  const brief=s.getSurface({...p,view:'brief'});
  assert.equal(brief.goal,'');
  assert.equal(brief.recentWork,note.title);
  assert.equal(brief.progress.percent,null);
  assert.deepEqual(brief.checks,[]);
  assert.equal(brief.contributions[0].ref,note.refs[0]);
  assert.equal(brief.contributions[0].conversationId,'a');
  const out=thread('b',()=>s.applyBatch({...p,expectedRevision:1,ops:[
    {op:'createTask',taskId:'T1',goal:'试做',actorId:p.actorId,acceptanceCriteria:['记录试做过程']},
    {op:'recordDecision',actorId:p.actorId,decisionId:'D',subject:'做法',decision:'先试再定',taskId:'T1'},
    {op:'recordContribution',actorId:p.actorId,...note,title:'食谱',category:'document',taskId:'T1',decisionId:'D'},
    {op:'configureProject',settings:{handoff:{next:'试做'}},actorId:p.actorId},
    {op:'inspectProject',section:'library',conversationId:'b'}
  ]}));
  assert.equal(out.results.at(-1).result.total,4);
  assert.equal(inspect('conversations').total,2);
  assert.equal(inspect('library',{conversationId:'a',query:'价格.md'}).items[0].id,c.contributionId);
  assert.equal(inspect('library',{query:'研究/'}).total,2);
  assert.equal(inspect('library',{kind:'decision',id:'D',limit:1}).items[0].summary,'先试再定');
  assert.deepEqual(inspect('library',{kind:'task',id:'T1',limit:1}).items[0].acceptanceCriteria,['记录试做过程']);
  assert.equal(s.getSurface({...p,taskId:'other'}).contributions.length,1);
  assert.equal(s.getSurface(p).contributions[0].decisionId,'D');
  assert.equal(s.getSurface({...p,view:'brief'}).handoff.next,'试做');
  assert.throws(()=>s.recordContribution({...p,...note,contributionId:c.contributionId}),{code:'REVISION_REQUIRED'});
  assert.throws(()=>s.recordContribution({...p,...note,refs:['javascript:x']}),{code:'INVALID_INPUT'});
  assert.throws(()=>s.recordContribution({...p,...note,taskId:'missing'}),{code:'TASK_NOT_FOUND'});
  s.recordDecision({...p,subject:'预算',decision:'未定'});
  assert.equal(inspect('conversations').total,2);
  assert.equal(s.getSurface(p).recentEvents[0].conversationId,undefined);
});

test('task and contribution lifecycle hides attached work, restores it, purges links and guards stale writes',t=>{
  const {s,thread,inspect,manage}=setup(t);
  s.createTask({...p,taskId:'T',goal:'a'});
  s.recordDecision({...p,decisionId:'D',subject:'X',decision:'x'});
  const c=thread('a',()=>s.recordContribution({...p,...note,taskId:'T',decisionId:'D'}));
  assert.throws(()=>s.manageItems({...p,action:'trash',items:[{kind:'task',id:'T'},{kind:'contribution',id:c.contributionId}],expectedRevision:3}),{code:'INVALID_INPUT'});
  manage('trash','task','T');
  assert.equal(inspect('conversations').total,0);
  assert.equal(inspect('library',{query:'市场'}).total,0);
  assert.equal(s.getSurface({...p,view:'brief'}).contributions.length,0);
  manage('restore','task','T');
  assert.equal(inspect('conversations').total,1);
  manage('trash','decision','D');
  manage('purge','decision','D');
  assert.equal(s.getSurface(p).contributions[0].decisionId,null);
  manage('archive','contribution',c.contributionId);
  assert.equal(inspect('items',{visibility:'archived'}).items[0].id,c.contributionId);
  manage('restore','contribution',c.contributionId);
  manage('trash','task','T');manage('purge','task','T');
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM contributions').get().n,0);
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM event_conversations').get().n,0);
  thread('c',()=>s.recordContribution({...p,...note}));
  manage('trash','project',p.projectId);manage('purge','project',p.projectId);
  assert.deepEqual(s.db.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.throws(()=>s.recordContribution({...p,...note}),{code:'PROJECT_REMOVED'});
});

test('merging maps contribution, task and decision ids without mixing authors or replacing originals',t=>{
  const {s,thread,inspect}=setup(t);
  const sourceId='备选';
  for (const projectId of [sourceId,p.projectId]) {
    const base={...p,projectId,taskId:'T'};
    s.createTask({...base,goal:'试做'});
    s.recordDecision({...base,decisionId:'D',subject:'X',decision:'x'});
    thread(projectId,()=>s.recordContribution({...base,...note,decisionId:'D',contributionId:'C',expectedRevision:2}));
  }
  const spec={...p,sourceId,expectedRevision:3,sourceRevision:3};
  assert.equal(s.mergeProject(spec).renamed.length,3);
  s.mergeProject({...spec,preview:false,confirmation:sourceId});
  const [c]=inspect('library',{conversationId:sourceId,kind:'contribution'}).items;
  assert.equal(c.id,'C-C1');
  assert.equal(c.taskId,'T-T1');
  assert.equal(c.decisionId,'D-D1');
  assert.equal(c.conversationId,sourceId);
  assert.equal(s.getSurface({projectId:sourceId}).contributions[0].contributionId,'C');
  assert.deepEqual(s.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('contribution excerpts are paginated with complete detail, bounded reads and rollback of failed writes',t=>{
  const {s,thread,inspect}=setup(t);
  const summary='价'.repeat(6000);
  thread('a',()=>s.applyBatch({...p,ops:Array.from({length:48},(_,i)=>({op:'recordContribution',...note,title:String(i),actorId:p.actorId,summary}))}));
  const raw=s.getSurface({...p,limit:100});
  assert.ok(Buffer.byteLength(JSON.stringify(raw))<=SURFACE_BYTES);
  const page=inspect('library',{limit:1});
  assert.equal(page.nextOffset,1);
  assert.ok(page.items[0].excerpt);
  const detail=inspect('library',{kind:'contribution',id:page.items[0].id,limit:1});
  assert.equal(detail.items[0].summary,summary);
  assert.throws(()=>thread('b',()=>s.applyBatch({...p,ops:[
    {op:'recordContribution',...note,actorId:'me'},
    {op:'recordContribution',...note,actorId:'me',taskId:'missing'}
  ]})),{code:'TASK_NOT_FOUND'});
  assert.equal(inspect('conversations').total,1);
  assert.equal(inspect('library').total,48);
});

test('merge preserves earlier and later task conversations, and selects only the live project',t=>{
  const {s,thread,inspect,manage}=setup(t);
  const sourceId='旧目录',base={...p,projectId:sourceId,taskId:'T'};
  thread('first',()=>s.createTask({...base,actorId:'author',goal:'构思'}));
  thread('second',()=>s.updateTask({...base,actorId:'editor',goal:'试做',expectedRevision:1,expectedTaskVersion:1}));
  thread('second',()=>s.updateTask({...base,actorId:'editor',goal:'试做第二次',expectedRevision:2,expectedTaskVersion:2}));
  s.createTask({...p,taskId:'T',goal:'目标'});
  assert.throws(()=>s.resolveProject(undefined,sourceId),{code:'PROJECT_CHOICE_REQUIRED'});
  const request={...p,sourceId,expectedRevision:1,sourceRevision:3,confirmation:sourceId};
  assert.deepEqual(s.mergeProject(request).blockers,[]);
  thread('merge',()=>s.mergeProject({...request,preview:false}));
  for(const [conversationId,actor] of [['first','author'],['second','editor']]){
    const rows=inspect('library',{conversationId,kind:'task'}).items;
    assert.equal(rows.length,1);
    assert.equal(rows[0].id,'T-T1');
    assert.equal(rows[0].title,'试做第二次');
    assert.equal(inspect('conversations',{conversationId}).items[0].recent[0].actorId,actor);
  }
  assert.equal(s.resolveProject(undefined,sourceId),p.projectId);
  assert.equal(s.resolveProject(sourceId,'any'),sourceId);
  manage('archive','project',p.projectId);
  assert.throws(()=>s.resolveProject(undefined,p.projectId),{code:'PROJECT_CHOICE_REQUIRED'});
  assert.equal(s.resolveProject('新项目','any'),'新项目');
});

test('preview reports missing legacy task references and active work without importing anything',t=>{
  const {s,inspect}=setup(t);
  const sourceId='历史',base={...p,projectId:sourceId};
  s.createTask({...p,taskId:'T',goal:'目标'});
  s.recordDecision({...base,taskId:'missing',subject:'旧决定',decision:'A'});
  s.createTask({...base,taskId:'occupied',goal:'继续'});
  s.claimTask({...base,agentId:p.actorId,taskId:'occupied'});
  const spec={...p,sourceId};
  const preview=s.mergeProject(spec);
  assert.deepEqual(preview.blockers.map(b=>b.code),['ORPHAN_TASK','TASK_CLAIMED']);
  assert.deepEqual(preview.blockers[0].ids,['missing']);
  assert.throws(()=>s.mergeProject({...spec,...preview,preview:false,confirmation:sourceId}),{code:'ORPHAN_TASK'});
  assert.equal(inspect('overview').revision,1);
  assert.equal(s.inspectProject(base).visibility,'active');
});

test('a decision or file by itself can introduce the project, with full evidence on demand',t=>{
  const {s,thread,inspect,manage}=setup(t);
  thread('a',()=>s.recordDecision({...p,decisionId:'D',subject:'做法',decision:'先试再定',status:'accepted',evidence:['资料/依据.md']}));
  assert.equal(s.getSurface({...p,view:'brief'}).recentWork,'做法');
  assert.equal(inspect('library',{kind:'decision'}).items[0].evidence,undefined);
  assert.deepEqual(inspect('library',{kind:'decision',id:'D',limit:1}).items[0].evidence,['资料/依据.md']);
  thread('b',()=>s.observeArtifact({...p,path:'食谱.md',contentHash:'123',summary:'计划菜单'}));
  assert.equal(s.getSurface({...p,view:'brief'}).recentWork,'计划菜单');
  manage('hide','artifact','食谱.md');
  assert.equal(s.getSurface({...p,view:'brief'}).recentWork,'做法');
  manage('trash','decision','D');
  assert.equal(s.getSurface({...p,view:'brief'}).recentWork,'');
  assert.equal(inspect('library',{kind:'decision',id:'D',limit:1}).total,0);
});
