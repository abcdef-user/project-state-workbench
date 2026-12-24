import { assertActive, clean, fail, getItem, internal, parse, putItem, readSettings, saveSettings, SETTINGS_ID } from './board.js';

// SQL identifiers come exclusively from this table. All record ids are parameters.
const types = new Map([
  ['contribution',['contributions','contribution_id','title']],
  ['task',['tasks','task_id','goal']],
  ['decision',['decisions','decision_id','subject']],
  ['artifact',['artifacts','path','summary']],
  ['operation',['operations','operation_id','target']],
  ['project',['projects','project_id','project_id']]
]);
const actions = new Map([['hide','hidden'],['archive','archived'],['trash','trashed'],['restore','active']]);
export function listItems(db, projectId, {visibility='trashed',kind,offset=0,limit=50}={}) {
  if (![...actions.values()].includes(visibility) || (kind && !types.has(kind)) ||
      !Number.isInteger(offset) || offset<0 || !Number.isInteger(limit) || limit<1 || limit>100) fail('INVALID_INPUT','请核对筛选条件');
  const selects = [];
  for (const [type,[table,key,title]] of types) {
    if (type==='project' || (kind && type!==kind)) continue;
    selects.push(`SELECT '${type}' AS kind,r.${key} AS id,substr(r.${title},1,160) AS title,
        r.task_id AS taskId,coalesce(m.visibility,'active') AS visibility,m.previous,m.changed_at AS changedAt
        FROM ${table} r LEFT JOIN board_items m ON m.project_id=r.project_id AND m.kind='${type}' AND m.ref=r.${key}
        WHERE r.project_id=$project AND coalesce(m.visibility,'active')=$visibility
        ${type==='decision' ? "AND r.decision_id<> 'D-PROJECT-SETTINGS' AND r.decision_id NOT LIKE '%REGISTRATION-RULES'" : ''}
        ${type==='task' ? '' : "AND NOT EXISTS (SELECT 1 FROM board_items parent WHERE parent.project_id=r.project_id AND parent.kind='task' AND parent.ref=r.task_id AND parent.visibility<>'active')"}`);
  }
  if (!selects.length) return {items:[],nextOffset:null};
  const rows = db.prepare(selects.join(' UNION ALL ') + ' ORDER BY changedAt DESC, kind, id LIMIT $limit OFFSET $offset')
    .all({$project:projectId,$visibility:visibility,$limit:limit+1,$offset:offset});
  return {items:rows.slice(0,limit),nextOffset:rows.length>limit?offset+limit:null};
}

