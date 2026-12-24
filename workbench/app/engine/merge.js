// Merge inside one SQLite database only. The source and its entire event history
// remain readable in the archive. Imports reference the original ids and revisions.
import { randomUUID } from 'node:crypto';
import { getItem, putItem, fail, assertActive, readSettings, patchSettings, internal, saveSettings } from './board.js';
import { ensureIdle } from './lifecycle.js';

function allocate(existing, source, field, suffix) {
  const taken = new Set(existing.map(row=>row[field])), map = new Map();
  for (const row of source) {
    const id = row[field];
    let name=id, n=1;
    while (taken.has(name)) name = id.slice(0,65) + '-' + suffix + n++;
    taken.add(name);
    map.set(id,name);
  }
  return map;
}
export function merge(store, input, append) {
  const {projectId,sourceId,actorId,expectedRevision,sourceRevision,confirmation,preview=true} = input;
  const db = store.db;
  if (!sourceId || sourceId===projectId || typeof preview!=='boolean') fail('INVALID_INPUT','请选择不同的来源项目与目标项目');
  db.exec(preview ? 'BEGIN DEFERRED' : 'BEGIN IMMEDIATE');
  try {
    const revisionOf = id=>db.prepare('SELECT revision FROM projects WHERE project_id=?').get(id)?.revision;
    const targetRev = revisionOf(projectId), sourceRev = revisionOf(sourceId);
    if (targetRev===undefined || sourceRev===undefined) fail('PROJECT_NOT_FOUND','仅支持同一工作区中的两个项目');
    if ((!preview || expectedRevision!=null) && targetRev!==expectedRevision ||
        (!preview || sourceRevision!=null) && sourceRev!==sourceRevision)
      fail('REVISION_CONFLICT','项目已有更新，请重新预览合并');
    for (const id of [projectId,sourceId]) assertActive(db,id,'project',id);
    if (db.prepare("SELECT 1 FROM events WHERE project_id=? AND object_type='merge' AND object_id=? AND event_type='project_merged'").get(projectId,sourceId))
      fail('ALREADY_MERGED','该项目已经合并过，请勿重复导入');
    const rows = (table,id=sourceId)=>db.prepare('SELECT * FROM '+table+' WHERE project_id=? ORDER BY rowid').all(id);
    const source = readSettings(db,sourceId), target = readSettings(db,projectId);
    const tasks = rows('tasks'), artifacts=rows('artifacts'), ops=rows('operations');
    const contributions = rows('contributions');
    const decisions = rows('decisions').filter(d=>!internal(d.decision_id));
    const names = (table,col)=>db.prepare('SELECT '+col+' FROM '+table+' WHERE project_id=?').all(projectId);
    const taskMap=allocate(names('tasks','task_id'),tasks,'task_id','T');
    const decisionMap=allocate(names('decisions','decision_id'),decisions,'decision_id','D');
    const opMap=allocate(names('operations','operation_id'),ops,'operation_id','O');
    const contributionMap=allocate(names('contributions','contribution_id'),contributions,'contribution_id','C');
    const phaseMap=allocate(target.phases,source.phases,'id','P');
    const paths = new Map(rows('artifacts',projectId).map(a=>[a.path,a]));
    const shared = artifacts.filter(a=>paths.has(a.path));
    const conflicts = shared.filter(a=>a.content_hash!==paths.get(a.path).content_hash).map(a=>a.path);
    const renamed = [taskMap,decisionMap,opMap,phaseMap,contributionMap].flatMap((map,i)=>[...map]
      .filter(([a,b])=>a!==b).map(([from,to])=>({kind:['task','decision','operation','phase','contribution'][i],from,to})));
    // Check legacy references before asking for confirmation. Old clients
    // allowed a task id on a decision or file without creating a matching task.
    const refs = [...decisions,...ops,...artifacts,...contributions].map(r=>r.task_id);
    const items = rows('board_items');
    for (const m of items) if (m.kind==='task')
      refs.push(m.ref,...(getItem(db,sourceId,m.kind,m.ref).options.dependsOn || []));
    refs.push(...source.phases.flatMap(p=>p.tasks),...source.administrativeTaskIds);
    const missing = [...new Set(refs.filter(id=>id!=null && !taskMap.has(id)))];
    const blockers = [];
    if (missing.length) blockers.push({code:'ORPHAN_TASK',message:'来源项目缺少关联任务，请先补登记或更正引用',ids:missing});
    if (target.phases.length + source.phases.length > 100)
      blockers.push({code:'PHASE_LIMIT',message:'合并后阶段会超过 100 个，请先整理阶段'});
    try { ensureIdle(db,sourceId); }
    catch (e) {
      if (!['TASK_CLAIMED','OPERATION_IN_PROGRESS'].includes(e.code)) throw e;
      blockers.push({code:e.code,message:e.message});
    }
    const summary = {projectId,sourceId,expectedRevision:targetRev,sourceRevision:sourceRev,blockers,
      tasks:tasks.length,contributions:contributions.length,decisions:decisions.length,operations:ops.length,artifacts:artifacts.length-shared.length,
      identicalFiles:shared.length-conflicts.length,conflicts,renamed,sourceName:source.name,targetName:target.name};
    if (preview) { db.exec('COMMIT'); return summary; }
    if (confirmation!==sourceId) fail('CONFIRMATION_REQUIRED','请核对并输入来源项目编号');
    if (conflicts.length) fail('ARTIFACT_CONFLICT','相同路径存在不同文件版本，请先核对', {conflicts});
    if (blockers.length) fail(blockers[0].code,blockers[0].message,{blockers});
    const taskId = id=>id==null?null:taskMap.get(id) ?? fail('ORPHAN_TASK','来源记录引用了不存在的任务 ' + id);
    const revision=targetRev+1;
    const event = append({projectId,actorId,objectType:'merge',objectId:sourceId,eventType:'project_merged',revision,
      payload:{...summary,sourceHandoff:source.handoff}});
    const insert = (table,row)=>{
      const keys=Object.keys(row);
      db.prepare('INSERT INTO '+table+' ('+keys.join(',')+') VALUES ('+keys.map(()=>'?').join(',')+')')
        .run(...Object.values(row));
    };
    // Keep one link per participating conversation, even if somebody else
    // updated the task last. Do not infer a conversation for legacy events.
    const taskOrigins = new Map();
    for (const row of db.prepare(`SELECT e.task_id,e.event_id,e.actor_id,e.project_revision,x.conversation_id,x.title
      FROM events e LEFT JOIN event_conversations x ON x.event_id=e.event_id
      WHERE e.project_id=? AND e.object_type='task' ORDER BY e.project_revision DESC,e.rowid DESC`).iterate(sourceId)) {
      if (!taskOrigins.has(row.task_id)) taskOrigins.set(row.task_id,new Map());
      const origins=taskOrigins.get(row.task_id);
      if ((!origins.size || row.conversation_id) && !origins.has(row.conversation_id))
        origins.set(row.conversation_id,row);
    }
    const taskEvent=db.prepare(`INSERT INTO events(event_id,project_id,task_id,actor_id,event_type,object_type,object_id,payload_json,project_revision,created_at)
      VALUES (?,?,?,?,'record_imported','task',?,?,?,?)`);
    const label=db.prepare('INSERT INTO event_conversations(event_id,conversation_id,title) VALUES(?,?,?)');
    for (const t of tasks) {
      const id=taskId(t.task_id);
      insert('tasks',{...t,project_id:projectId,task_id:id});
      const origins=taskOrigins.get(t.task_id);
      for (const origin of origins?.values() || [{}]) {
        const eventId=randomUUID();
        taskEvent.run(eventId,projectId,id,origin.actor_id ?? actorId,id,JSON.stringify({
          sourceId,originalId:t.task_id,originalEvent:origin.event_id,originalRevision:origin.project_revision,
          status:t.status,importedBy:actorId
        }),revision,event.createdAt);
        if (origin.conversation_id) label.run(eventId,origin.conversation_id,origin.title);
      }
    }
    const copied = (row,id,kind,field='event_id')=>{
      const eventId=randomUUID();
      const attachedTask = taskId(row.task_id);
      db.prepare(`INSERT INTO events(event_id,project_id,task_id,actor_id,event_type,object_type,object_id,payload_json,project_revision,created_at)
        VALUES (?,?,?,?,'record_imported',?,?,?,?,?)`).run(eventId,projectId,attachedTask,row.actor_id ?? row.observed_by ?? actorId,kind,id,
          JSON.stringify({sourceId,originalEvent:row[field],originalRevision:row.revision,status:row.status,importedBy:actorId}),revision,event.createdAt);
      db.prepare(`INSERT INTO event_conversations(event_id,conversation_id,title)
        SELECT ?,conversation_id,title FROM event_conversations WHERE event_id=?`).run(eventId,row[field]);
      return {...row,project_id:projectId,task_id:attachedTask,[field]:eventId,revision};
    };
    for (const c of contributions) {
      const id=contributionMap.get(c.contribution_id);
      insert('contributions',{...copied(c,id,'contribution'),contribution_id:id,decision_id:decisionMap.get(c.decision_id)??null});
    }
    for (const d of decisions) {
      const id=decisionMap.get(d.decision_id);
      insert('decisions',{...copied(d,id,'decision'),decision_id:id});
    }
    for (const a of artifacts) if (!paths.has(a.path)) insert('artifacts',copied(a,a.path,'artifact','source_event_id'));
    for (const op of ops) {
      const id=opMap.get(op.operation_id);
      insert('operations',{...copied(op,id,'operation'),operation_id:id});
    }
    for (const m of items) {
      const ref = m.kind==='task'?taskId(m.ref):m.kind==='decision'?decisionMap.get(m.ref):m.kind==='operation'?opMap.get(m.ref)
        :m.kind==='contribution'?contributionMap.get(m.ref):m.kind==='artifact'&&!paths.has(m.ref)?m.ref:null;
      if (!ref) continue;
      const info=getItem(db,sourceId,m.kind,m.ref);
      if (info.options.dependsOn) info.options.dependsOn=info.options.dependsOn.map(taskId);
      putItem(db,projectId,m.kind,ref,info);
    }
    const merged=patchSettings(db,projectId,{
      phases:[...target.phases,...source.phases.map(p=>({...p,id:phaseMap.get(p.id),tasks:p.tasks.map(taskId)}))],
      administrativeTaskIds:[...target.administrativeTaskIds,...source.administrativeTaskIds.map(taskId)],
      goal:target.goal || source.goal, description:target.description || source.description,
    },actorId);
    saveSettings(db,projectId,merged,{...event,revision,actorId});
    putItem(db,sourceId,'project',sourceId,{previous:'active',visibility:'archived',options:{mergedInto:projectId}});
    append({projectId:sourceId,actorId,objectType:'merge',objectId:projectId,eventType:'merged_into',revision:sourceRev+1,payload:{projectId,revision}});
    db.prepare('UPDATE projects SET revision=revision+1,updated_at=? WHERE project_id IN (?,?)').run(event.createdAt,projectId,sourceId);
    db.exec('COMMIT');
    return {...summary,revision,archived:sourceId};
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
