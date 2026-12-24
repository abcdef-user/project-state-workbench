import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readBoard, internal } from './engine/board.js';
import { activity, readContributions } from './engine/contributions.js';
import { visible } from './engine/lifecycle.js';
const RULE_ID = 'D-PROJECT-REGISTRATION-RULES';
const SETTINGS_ID = 'D-PROJECT-SETTINGS';
const ACTOR = 'user';
const parse = (s, fallback = null) => { try { return JSON.parse(s); } catch { return fallback; } };
const clock = () => new Date().toISOString();
const cell = value => String(value ?? '').replaceAll('|', '／').replace(/\r?\n/g, ' ');
const statusName = { pending: '待办', running: '进行中', completed: '已完成', proposed: '待讨论', accepted: '已确认', invalidated: '已撤销' };
const eventName = { task_created: '新增任务', task_claimed: '开始任务', task_released: '退回待办', task_completed: '完成任务', task_updated: '修改任务', task_reopened: '重新打开', decision_recorded: '新增决定', decision_updated: '修改决定', artifact_observed: '登记文件', artifact_changed: '文件变化', operation_succeeded: '操作成功', operation_failed: '操作失败', operation_started: '开始操作' };

function cleanText(value, label, max = 12000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw problem('INVALID_INPUT', `${label}不能为空，且需控制在${max}字以内。`);
  return value.trim();
}
function cleanCriteria(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 50) throw problem('INVALID_INPUT', '请填写1至50条完成条件。');
  const result = value.map(v => cleanText(v, '完成条件', 4000));
  if (new Set(result).size !== result.length) throw problem('INVALID_INPUT', '完成条件不能重复。');
  return result;
}
function problem(code, message) { return Object.assign(new Error(message), { code }); }
function atomicText(path, body) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, body, 'utf8');
  renameSync(tmp, path);
}

