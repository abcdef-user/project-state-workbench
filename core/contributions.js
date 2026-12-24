// Conversation identifiers are labels, never session credentials. Only deliberate
// project writes are attributed. Opening/reading a project creates no activity.
import { randomUUID } from 'node:crypto';
import { assertActive, clean, fail, internal, parse } from './board.js';
import { visible } from './lifecycle.js';

export const contributionSchema = `
  CREATE TABLE IF NOT EXISTS event_conversations (
    event_id TEXT PRIMARY KEY REFERENCES events(event_id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL, title TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_conversation ON event_conversations(conversation_id,event_id);
  CREATE TABLE IF NOT EXISTS contributions (
    project_id TEXT NOT NULL REFERENCES projects(project_id), contribution_id TEXT NOT NULL,
    category TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, refs_json TEXT NOT NULL,
    task_id TEXT, decision_id TEXT, actor_id TEXT NOT NULL, revision INTEGER NOT NULL,
    event_id TEXT NOT NULL REFERENCES events(event_id), updated_at TEXT NOT NULL,
    PRIMARY KEY(project_id,contribution_id)
  );
  CREATE INDEX IF NOT EXISTS idx_contributions ON contributions(project_id,revision DESC);
`;

export function conversationLabel({conversationId = randomUUID(), conversationTitle = ''} = {}) {
  return {conversationId:clean(conversationId,160,'对话编号',true),
    conversationTitle:clean(conversationTitle,120,'对话名称')};
}

export function record(db, params, append) {
  const {projectId, actorId, revision, category, refs = [], taskId = null, decisionId = null} = params;
  const id = clean(params.contributionId ?? randomUUID(),160,'贡献编号',true);
  const title = clean(params.title,200,'标题',true);
  const summary = clean(params.summary,6000,'摘要',true);
  if (!['finding','document','result','question'].includes(category)) fail('INVALID_INPUT','请选择认识、资料、成果或待解问题');
  if (!Array.isArray(refs) || refs.length>20) fail('INVALID_INPUT','每条贡献最多关联 20 份原文');
  const links = [...new Set(refs.map(r=>clean(r,2048,'原文位置',true)))];
  for (const ref of links) {
    if (/[\u0000-\u001f]/u.test(ref) || (/^[a-z][\w+.-]+:/i.test(ref) && !/^(https?:\/\/|[a-z]:[\\/])/i.test(ref)))
      fail('INVALID_INPUT','请填写文件路径或 HTTP(S) 网址，一行一条');
  }
  assertActive(db,projectId,'contribution',id);
  const prior = db.prepare('SELECT task_id FROM contributions WHERE project_id=? AND contribution_id=?').get(projectId,id);
  if (prior && prior.task_id!==taskId) fail('TASK_MISMATCH','不能改写其他任务的贡献');
  if (taskId!==null) {
    clean(taskId,512,'任务编号',true);
    assertActive(db,projectId,'task',taskId);
    if (!db.prepare('SELECT 1 FROM tasks WHERE project_id=? AND task_id=?').get(projectId,taskId)) fail('TASK_NOT_FOUND','未找到关联任务');
  }
  if (decisionId!==null) {
    clean(decisionId,512,'决定编号',true);
    const d = db.prepare('SELECT task_id FROM decisions WHERE project_id=? AND decision_id=?').get(projectId,decisionId);
    if (internal(decisionId) || !d || (d.task_id!==null && d.task_id!==taskId)) fail('DECISION_NOT_FOUND','请关联同一任务或项目级的决定');
    assertActive(db,projectId,'decision',decisionId);
  }
  const event = append({projectId,actorId,revision,taskId,objectType:'contribution',objectId:id,
    eventType:prior?'contribution_updated':'contribution_added',payload:{category,title,summary,refs:links,decisionId}});
  db.prepare(`INSERT INTO contributions(project_id,contribution_id,category,title,summary,refs_json,task_id,decision_id,actor_id,revision,event_id,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,contribution_id) DO UPDATE SET category=excluded.category,
      title=excluded.title,summary=excluded.summary,refs_json=excluded.refs_json,decision_id=excluded.decision_id,
      actor_id=excluded.actor_id,revision=excluded.revision,event_id=excluded.event_id,updated_at=excluded.updated_at`)
    .run(projectId,id,category,title,summary,JSON.stringify(links),taskId,decisionId,actorId,revision,event.eventId,event.createdAt);
  return {eventId:event.eventId,contributionId:id,taskId};
}

export function readContributions(db,projectId,{taskId=null,limit=-1,offset=0,id=''}={}) {
  return db.prepare(`SELECT c.contribution_id AS contributionId, c.category,c.title,c.summary,c.refs_json,
    c.task_id AS taskId,c.decision_id AS decisionId,c.actor_id AS actorId,c.revision,c.updated_at AS updatedAt,
    x.conversation_id AS conversationId, x.title AS conversationTitle FROM contributions c
    LEFT JOIN event_conversations x ON c.event_id=x.event_id
    WHERE c.project_id=? AND (? IS NULL OR c.task_id IS NULL OR c.task_id=?) AND (?='' OR c.contribution_id=?) AND ${visible('c','contribution','contribution_id')}
    ORDER BY c.revision DESC, c.contribution_id LIMIT ? OFFSET ?`).all(projectId,taskId,taskId,id,id,limit,offset)
    .map(({refs_json,...c})=>({...c,refs:parse(refs_json,[])}));
}

