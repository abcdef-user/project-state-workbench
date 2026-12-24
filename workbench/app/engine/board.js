// One projection for MCP, the desktop board and the WSL worker. No writes on read.
import { StateError } from './error.js';

export const SETTINGS_ID = 'D-PROJECT-SETTINGS';
export const RULE_ID = 'D-PROJECT-REGISTRATION-RULES';
export const internal = id => id === SETTINGS_ID || id.endsWith('REGISTRATION-RULES');
export const fail = (code, message, details) => { throw new StateError(code, message, details); };
const invalid = message => fail('INVALID_INPUT', message);
export const parse = (s, fallback = null) => { try { return JSON.parse(s); } catch { return fallback; } };
export const clean = (v, max, label, required = false) => {
  if (typeof v !== 'string' || (required && !v.trim()) || v.trim().length > max) invalid(label + '格式或长度无效');
  return v.trim();
};
const unique = (v, label, max = 10000) => {
  if (!Array.isArray(v) || v.length > max || v.some(x => typeof x !== 'string' || !x.trim()) ||
      new Set(v).size !== v.length) invalid(label + '需要有效且不重复的列表');
  return v;
};
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const weight = v => {
  if (!Number.isFinite(v) || v <= 0 || v > 100000) invalid('权重必须大于 0 且不超过 100000');
  return v;
};
export const normalizeName = v => String(v).normalize('NFKC').toLowerCase().replace(/[\s_\-·.]+/gu, '');
export function readSettings(db, projectId, initial = {}) {
  const raw = db.prepare('SELECT decision FROM decisions WHERE project_id=? AND decision_id=?').get(projectId, SETTINGS_ID);
  const saved = parse(raw?.decision, null);
  const s = { name: projectId, goal: '', description: '', taskPrefix: 'TASK-', phases: [],
    administrativeTaskIds: [], progressMode: 'count', aliases: [], handoff: {}, ...initial, ...(object(saved) ? saved : {}) };
  for (const key of ['name', 'goal', 'description', 'taskPrefix']) if (typeof s[key] !== 'string') s[key] = '';
  for (const key of ['aliases', 'administrativeTaskIds', 'phases']) if (!Array.isArray(s[key])) s[key] = [];
  s.phases = s.phases.filter(p => object(p) && typeof p.id === 'string' && Array.isArray(p.tasks));
  if (!object(s.handoff)) s.handoff = {};
  return s;
}

export function patchSettings(db, projectId, patch, actorId, initial = {}) {
  if (!object(patch)) invalid('请提供项目设置');
  const current = readSettings(db, projectId, initial);
  const s = { ...current };
  const fields = {name: 120, goal: 12000, description: 6000, taskPrefix: 25};
  for (const key of Object.keys(patch)) {
    if (Object.hasOwn(fields, key)) s[key] = clean(patch[key], fields[key], key, ['name','taskPrefix'].includes(key));
    else if (!['phases','administrativeTaskIds','progressMode','handoff','aliases'].includes(key)) invalid('未知项目字段 ' + key);
  }
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,24}$/.test(s.taskPrefix)) invalid('请用英文字母开头的任务前缀');
  if ('progressMode' in patch) {
    if (!['count','weighted','hidden'].includes(patch.progressMode)) invalid('未知进度方式');
    s.progressMode = patch.progressMode;
  }
  if ('handoff' in patch) {
    if (!object(patch.handoff)) invalid('交接信息格式无效');
    const handoff = { ...current.handoff };
    for (const k of Object.keys(patch.handoff)) {
      if (!['current','results','blockers','next'].includes(k)) invalid('未知交接字段 ' + k);
      handoff[k] = clean(patch.handoff[k], 2000, '交接说明');
    }
    s.handoff = { ...handoff, by: actorId, at: new Date().toISOString() };
  }
  if ('aliases' in patch) {
    const aliases = unique(patch.aliases,'项目别名',32).map(v=>clean(v,150,'别名',true));
    unique(aliases.map(normalizeName),'项目别名',32);
    const used = new Set(db.prepare('SELECT project_id FROM projects WHERE project_id <> ?').all(projectId)
      .flatMap(p => [p.project_id, ...readSettings(db, p.project_id).aliases]).map(normalizeName));
    if (aliases.some(a => used.has(normalizeName(a)))) fail('ALIAS_CONFLICT','此别名已被其他项目使用');
    s.aliases = aliases;
  }
  if ('phases' in patch || 'administrativeTaskIds' in patch) {
    const ids = new Set(db.prepare('SELECT task_id FROM tasks WHERE project_id=?').all(projectId).map(t=>t.task_id));
    const checkIds = a => {
      if (unique(a, '任务编号').some(id => !ids.has(id))) invalid('任务不存在，请刷新后重试');
      return a;
    };
    if ('administrativeTaskIds' in patch) s.administrativeTaskIds = checkIds(patch.administrativeTaskIds);
    if ('phases' in patch) {
      if (!Array.isArray(patch.phases) || patch.phases.length > 100) invalid('请提供最多 100 个阶段');
      const assigned = new Set(), phases = new Set();
      s.phases = patch.phases.map(p => {
        if (!object(p)) invalid('阶段格式无效');
        const id = clean(p.id, 80, '阶段编号', true), name = clean(p.name,100,'阶段名称',true);
        if (phases.has(id) || id === '__unassigned') invalid('阶段编号重复或为保留编号');
        phases.add(id);
        const old = current.phases.find(k => k.id === id);
        const tasks = checkIds(p.tasks ?? old?.tasks ?? []);
        for (const t of tasks) {
          if (assigned.has(t)) invalid('任务只能属于一个阶段');
          assigned.add(t);
        }
        return {id, name, tasks, text: clean(p.text ?? old?.text ?? '',2000,'阶段说明'), weight: weight(p.weight ?? old?.weight ?? 1)};
      });
    }
  }
  return s;
}