export function safeName(v) { return String(v).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').slice(0,70) || 'project'; }
export function defaultSettings(entry) { return { name:entry.name || entry.projectId, description:'', goal:'', taskPrefix:'TASK-', phases:[], administrativeTaskIds:[], ...(entry.initialSettings || {}) }; }
function initialRules(entry) { return entry.initialRules || '- 目标与范围通过讨论明确，建议和已确认决定分开记录。\n- 任务写清完成条件，完成须有实际产物和核验依据。\n- 计划与成果分别记录，不编造进度。\n- 变更保留原因、前后内容与历史。\n- 未知与冲突明确标记，按证据修正。'; }
// Offline exports retain their complete payload. The interactive view only pays
// for event detail, evidence and the document index when the reader asks.
export function webState(value) {
  const {events,artifacts,operations,decisions,contributions=[],conversations=[]}=value;
  const deferred={history:events.length>80,library:artifacts.length+operations.length+decisions.length>100 ||
    contributions.length>30 || conversations.some(t=>t.items.length>100)};
  return {...value,deferred,
    events:deferred.history?events.slice(0,4):events,
    artifactCount:artifacts.length,contributionCount:contributions.length,
    contributions:deferred.library?contributions.slice(0,3):contributions,
    conversations:deferred.library?conversations.map(({items,...c})=>({...c,count:items.length})):conversations,
    artifacts:deferred.library?[]:artifacts,
    operations:deferred.library?[]:operations.map(({result,...o})=>o),
    decisions:deferred.library?decisions.filter(d=>!internal(d.decisionId)).map(d=>({
      decisionId:d.decisionId,subject:d.subject,taskId:d.taskId,decision:d.decision.slice(0,120),status:d.status,
      updatedAt:d.updatedAt,evidenceCount:d.evidence.length,excerpt:true
    })):decisions};
}
const eventPredicate=`NOT EXISTS (SELECT 1 FROM board_items b WHERE b.project_id=e.project_id AND b.visibility<>'active'
          AND (b.kind=e.object_type AND b.ref=e.object_id OR b.kind='task' AND b.ref=e.task_id))`;
const mapEvent=e=>({conversationId:e.conversation_id,eventId:e.event_id,taskId:e.task_id,actorId:e.actor_id,
  type:e.event_type,objectType:e.object_type,objectId:e.object_id,payload:parse(e.payload_json,{}),
  revision:e.project_revision,createdAt:e.created_at});
const mapDecision=d=>({taskId:d.task_id,decisionId:d.decision_id,subject:d.subject,decision:d.decision,
  evidence:parse(d.evidence_json,[]),status:d.status,actorId:d.actor_id,revision:d.revision,createdAt:d.created_at,updatedAt:d.updated_at});

export function createProjectContext(store, entry) {
  const db = store.db, projectId = entry.projectId;
  store.setInitialSettings(projectId,defaultSettings(entry));
  const outputRoot = entry.outputRoot || join(entry.workspaceRoot, '项目状态', safeName(projectId));
  const backups = join(dirname(entry.databasePath || store.dbPath), 'backups');
  let exportWarning = null, exportedRevision = -1;
  function state() {
    db.exec('BEGIN DEFERRED');
    try {
      const project = db.prepare('SELECT * FROM projects WHERE project_id = ?').get(projectId);
      if (!project) throw problem('PROJECT_NOT_FOUND','项目记录已经移除，请返回首页。');
      const {overview,settings,index,issues}=readBoard(db,projectId,defaultSettings(entry));
      const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at, task_id').all(projectId)
        .filter(t=>index.get(t.task_id).visibility==='active').map(t => ({
        ...index.get(t.task_id),
        taskId: t.task_id, goal: t.goal, acceptanceCriteria: parse(t.acceptance_criteria_json, []), status: t.status,
        ownerAgent: t.owner_agent, version: t.version, completionEvidence: parse(t.completion_evidence_json, []), createdAt: t.created_at, updatedAt: t.updated_at,
      }));
      const decisions = db.prepare(`SELECT * FROM decisions WHERE project_id = ? AND ${visible('decisions','decision','decision_id')} ORDER BY revision`).all(projectId).map(mapDecision);
      const contributions = readContributions(db,projectId);
      const conversations = activity(db,projectId);
      const events = db.prepare(`SELECT e.*,x.conversation_id FROM events e LEFT JOIN event_conversations x ON x.event_id=e.event_id
        WHERE e.project_id=? AND ${eventPredicate}
        ORDER BY e.project_revision DESC,e.rowid DESC`).all(projectId).map(mapEvent);
      const artifacts = db.prepare(`SELECT * FROM artifacts WHERE project_id = ? AND ${visible('artifacts','artifact','path')}`).all(projectId);
      const operations = db.prepare(`SELECT * FROM operations WHERE project_id = ? AND ${visible('operations','operation','operation_id')} ORDER BY revision DESC`).all(projectId).map(o => ({
        operationId: o.operation_id, taskId: o.task_id, actorId:o.actor_id, tool: o.tool_name, target: o.target, status: o.status,
        result: parse(o.result_json), revision: o.revision, createdAt: o.created_at,
      }));
      const inactive = db.prepare("SELECT kind,ref AS id,visibility,previous,changed_at AS changedAt FROM board_items WHERE project_id=? AND visibility<>'active' AND kind<>'project' ORDER BY changed_at DESC").all(projectId);
      const ids = new Map([['contribution',['contributions','contribution_id','title']],['task',['tasks','task_id','goal']],['decision',['decisions','decision_id','subject']],
        ['artifact',['artifacts','path','summary']],['operation',['operations','operation_id','target']]]);
      for (const item of inactive) {
        const [table,key,label]=ids.get(item.kind);
        const r=db.prepare(`SELECT task_id,substr(${label},1,180) AS title FROM ${table} WHERE project_id=? AND ${key}=?`).get(projectId,item.id);
        item.title=r?.title || item.id;
        item.parentHidden=item.kind!=='task' && r?.task_id && index.get(r.task_id)?.visibility!=='active';
      }
      const ruleDecisions=decisions.filter(d=>d.decisionId.endsWith('REGISTRATION-RULES'));
      const rule=ruleDecisions.find(d=>d.decisionId===RULE_ID)||ruleDecisions.at(-1);
      const internalDecisionIds=[SETTINGS_ID,RULE_ID,...ruleDecisions.map(d=>d.decisionId)];
      const result = { projectKey:entry.key, project:{key:entry.key,name:settings.name,description:overview.description,goal:overview.goal,visibility:overview.visibility,projectId,workspaceRoot:entry.workspaceRoot}, settings,phases:settings.phases,internalDecisionIds,projectId, workspaceRoot: entry.workspaceRoot, revision: project.revision, updatedAt: project.updated_at,
        readAt: clock(), tasks, decisions, events, artifacts, operations, rules: rule?.decision ?? initialRules(entry),
        exportWarning, canEdit:overview.visibility==='active' && existsSync(entry.workspaceRoot), baseUrl: null,
        conversations,contributions,overview, issues, inactive:inactive.filter(i=>!i.parentHidden), reservedTaskIds:[...index.keys()] };
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function details({section,revision,at=revision,offset=0,id}) {
    db.exec('BEGIN DEFERRED');
    try {
      if (!unchanged(revision)) throw problem('REVISION_CONFLICT','项目已有更新，请刷新页面后再查看。');
      let result;
      if(section==='history') {
        if(!Number.isSafeInteger(at)||at<1||at>revision||!Number.isSafeInteger(offset)||offset<0)
          throw problem('INVALID_INPUT','历史版本或位置无效。');
        const events=db.prepare(`SELECT e.*,x.conversation_id FROM events e LEFT JOIN event_conversations x ON x.event_id=e.event_id
          WHERE e.project_id=? AND e.project_revision<=? AND ${eventPredicate} ORDER BY e.project_revision DESC,e.rowid DESC LIMIT 81 OFFSET ?`)
          .all(projectId,at,offset);
        const counts={total:0,completed:0,decisions:0};
        const tasks=new Map(),decisions=new Set();
        const statuses={task_created:'pending',task_released:'pending',task_reopened:'pending',task_claimed:'running',task_completed:'completed'};
        for(const e of db.prepare(`SELECT object_id AS id,object_type AS kind,event_type AS action,payload_json AS payload FROM events e
            WHERE project_id=? AND project_revision<=? AND object_type IN ('task','decision') AND ${eventPredicate}
            ORDER BY project_revision,rowid`).iterate(projectId,at)) {
          if(e.kind==='decision' && !internal(e.id)) decisions.add(e.id);
          if(e.kind==='task') {
            const status=statuses[e.action] || (e.action==='record_imported' ? parse(e.payload,{})?.status : parse(e.payload,{})?.after?.status);
            if(status) tasks.set(e.id,status);
          }
        }
        counts.total=tasks.size;counts.completed=[...tasks.values()].filter(v=>v==='completed').length;counts.decisions=decisions.size;
        result={events:events.slice(0,80).map(mapEvent),counts,at,offset,nextOffset:events.length>80?offset+80:null};
      } else if (section==='library') {
        const artifacts=db.prepare(`SELECT path,summary,task_id,observed_at FROM artifacts a WHERE project_id=? AND ${visible('a','artifact','path')}`).all(projectId);
        const operations=db.prepare(`SELECT operation_id AS operationId,task_id AS taskId,actor_id AS actorId,tool_name AS tool,target,status,created_at AS createdAt
          FROM operations o WHERE project_id=? AND ${visible('o','operation','operation_id')} ORDER BY revision DESC`).all(projectId);
        const decisionTexts=db.prepare(`SELECT decision_id AS decisionId,decision FROM decisions d WHERE project_id=? AND ${visible('d','decision','decision_id')}`)
          .all(projectId).filter(d=>!internal(d.decisionId));
        result={artifacts,operations,decisionTexts,contributions:readContributions(db,projectId),conversations:activity(db,projectId)};
      } else if(section==='decision' && typeof id==='string' && !internal(id)) {
        const row=db.prepare(`SELECT * FROM decisions d WHERE project_id=? AND decision_id=? AND ${visible('d','decision','decision_id')}`).get(projectId,id);
        if(!row)throw problem('ITEM_NOT_FOUND','未找到这项决定。');
        result={item:mapDecision(row)};
      } else throw problem('INVALID_INPUT','未知的详情类型。');
      db.exec('COMMIT');return {...result,revision};
    } catch(error){db.exec('ROLLBACK');throw error;}
  }

  function exportState(value) {
    const data = { ...value, canEdit: false, exportWarning: null };
    atomicText(join(outputRoot, '当前状态.json'), JSON.stringify(data, null, 2) + '\n');
    if (entry.snapshotPath) atomicText(entry.snapshotPath, 'window.PROJECT_SNAPSHOT = ' + JSON.stringify(data).replaceAll('<', '\\u003c') + ';\n');
    let md = `# 当前项目状态 · ${value.project.name}\n\n项目：${projectId}。版本：${value.revision}。导出时间：${value.readAt}（UTC）。\n\n此文件由项目看板从共享数据库生成；修改请使用看板，避免下次导出覆盖。早期方案以历史身份保留。\n\n## 任务\n\n| ID | 状态 | 承接者 | 目标 |\n|---|---|---|---|\n`;
    for (const t of value.tasks) md += `| ${cell(t.taskId)} | ${statusName[t.status] ?? t.status} | ${cell(t.ownerAgent || '未领取')} | ${cell(t.goal)} |\n`;
    md += '\n## 任务完成条件\n';
    for (const t of value.tasks) {
      md += `\n### ${t.taskId}\n\n${t.goal}\n\n`;
      for (const c of t.acceptanceCriteria) md += '- ' + c + '\n';
      if (t.completionEvidence.length) md += '\n完成证据：\n\n```json\n' + JSON.stringify(t.completionEvidence, null, 2) + '\n```\n';
    }
    md += '\n## 对话与资料\n';
    for (const item of value.contributions) {
      md += '\n### '+cell(item.title)+'\n\n'+item.summary+'\n\n';
      if (item.conversationId) md += '来自对话 '+cell(item.conversationTitle||item.conversationId)+'\n\n';
      for (const ref of item.refs) md += '- '+cell(ref)+'\n';
    }
    for (const a of value.artifacts) md += '\n- '+cell(a.path)+' · '+cell(a.summary)+'\n';
    md += '\n## 决定\n';
    for (const d of value.decisions.filter(d=>!internal(d.decisionId))) md += `\n### ${d.subject}\n\n状态：${statusName[d.status] ?? d.status}；ID：${d.decisionId}。\n\n${d.decision}\n`;
    md += '\n## 历史变更\n\n| 版本 | 时间（UTC） | 事件 | 对象 | 操作者 |\n|---|---|---|---|---|\n';
    for (const e of value.events) md += `| ${e.revision} | ${e.createdAt} | ${eventName[e.type] ?? e.type} | ${cell(e.objectId)} | ${cell(e.actorId)} |\n`;
    md += '\n完整事件载荷与操作结果保存在同目录“当前状态.json”。\n';
    atomicText(join(outputRoot, '当前状态.md'), md);
    atomicText(join(outputRoot, '项目登记约定.md'), '# 项目登记约定\n\n由项目看板导出。修改请在看板“登记原则”页保存。\n\n' + value.rules + '\n');
    atomicText(join(outputRoot, '项目设置.json'), JSON.stringify(value.settings,null,2)+'\n');
    exportedRevision = value.revision;
    exportWarning = null;
  }
  // Reopening the same revision should not parse all event payloads and result
  // bodies a second time. Never reuse a snapshot across a workspace change.
  let cached=null, lastFolder=null;
  function sync() {
    const folder=existsSync(entry.workspaceRoot);
    if (cached && cached.folder===folder && Date.now()-cached.time<60000 && unchanged(cached.value.revision))
      return {...structuredClone(cached.value),readAt:clock()};
    cached=null;
    lastFolder=folder;
    const value = state();
    if (value.canEdit && (exportedRevision !== value.revision || exportWarning)) {
      try { exportState(value); } catch (error) { exportWarning = '共享状态已保存，但本地文档导出失败：' + error.message; }
    }
    const result=webState({ ...value, exportWarning });
    if (!exportWarning && Buffer.byteLength(JSON.stringify(result))<=2*1024*1024)
      cached={time:Date.now(),folder,value:structuredClone(result)};
    return result;
  }
  function backup() {
    mkdirSync(backups, { recursive: true });
    const name = clock().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 6) + '.db';
    db.prepare('VACUUM INTO ?').run(join(backups, name));
  }
  function taskRow(id) {
    const row = db.prepare('SELECT * FROM tasks WHERE project_id = ? AND task_id = ?').get(projectId, id);
    if (!row) throw problem('TASK_NOT_FOUND', '此任务不存在，请刷新。');
    return row;
  }
  function ownTask(id, version) {
    const row = taskRow(id);
    if (row.version !== version) throw problem('TASK_VERSION_CONFLICT', '这项任务已被其他操作修改，请刷新后核对。');
    if (row.owner_agent && row.owner_agent !== ACTOR) throw problem('TASK_OWNED_BY_OTHER', '此任务由其他成员承接。请先用“收回任务”说明原因。');
    return row;
  }
  function unchanged(revision) {
    return Number.isSafeInteger(revision) && db.prepare('SELECT revision FROM projects WHERE project_id=?').get(projectId)?.revision===revision;
  }

  function manageProject(body) {
    const base = {projectId,actorId:ACTOR,expectedRevision:body.expectedRevision};
    if (body.action==='merge-preview' || body.action==='merge') {
      const preview=body.action==='merge-preview';
      if (!preview) backup();
      const result=store.mergeProject({...base,sourceId:body.sourceId,sourceRevision:body.sourceRevision,preview,confirmation:body.confirmation});
      return {ok:true,result,...(preview?{}:{state:sync()})};
    }
    backup();
    const result=store.manageItems({...base,action:body.operation,confirmation:body.confirmation,
      items:[{kind:'project',id:projectId,previous:body.previous}]});
    return {ok:true,result};
  }

  function mutate(body) {
    if (!existsSync(entry.workspaceRoot)) throw problem('PROJECT_MISSING','请先重新关联项目文件夹。');
    if (!Number.isInteger(body.expectedRevision)) throw problem('INVALID_INPUT', '缺少当前项目版本，请刷新。');
    const current = db.prepare('SELECT revision FROM projects WHERE project_id = ?').get(projectId).revision;
    if (current !== body.expectedRevision) throw problem('REVISION_CONFLICT', '项目已有新修改。请刷新后核对；当前输入不会自动覆盖。');
    const allowed = new Set(['create-task', 'update-task', 'start-task', 'release-task', 'complete-task', 'reopen-task', 'save-decision', 'save-rules','save-settings','save-handoff','save-contribution','manage-items']);
    if (!allowed.has(body.action)) throw problem('INVALID_INPUT', '不支持此操作。');
    backup();
    const base = { projectId, actorId: ACTOR, expectedRevision: body.expectedRevision };
    let result;
    if (body.action === 'create-task') {
      const taskId = cleanText(body.taskId, '任务ID', 80);
      if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw problem('INVALID_INPUT', '任务ID请使用英文字母、数字、横线或下划线。');
      result = store.createTask({ ...base, taskId, options:body.options, goal: cleanText(body.goal, '任务说明', 6000), acceptanceCriteria: cleanCriteria(body.acceptanceCriteria) });
    } else if (body.action === 'update-task') result = store.updateTask({...base,taskId:body.taskId,expectedTaskVersion:body.expectedTaskVersion,
      goal:cleanText(body.goal,'任务说明',6000),acceptanceCriteria:cleanCriteria(body.acceptanceCriteria),options:body.options,reason:body.reason});
    else if (body.action === 'reopen-task') result = store.reopenTask({...base,taskId:body.taskId,reason:body.reason,expectedTaskVersion:body.expectedTaskVersion});
    else if (body.action === 'manage-items') {
      if (!Array.isArray(body.items) || body.items.some(i=>i?.kind==='project')) throw problem('INVALID_INPUT','请在项目首页整理项目。');
      result=store.manageItems({...base,items:body.items,action:body.operation,confirmation:body.confirmation,reason:body.reason});
    } else if (body.action==='save-contribution') {
      const write=()=>store.recordContribution({...base,contributionId:body.contributionId,category:body.category,title:body.title,
        summary:body.summary,refs:body.refs,taskId:body.taskId,decisionId:body.decisionId});
      const thread=body.conversationId && activity(db,projectId).find(t=>t.conversationId===body.conversationId);
      if (body.conversationId && !thread) throw problem('INVALID_INPUT','对话不存在，请刷新');
      result=thread?store.withConversation(thread,write):write();
    } else if (body.action==='save-handoff') result=store.configureProject({...base,settings:{handoff:body.handoff}});
    else if (body.action === 'start-task') result = store.claimTask({ ...base, taskId: body.taskId, agentId: ACTOR, expectedTaskVersion: body.expectedTaskVersion });
    else if (body.action === 'release-task') result = store.releaseTask({ ...base, taskId: body.taskId, reason: cleanText(body.reason, '退回待办的原因', 3000), expectedTaskVersion: body.expectedTaskVersion, force: body.force === true });
    else if (body.action === 'complete-task') {
      ownTask(body.taskId, body.expectedTaskVersion);
      if (!Array.isArray(body.evidence) || body.evidence.some(e => typeof e !== 'object' || !e || typeof e.proof !== 'string' || !e.proof.trim())) throw problem('EVIDENCE_REQUIRED', '请为每条完成条件填写实际产物或核验说明。');
      result = store.completeTask({ ...base, taskId: body.taskId, evidence: body.evidence, expectedTaskVersion: body.expectedTaskVersion });
    } else if (body.action === 'save-decision') {
      if (body.decisionId && internal(body.decisionId)) throw problem('INVALID_INPUT','请从对应的设置页修改。');
      const prior = db.prepare('SELECT task_id FROM decisions WHERE project_id=? AND decision_id=?').get(projectId,body.decisionId||'');
      result = store.recordDecision({ ...base, taskId:prior?.task_id??null,decisionId: body.decisionId || 'D-USER-' + randomUUID().slice(0, 8), subject: cleanText(body.subject, '议题', 500), decision: cleanText(body.decision, '决定内容'), status: body.status, evidence: Array.isArray(body.evidence) ? body.evidence.map(e => cleanText(e, '依据', 4000)) : [] });
    } else if (body.action === 'save-settings') {
      const {handoff,...settings}=body.settings||{};
      result=store.configureProject({...base,settings});
    } else if (body.action === 'save-rules') {
      result = store.recordDecision({ ...base, decisionId: RULE_ID, subject: '本项目登记约定', decision: cleanText(body.rules, '登记约定', 16000), status: 'accepted', evidence: ['用户在本地项目看板主动保存登记约定。', String(body.reason || '更新项目协作约定')] });
    }
    return { result, state: sync() };
  }

  const sameView = revision=>!exportWarning && lastFolder===existsSync(entry.workspaceRoot) && unchanged(revision);
  return {state, sync, details, mutate, manageProject, unchanged:sameView, store, entry};
}