// Only expose links to currently visible objects. Activity labels remain separate
// from author names, so two conversations with the same assistant stay distinct.
export function activity(db,projectId) {
  const rows = db.prepare(`SELECT x.conversation_id AS conversationId,x.title AS conversationTitle,
    e.object_type AS kind,e.object_id AS id,e.actor_id AS actorId,e.created_at AS updatedAt,
    e.task_id AS taskId,e.event_type AS action,e.project_revision AS revision
    FROM events e INNER JOIN event_conversations x ON x.event_id=e.event_id
    WHERE e.project_id=? AND e.object_type IN ('task','contribution','artifact','decision','operation','project')
    AND NOT EXISTS (SELECT 1 FROM board_items b WHERE b.project_id=e.project_id AND b.visibility<>'active'
      AND ((b.kind=e.object_type AND b.ref=e.object_id) OR (b.kind='task' AND b.ref=e.task_id)))
    ORDER BY e.project_revision DESC,e.event_id`).all(projectId);
  const threads = new Map(), linked = new Map();
  for (const r of rows) {
    const {conversationId,conversationTitle,kind,id,actorId,updatedAt,action,revision,taskId}=r;
    if (!threads.has(conversationId)) {
      threads.set(conversationId,{conversationId,conversationTitle,updatedAt,revision,items:[]});
      linked.set(conversationId,new Set());
    }
    const t=threads.get(conversationId);
    if (!t.conversationTitle && conversationTitle) t.conversationTitle=conversationTitle;
    const key=kind+'|'+id;
    if (!linked.get(conversationId).has(key)) t.items.push({kind,id,action,actorId,taskId});
    linked.get(conversationId).add(key);
  }
  return [...threads.values()];
}

export function library(db,projectId,{query='',conversationId='',kind='',offset=0,limit=20,section='library',id=''}={}) {
  const q = clean(query,300,'搜索内容').toLowerCase();
  const threads = activity(db,projectId);
  const page = items=>({items:items.slice(offset,offset+limit),total:items.length,nextOffset:offset+limit<items.length?offset+limit:null});
  if (section==='conversations') {
    return page(threads.filter(t=>(!conversationId || t.conversationId===conversationId) &&
        (!q || [t.conversationId,t.conversationTitle,...t.items.map(i=>i.id)].some(v=>v.toLowerCase().includes(q))))
      .map(({items,...t})=>({...t,count:items.length,recent:items.slice(0,5)})));
  }
  const links = new Map();
  for (const t of threads) {
    if (conversationId && t.conversationId!==conversationId) continue;
    for (const i of t.items) {
      const key=i.kind+'|'+i.id;
      if (!links.has(key)) links.set(key,[]);
      links.get(key).push(t.conversationId);
    }
  }
  const rows = [];
  function add(type,key,row) {
    const linked=links.get(type+'|'+key) || [];
    if ((id && key!==id) || (conversationId && !linked.length)) return;
    if (q && ![key,row.title,row.summary,row.taskId,row.decisionId,...(row.refs||[])].some(x=>x?.toLowerCase().includes(q))) return;
    rows.push({kind:type,id:key,...row,conversations:linked});
  }
  if (!kind || kind==='contribution') for (const {contributionId,...c} of readContributions(db,projectId,{id})) add('contribution',contributionId,c);
  const types = [
    ['decision','decisions','decision_id','subject','decision','updated_at','status'],
    ['artifact','artifacts','path','path','summary','observed_at','content_hash'],
    ['task','tasks','task_id','goal',"''",'updated_at','status'],
    ['operation','operations','operation_id','target','tool_name','created_at','status']
  ];
  for (const [type,table,key,title,summary,date,status] of types) {
    if (kind && kind!==type || (!kind && !conversationId && !q && type==='operation')) continue;
    const sql = `SELECT r.${key} AS ref,${title} AS title,${summary} AS summary,${date} AS updatedAt,
      ${status} AS ${type==='artifact'?'contentHash':'status'},r.task_id AS taskId FROM ${table} r WHERE r.project_id=?
      AND ${visible('r',type,key)} ${id?'AND r.'+key+'=?':''}`;
    for (const {ref,...r} of db.prepare(sql).iterate(...(id?[projectId,id]:[projectId]))) {
      if (type==='decision' && internal(ref)) continue;
      add(type,ref,r);
    }
  }
  if (conversationId && (!kind || kind==='project') && links.has('project|D-PROJECT-SETTINGS'))
    add('project','D-PROJECT-SETTINGS',{title:'项目设置与交接',updatedAt:threads.find(t=>t.conversationId===conversationId).updatedAt});
  return page(rows.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)));
}