// Old clients read the same settings decision. A task and its classification
// share the task event and one project revision.
export function saveSettings(db, projectId, settings, {actorId, revision, eventId, createdAt}) {
  const value = JSON.stringify(settings);
  if (Buffer.byteLength(value) > 1024 * 1024) invalid('项目设置过长，请先整理阶段与任务');
  db.prepare(`INSERT INTO decisions(project_id,decision_id,task_id,subject,decision,evidence_json,status,actor_id,revision,event_id,created_at,updated_at)
    VALUES(?,?,NULL,'项目设置',?,'["由项目管理接口保存"]','accepted',?,?,?,?,?)
    ON CONFLICT(project_id,decision_id) DO UPDATE SET decision=excluded.decision, status='accepted', task_id=NULL,
    actor_id=excluded.actor_id, revision=excluded.revision, event_id=excluded.event_id, updated_at=excluded.updated_at`)
    .run(projectId, SETTINGS_ID, value, actorId, revision, eventId, createdAt, createdAt);
}

export function classify(settings, taskId, options) {
  if (Object.hasOwn(options, 'phaseId')) {
    const id = options.phaseId;
    if (id !== null && !settings.phases.some(p=>p.id===id)) invalid('阶段不存在，请先配置项目阶段');
    for (const p of settings.phases) {
      p.tasks = p.tasks.filter(t => t !== taskId);
      if (p.id === id) p.tasks.push(taskId);
    }
  }
  if (Object.hasOwn(options, 'administrative')) {
    if (typeof options.administrative !== 'boolean') invalid('辅助标记应为布尔值');
    settings.administrativeTaskIds = settings.administrativeTaskIds.filter(t=>t!==taskId);
    if (options.administrative) settings.administrativeTaskIds.push(taskId);
  }
}

export function planTask(db, projectId, taskId, options, old = {}) {
  if (!object(options)) invalid('任务设置格式无效');
  const info = { ...old };
  for (const [key, v] of Object.entries(options)) {
    switch (key) {
      case 'phaseId': case 'administrative': break;
      case 'priority':
        if (!Number.isInteger(v) || v < 1 || v > 5) invalid('优先级应为 1 到 5，5 最高');
        info.priority = v; break;
      case 'weight': info.weight = weight(v); break;
      case 'milestone': case 'review':
        if (typeof v !== 'boolean') invalid('标记应为布尔值');
        info[key] = v; break;
      case 'blockReason': info.blockReason = clean(v,1000,'阻塞说明'); break;
      case 'dependsOn': info.dependsOn = unique(v,'依赖',100); break;
      default: invalid('未知任务字段 ' + key);
    }
  }
  if (info.review && info.blockReason) invalid('请先解除阻塞，再提交验收');
  if (info.dependsOn?.length) {
    const graph = new Map(db.prepare(`SELECT t.task_id, m.options, m.visibility FROM tasks t LEFT JOIN board_items m
      ON m.project_id=t.project_id AND m.kind='task' AND m.ref=t.task_id WHERE t.project_id=?`).all(projectId)
      .map(t=>[t.task_id, {deps:parse(t.options,{})?.dependsOn || [], visibility:t.visibility}]));
    const stack = [...info.dependsOn], seen = new Set();
    while (stack.length) {
      const dep = stack.pop();
      if (dep === taskId) fail('DEPENDENCY_CYCLE','前置任务形成循环');
      if (seen.has(dep)) continue;
      seen.add(dep);
      if (!graph.has(dep) || graph.get(dep).visibility === 'trashed') fail('DEPENDENCY_MISSING','前置任务不存在或在回收站', {taskId:dep});
      stack.push(...graph.get(dep).deps);
    }
  }
  return info;
}