// Used inside a transaction. A purged project cannot be resurrected by an old
// session writing to a stale namespace, even after workspace rediscovery.
export function purgeProject(db, projectId, expectedRevision, confirmation) {
  const row = db.prepare('SELECT revision FROM projects WHERE project_id=?').get(projectId);
  if (!row || row.revision!==expectedRevision) fail('REVISION_CONFLICT','项目已变更，请重新核对');
  if (confirmation !== projectId || getItem(db,projectId,'project',projectId).visibility!=='trashed')
    fail('CONFIRMATION_REQUIRED','永久删除前请移入回收站并确认项目编号');
  ensureIdle(db, projectId);
  for (const table of ['board_items','contributions','artifacts','operations','decisions','tasks','events','projects']) {
    db.prepare('DELETE FROM '+table+' WHERE project_id=?').run(projectId);
  }
  db.prepare('INSERT OR REPLACE INTO removed_projects(project_id,revision) VALUES(?,?)').run(projectId,expectedRevision+1);
  return {projectId,purged:true};
}
export function ensureIdle(db, projectId, id = null) {
  const running = db.prepare("SELECT task_id FROM tasks WHERE project_id=? AND status='running' AND (? IS NULL OR task_id=?)").get(projectId,id,id);
  if (running) fail('TASK_CLAIMED','请先收回或完成进行中的任务 ' + running.task_id);
  const op = db.prepare("SELECT operation_id FROM operations WHERE project_id=? AND status='started' AND (? IS NULL OR task_id=?)").get(projectId,id,id);
  if (op) fail('OPERATION_IN_PROGRESS','请先结束进行中的操作 ' + op.operation_id);
}
function deleteRecord(db, projectId, kind, id, event, selected) {
  const [table,key] = types.get(kind);
  const clear = db.prepare('DELETE FROM board_items WHERE project_id=? AND kind=? AND ref=?');
  if (kind==='task') {
    const refs = db.prepare("SELECT ref,options FROM board_items WHERE project_id=? AND kind='task'").all(projectId)
      .filter(t=>!selected.has('task|'+t.ref) && parse(t.options,{})?.dependsOn?.includes(id));
    if (refs.length) fail('DEPENDENCY_EXISTS','请先移除以下任务对它的依赖，或将它们一起清除。'+refs.map(r=>r.ref).slice(0,5).join('、'),{tasks:refs.map(r=>r.ref)});
    const settings = readSettings(db,projectId);
    for (const phase of settings.phases) phase.tasks = phase.tasks.filter(t=>t!==id);
    settings.administrativeTaskIds = settings.administrativeTaskIds.filter(t=>t!==id);
    // Transfer the settings row to the purge event before removing a task event
    // that may also have classified the last task.
    if (db.prepare('SELECT 1 FROM decisions WHERE project_id=? AND decision_id=?').get(projectId,SETTINGS_ID))
      saveSettings(db,projectId,settings,event);
    for (const type of ['artifact','operation','decision','contribution']) {
      const [child,field] = types.get(type);
      db.prepare(`DELETE FROM board_items WHERE kind=? AND project_id=? AND ref IN
        (SELECT ${field} FROM ${child} WHERE project_id=? AND task_id=?)`).run(type,projectId,projectId,id);
      db.prepare('DELETE FROM '+child+' WHERE project_id=? AND task_id=?').run(projectId,id);
    }
  }
  if (kind==='decision') {
    db.prepare('UPDATE contributions SET decision_id=NULL WHERE project_id=? AND decision_id=?').run(projectId,id);
  }
  db.prepare(`DELETE FROM ${table} WHERE project_id=? AND ${key}=?`).run(projectId,id);
  clear.run(projectId,kind,id);
  const match = kind==='task' ? 'task_id=?' : 'object_type=? AND object_id=?';
  const args = kind==='task' ? [projectId,id] : [projectId,kind,id];
  db.prepare(`DELETE FROM events WHERE project_id=? AND ${match}
    AND event_id NOT IN (SELECT event_id FROM decisions WHERE project_id=?
        UNION SELECT source_event_id FROM artifacts WHERE project_id=? UNION SELECT event_id FROM operations WHERE project_id=? UNION SELECT event_id FROM contributions WHERE project_id=?)`)
    .run(...args,projectId,projectId,projectId,projectId);
}

// Only mark the shared record failed. This does not signal an external process.
function abandonOperation(db,{projectId,actorId,items,reason,confirmation,revision},append) {
  const item=items?.[0];
  if (!Array.isArray(items) || items.length!==1 || item?.kind!=='operation')
    fail('INVALID_INPUT','请单独选择一条遗留操作');
  const id=clean(item.id,8192,'操作编号',true);
  if (confirmation!==id) fail('CONFIRMATION_REQUIRED','请先核实操作已经停止，输入操作编号确认');
  const explanation=clean(reason,3000,'结束原因',true);
  const op=db.prepare('SELECT task_id,actor_id,event_id,status,target,tool_name FROM operations WHERE project_id=? AND operation_id=?').get(projectId,id);
  if (!op || op.status!=='started') fail('INVALID_STATE','此操作已结束或不存在，请刷新');
  assertActive(db,projectId,'operation',id);
  assertActive(db,projectId,'task',op.task_id);
  const event=append({projectId,actorId,revision,taskId:op.task_id,objectType:'operation',objectId:id,
    causedBy:op.event_id,eventType:'operation_abandoned',payload:{status:'failed',previousActor:op.actor_id,
      reason:explanation,target:op.target,tool:op.tool_name}});
  db.prepare("UPDATE operations SET status='failed',event_id=?,revision=? WHERE project_id=? AND operation_id=?")
    .run(event.eventId,revision,projectId,id);
  return {eventId:event.eventId,operationId:id,status:'failed',previousActor:op.actor_id,undo:null};
}

export function changeItems(db, {projectId, actorId, action, items, confirmation, revision, reason}, append) {
  if(action==='abandon') return abandonOperation(db,{projectId,actorId,items,reason,confirmation,revision},append);
  if (!Array.isArray(items) || items.length<1 || items.length>200 || (!actions.has(action) && action!=='purge' && action!=='undo'))
    fail('INVALID_INPUT','请选择 1 至 200 条记录和管理操作');
  const seen = new Set(), changes = [];
  if (action==='purge' && confirmation!==projectId) fail('CONFIRMATION_REQUIRED','请确认要永久删除的项目编号');
  for (const item of items) {
    const kind = item?.kind, id = clean(item?.id,8192,'记录编号',true);
    if (!types.has(kind) || (kind==='decision' && internal(id)) || seen.has(kind+'|'+id)) fail('INVALID_INPUT','记录类型无效、重复或属于内部设置');
    if (kind==='project' && (id!==projectId || items.length!==1 || action==='purge')) fail('INVALID_INPUT','请单独管理项目');
    seen.add(kind+'|'+id);
    const [table,key] = types.get(kind);
    const row = db.prepare(`SELECT ${kind==='project'?'project_id':'task_id'} ${['task','operation'].includes(kind)?',status':''} FROM ${table} WHERE project_id=? AND ${key}=?`).get(projectId,id);
    if (!row) fail('ITEM_NOT_FOUND','找不到所选记录，请刷新');
    if (kind!=='project' && kind!=='task') assertActive(db,projectId,'task',row.task_id);
    const meta = getItem(db,projectId,kind,id);
    const before = meta.visibility;
    const after = action==='undo' ? meta.previous : action==='purge' ? 'purged' : actions.get(action);
    if (before===after || (before==='trashed' && !['restore','undo','purge'].includes(action)) ||
        (action==='purge' && before!=='trashed') || (action==='undo' && item.previous!==after))
      fail('INVALID_STATE','状态不匹配，请刷新并核对回收站');
    if (after!=='active') {
      if (kind==='project' || kind==='task') ensureIdle(db,projectId,kind==='task'?id:null);
      if (kind==='operation' && row.status==='started') fail('OPERATION_IN_PROGRESS','进行中的操作不能清理');
    }
    changes.push({kind,id,before,after,meta,parent:kind==='task'?null:row.task_id});
  }
  if (changes.some(c=>c.parent && seen.has('task|'+c.parent)))
    fail('INVALID_INPUT','已选任务包含下属记录，请只选择任务本身');
  const event = append({projectId,actorId,revision,objectType:'management',objectId:projectId,
    eventType:'items_'+action,payload:{changes:changes.map(({kind,id,before,after})=>({kind,id,before,after}))}});
  for (const {kind,id,before,after,meta} of changes) {
    if (after==='purged') deleteRecord(db,projectId,kind,id,{...event,actorId,revision},seen);
    else {
      putItem(db,projectId,kind,id,{...meta,previous:before,visibility:after});
      if (kind==='task') db.prepare('UPDATE tasks SET version=version+1 WHERE project_id=? AND task_id=?').run(projectId,id);
    }
  }
  return {eventId:event.eventId,count:changes.length,undo:action==='purge'?null:changes.map(c=>({kind:c.kind,id:c.id,previous:c.before}))};
}

// Static predicate, evaluated before OFFSET so hidden records never consume a page.
export function visible(table, kind, column) {
  return `NOT EXISTS (SELECT 1 FROM board_items b WHERE b.project_id=${table}.project_id AND b.visibility<>'active'
    AND ((b.kind='${kind}' AND b.ref=${table}.${column}) OR (b.kind='task' AND b.ref=${table}.task_id)))`;
}