export function getItem(db, projectId, kind, ref) {
  const row = db.prepare('SELECT * FROM board_items WHERE project_id=? AND kind=? AND ref=?').get(projectId,kind,ref);
  return {visibility:row?.visibility || 'active', previous:row?.previous || 'active', options:parse(row?.options,{})};
}
export function putItem(db, projectId, kind, ref, {visibility, previous, options}) {
  db.prepare(`INSERT INTO board_items(project_id,kind,ref,visibility,previous,options,changed_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(project_id,kind,ref) DO UPDATE SET visibility=excluded.visibility,previous=excluded.previous,
    options=excluded.options,changed_at=excluded.changed_at`)
    .run(projectId,kind,ref,visibility,previous,JSON.stringify(options),new Date().toISOString());
}
export function assertActive(db, projectId, kind, ref) {
  if (ref == null) return;
  const {visibility} = getItem(db,projectId,kind,ref);
  if (visibility !== 'active') fail('ITEM_INACTIVE','这条记录已隐藏、归档或移至回收站，请先恢复。',{kind,ref,visibility});
}
export function assertReady(db, projectId, info, claim = false) {
  if (info.blockReason || (claim && info.review)) fail('TASK_BLOCKED',info.blockReason || '任务正在等待验收');
  const unmet = (info.dependsOn || []).filter(id =>
    db.prepare('SELECT status FROM tasks WHERE project_id=? AND task_id=?').get(projectId,id)?.status !== 'completed'
    || getItem(db,projectId,'task',id).visibility === 'trashed');
  if (unmet.length) fail('DEPENDENCY_PENDING','请先完成前置任务 ' + unmet.join('、'),{unmet});
}
export const hasBoard = db => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='board_items'").get();
export function classifyTasks(settings, tasks) {
  const index = new Map(tasks.map(t=>[t.taskId,t]));
  const admin = new Set(settings.administrativeTaskIds);
  const phases = new Map(settings.phases.flatMap(p=>p.tasks.map(id=>[id,p.id])));
  for (const t of tasks) {
    t.phaseId = phases.get(t.taskId) || null;
    t.isAdministrative = admin.has(t.taskId);
    t.unmet = t.dependsOn.filter(id => index.get(id)?.status !== 'completed' || index.get(id)?.visibility === 'trashed');
    t.flow = t.status === 'completed' ? 'completed' : (t.blockReason || t.unmet.length) ? 'blocked' : t.review ? 'review' : t.status;
  }
  return index;
}
export const defaults = { weight:1, priority:3, milestone:false, dependsOn:[], review:false, blockReason:'' };
export function taskList(db, projectId, settings, {catalog = false, legacy = false} = {}) {
  // Never load operation results, event bodies or large proof documents for a summary.
  const rows = db.prepare(`SELECT task_id, substr(goal,1,300) AS goal,status,owner_agent,updated_at,version,
      ${catalog ? '1' : "acceptance_criteria_json <> '[]'"} AS hasCriteria
      FROM tasks WHERE project_id=? ORDER BY created_at,task_id`).all(projectId);
  const meta = legacy ? [] : db.prepare("SELECT * FROM board_items WHERE project_id=? AND kind='task'").all(projectId);
  const items = new Map(meta.map(row=>[row.ref,row]));
  return classifyTasks(settings, rows.map(row=>{
    const m = items.get(row.task_id);
    return { taskId:row.task_id, goal:row.goal, status:row.status, ownerAgent:row.owner_agent, version:row.version,
      updatedAt:row.updated_at, hasCriteria:!!row.hasCriteria, visibility:m?.visibility || 'active', ...defaults, ...parse(m?.options,{}) };
  }));
}
const sum = values => values.reduce((a,b)=>a+b,0);
export function progress(settings, tasks) {
  const groups = new Map(settings.phases.map(p=>[p.id, {id:p.id, weight:p.weight || 1, tasks:[]}]));
  groups.set(null, {id:null,weight:1,tasks:[]});
  const main = tasks.filter(t=>t.visibility==='active' && !t.isAdministrative);
  for (const t of main) (groups.get(t.phaseId) || groups.get(null)).tasks.push(t);
  const mode = settings.progressMode, done = main.filter(t=>t.status==='completed').length;
  const phases = [...groups.values()].map(({id,weight,tasks})=>{
    const completed = tasks.filter(t=>t.status==='completed');
    const ratio = mode==='weighted' ? sum(completed.map(t=>t.weight))/(sum(tasks.map(t=>t.weight)) || 1)
      : completed.length/(tasks.length||1);
    return {id,weight,count:tasks.length,done:completed.length,ratio,percent:mode==='hidden'?null:Math.round(100*ratio)};
  });
  const used = phases.filter(p=>p.count);
  const fraction = mode==='weighted' ? sum(used.map(p=>p.ratio*p.weight))/(sum(used.map(p=>p.weight))||1)
    : done/(main.length||1);
  const phaseIndex = new Map(used.map((p,i)=>[p.id,i]));
  const actionable = main.filter(t=>['running','pending','review'].includes(t.flow));
  // Pending tasks in a later phase can unblock the current phase.
  const rank = {review:0,running:1,pending:2};
  const next = actionable.sort((a,b)=>rank[a.flow]-rank[b.flow] || b.priority-a.priority
    || phaseIndex.get(a.phaseId)-phaseIndex.get(b.phaseId) || Number(b.milestone)-Number(a.milestone)
    || a.updatedAt.localeCompare(b.updatedAt) || a.taskId.localeCompare(b.taskId))[0];
  const reason = next ? ({review:'等待验收',running:'正在推进',pending:'前置条件已满足'}[next.flow] + ' · 优先级 ' + next.priority)
    : done < main.length ? '剩余任务均受阻，请检查前置任务或阻塞说明' : main.length ? '当前任务已完成' : '暂无实施任务';
  return {mode, count:main.length,done,percent: mode==='hidden' || !main.length ? null : Math.round(100*fraction),
    phases, blocked:main.filter(t=>t.flow==='blocked').length, review:main.filter(t=>t.flow==='review').length,
    nextTaskId:next?.taskId || null, reason, milestones:main.filter(t=>t.milestone).map(t=>t.taskId)};
}
export function diagnose(db, projectId, settings, tasks, now = Date.now()) {
  const issues = [], seen = new Map();
  const add = (code,message,taskId=null)=>issues.push({code,message,taskId});
  // Compare each completion against later artifact changes in one linear scan.
  const changed = new Set(), completed=new Map(), versions=new Map(), touched=new Map();
  for (const row of db.prepare(`SELECT project_revision AS rev,task_id AS taskId,object_id AS id,event_type AS type
      FROM events WHERE project_id=? AND (event_type='task_completed' OR object_type='artifact') ORDER BY project_revision`).iterate(projectId)) {
    if (row.type==='task_completed') { completed.set(row.taskId,row.rev); changed.delete(row.taskId); continue; }
    if (row.type==='artifact_changed') versions.set(row.id,row.rev);
    if (row.taskId) {
      if (!touched.has(row.taskId)) touched.set(row.taskId,new Map());
      const first=touched.get(row.taskId);
      if (!first.has(row.id)) first.set(row.id,row.rev);
      if (row.type==='artifact_changed' && completed.has(row.taskId)) changed.add(row.taskId);
    }
  }
  for (const [id,rev] of completed) for(const [path,first] of touched.get(id)||[]) {
    if(first<=rev && versions.get(path)>rev) changed.add(id);
  }
  for (const t of tasks) {
    if (t.visibility!=='active') continue;
    const id = t.taskId, key = normalizeName(t.goal);
    if (key && seen.has(key)) add('duplicate','与任务 ' + seen.get(key) + ' 的标题相似，请核对',id);
    seen.set(key,id);
    if (!t.hasCriteria) add('criteria','缺少完成条件',id);
    if (!t.phaseId && !t.isAdministrative && settings.phases.length) add('unassigned','未分阶段',id);
    if (t.status==='completed') {
      if (changed.has(id)) add('changed','完成后关联文件的登记版本发生变化，请复核证据',id);
      if (t.unmet.length) add('dependency','已完成任务的前置条件发生变化',id);
      continue;
    }
    if (t.flow==='blocked') add('blocked',t.blockReason || '等待 ' + t.unmet.join('、'),id);
    const days = (now - Date.parse(t.updatedAt)) / 86400000;
    if (t.status==='running' && (!t.ownerAgent || days>=7)) add('claim',!t.ownerAgent ? '进行中但缺少负责人' : '占用超过 7 天无任务更新，请确认负责人',id);
    else if (days>=14) add('idle','至少 14 天无任务更新',id);
  }
  for (const row of db.prepare(`SELECT operation_id,task_id FROM operations
      WHERE project_id=? AND status='started' AND created_at<? ORDER BY created_at LIMIT 50`)
      .all(projectId,new Date(now - 86400000).toISOString())) {
    add('operation','操作 '+row.operation_id+' 已超过 24 小时未结束，请核对执行状态。确认停止后可到整理与回收处理。',row.task_id);
  }
  return issues;
}
export function readBoard(db, projectId, initial = {}, catalog = false) {
  const legacy = !hasBoard(db), settings = readSettings(db,projectId,initial);
  const meta = legacy ? {visibility:'active',previous:'active'} : getItem(db,projectId,'project',projectId);
  const index = taskList(db,projectId,settings,{catalog,legacy}), all = [...index.values()];
  const stats = progress(settings,all), issues = catalog ? [] : diagnose(db,projectId,settings,all);
  const first = all.filter(t=>t.visibility==='active' && !t.isAdministrative).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0];
  const exists = table => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  const recent = exists('contributions') ? db.prepare(`SELECT c.title, c.updated_at FROM contributions c WHERE c.project_id=?
    AND NOT EXISTS (SELECT 1 FROM board_items b WHERE b.project_id=c.project_id AND b.visibility<>'active'
      AND ((b.kind='contribution' AND b.ref=c.contribution_id) OR (b.kind='task' AND b.ref=c.task_id)))
    ORDER BY c.revision DESC LIMIT 1`).get(projectId) : null;
  let recentWork = settings.handoff.current || (recent && (!first || recent.updated_at>=first.updatedAt) ? recent.title : first?.goal) || '';
  if (!recentWork) {
    const fallback = (table,kind,key,title,extra='') => db.prepare(`SELECT substr(${title},1,300) AS title,revision FROM ${table} r
      WHERE r.project_id=? ${extra} ${legacy?'':`AND NOT EXISTS (SELECT 1 FROM board_items b
        WHERE b.project_id=r.project_id AND b.visibility<>'active' AND
        ((b.kind='${kind}' AND b.ref=r.${key}) OR (b.kind='task' AND b.ref=r.task_id)))`} ORDER BY revision DESC LIMIT 1`).get(projectId);
    const decision=fallback('decisions','decision','decision_id','subject',"AND decision_id<>'D-PROJECT-SETTINGS' AND decision_id NOT LIKE '%REGISTRATION-RULES'");
    const artifact=fallback('artifacts','artifact','path',"coalesce(nullif(summary,''),path)");
    recentWork=(decision && (!artifact || decision.revision>=artifact.revision) ? decision : artifact)?.title || '';
  }
  const description = settings.description || (first ? stats.count + ' 项实施任务，已完成 ' + stats.done + ' 项。' : '');
  const overview = {name:settings.name,goal:settings.goal,recentWork,description,descriptionDerived:!settings.description && !!description,
    visibility:meta.visibility,previous:meta.previous,progress:stats,handoff:settings.handoff,issueCount:issues.length};
  return {overview,settings,index,issues};
}
export function projectList(db) {
  const legacy = !hasBoard(db);
  return db.prepare('SELECT project_id,revision,updated_at FROM projects ORDER BY updated_at DESC').all().map(p=>{
    const projectId = p.project_id, s = readSettings(db,projectId);
    return {projectId,name:s.name,aliases:s.aliases,revision:p.revision,updatedAt:p.updated_at,
      visibility:legacy?'active':getItem(db,projectId,'project',projectId).visibility};
  });
}
export function duplicates(projects) {
  const groups = new Map();
  for (const p of projects) {
    if ((p.visibility || 'active')!=='active') continue;
    for (const name of [p.name, p.projectId, ...(p.aliases || [])]) {
      const k = normalizeName(name);
      if (!k) continue;
      if (!groups.has(k)) groups.set(k,new Set());
      groups.get(k).add(p.key ?? p.projectId);
    }
  }
  const found = new Map();
  for (const group of groups.values()) if (group.size > 1) {
    for (const key of group) found.set(key,[...new Set([...(found.get(key) || []),...[...group].filter(k=>k!==key)])]);
  }
  return found;
}
