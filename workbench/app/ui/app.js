/* 通用本机项目工作台。所有业务名称、阶段、编号与进度均来自当前项目状态。 */
(() => {
  'use strict';

  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const names = { blocked:'受阻',review:'待验收', pending: '待办', running: '进行中', completed: '已完成', proposed: '待讨论', accepted: '已确认', invalidated: '已撤销' };
  const types = {
    task_created: '新增任务', task_claimed: '开始任务', task_released: '退回待办', task_completed: '完成任务',
    task_updated: '修改任务', task_reopened: '重新打开任务', decision_recorded: '新增决定', decision_updated: '修改决定',
    artifact_observed: '登记文件', artifact_changed: '文件变化', operation_succeeded: '操作成功',
    operation_abandoned:'结束遗留操作',operation_failed: '操作失败', operation_started: '开始操作', settings_updated: '更新项目设置',
    project_settings_updated: '更新项目设置', settings_saved: '保存项目设置', rules_updated: '更新项目约定',
    project_created: '新建项目',project_configured:'更新项目资料',items_hide:'隐藏记录',items_archive:'归档记录',
    items_trash:'移入回收站',items_restore:'恢复记录',items_undo:'撤销整理',items_purge:'永久删除记录',
    contribution_added:'新增贡献',contribution_updated:'修订贡献',project_merged:'合并项目',merged_into:'归档来源项目',record_imported:'导入记录'
  };
  const VIEWS = ['overview', 'tasks', 'decisions', 'library', 'history', 'rules', 'settings', 'checks', 'organize'];
  const VIEW_LABELS = { library:'对话与资料', overview: '项目总览', tasks: '任务看板', decisions: '讨论与决定', history: '历史记录', rules: '登记原则', settings: '项目设置',checks:'项目检查',organize:'整理与回收' };
  const initialHash = location.hash.slice(1);
  const initialKey = new URLSearchParams(location.search).get('project');

  let data = null;
  let projects = [];
  let homeEnvironment = null;
  let homeSourceFilter = 'all';
  let sourceError = '';
  let readOnly = false;
  const viewMode = value => {
    readOnly = Boolean(value); document.body.classList.toggle('read-only',readOnly);
    for (const [selector,copy] of [
      ['.sidebar-bottom .home-only p','查看电脑上已有的项目、任务与历史。此入口只读，电脑上的新修改会自动更新。'],
      ['.page-footer > span:first-child','此入口仅供查看；电脑端的新修改会自动更新。'],
      ['#offline-banner','暂时无法连接电脑。请确认电脑开机、联网并运行工作台，再刷新页面。']
    ]) { const node=$(selector); if(node){node.dataset.localCopy ||= node.textContent;node.textContent=readOnly?copy:node.dataset.localCopy;} }
  };
  let lastProjectKey = null;
  let projectKey = initialKey || null;
  let home = !initialKey;
  let live = false;
  let homeLoading = true;
  let homeError = '';
  let view = VIEWS.includes(initialHash) ? initialHash : 'overview';
  let taskSearch = '';
  let phaseFilter = '';
  let showAdmin = false;
  let decisionFilter = 'all';
  let taskLayout = 'list';
  let historyRevision = null,historyOffset=0,historyTimer=null,decisionLimit=30;
  let dialogContext = null;
  let dialogBaseline = null;
  let rulesDirty = false;
  let settingsDirty = false;
  let rulesRevision = null;
  let settingsRevision = null;
  let settingsDraft = null;
  let toastTimer = null;
  let busy = false;
  let homeShelf='active', recordShelf='active', recordKind='task', recordSearch='', taskFlow='all';
  let threadId='',libraryQuery='',libraryKind='',libraryLimit=30;
  const categories={finding:'认识',document:'资料',result:'成果',question:'待解问题'};
  let projectUndo=[], recordUndo=null;
  const shelves={active:'当前',hidden:'已隐藏',archived:'已归档',trashed:'回收站'};
  const labels={hide:'隐藏',archive:'归档',trash:'移入回收站',restore:'恢复',purge:'永久删除',undo:'撤销上次整理'};
  const kinds={contribution:'对话贡献',task:'任务',decision:'讨论与决定',artifact:'文件登记',operation:'操作记录'};
  const handoffLabels={current:'正在做',results:'已有成果',blockers:'阻塞与风险',next:'接下来'};
  const visibility=p=>p.visibility || 'active';
  const selected=(value,option)=>value===option?' selected':'';
  const extra=(id)=>`data-id="${esc(id)}"`;

  const editable = () => Boolean(live && data && data.canEdit && !sourceError && !readOnly);
  const sourceKind = item => item?.sourceKind === 'wsl' ? 'wsl' : 'windows';
  const sourceLabel = item => item?.sourceLabel || (sourceKind(item) === 'wsl' ? 'WSL' : 'Windows');
  const sourceBadge = item => `<span class="source-badge ${sourceKind(item)}">${esc(sourceLabel(item))}</span>`;
  const disabled = () => editable() ? '' : ' disabled';
  const settings = () => data?.settings || {};
  const phases = () => Array.isArray(settings().phases) ? settings().phases : [];
  const internalIds = () => new Set(Array.isArray(data?.internalDecisionIds) ? data.internalDecisionIds : []);
  const isAdmin = task => Boolean(task?.isAdministrative);
  const implementation = () => (data?.tasks || []).filter(task => !isAdmin(task));
  const publicDecisions = () => (data?.decisions || []).filter(decision => !internalIds().has(decision.decisionId));
  const currentKey = () => data?.projectKey || projectKey;
  const projectName = () => settings().name || data?.project?.name || '未命名项目';
  const projectGoal = () => settings().goal || data?.project?.goal || '';
  const projectDescription = () => settings().description || data?.project?.description || '';
  const taskPrefix = () => settings().taskPrefix || 'TASK-';
  const time = value => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '—';
  const lines = value => String(value || '').split(/\r?\n/).map(item => item.trim()).filter(Boolean);
  const short = (value, size = 110) => {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    return text.length > size ? text.slice(0, size) + '…' : text;
  };
  const ownerName = task => task?.ownerAgent === 'user' ? '我' : task?.ownerAgent || '未领取';
  const phaseOf = task => phases().find(item => Array.isArray(item.tasks) && item.tasks.includes(task?.taskId)) || null;
  const phaseName = task => phaseOf(task)?.name || '未分阶段';
  const pill = (status, label) => `<span class="pill ${status === 'running' || status === 'proposed' ? 'amber' : status === 'completed' || status === 'accepted' ? 'green' : status === 'invalidated' ? 'gray' : ''}">${esc(label || names[status] || status)}</span>`;
  const button = (label, action, extra = '', cls = '') => `<button class="button ${cls}" type="button" data-action="${action}" ${extra}>${label}</button>`;
  const field = (label, input, note = '') => `<label class="field"><span>${esc(label)}</span>${input.replace(/^<(textarea|input|select)\b/, '<$1 aria-label="' + esc(label) + '"')}${note ? `<small>${esc(note)}</small>` : ''}</label>`;
  const emptyState = (title, text, actions = '') => `<div class="empty"><strong>${esc(title)}</strong><p>${esc(text)}</p>${actions ? `<div class="empty-actions">${actions}</div>` : ''}</div>`;

  function toast(message, error = false) {
    clearTimeout(toastTimer);
    const node = $('#toast');
    node.textContent = message;
    node.className = 'toast' + (error ? ' error' : '');
    node.hidden = false;
    toastTimer = setTimeout(() => { node.hidden = true; }, error ? 8000 : 3600);
  }

  function formError(message) {
    if ($('#editor').open) {
      const node = $('#editor-error');
      node.textContent = message;
      node.hidden = false;
      node.scrollIntoView({ block: 'nearest' });
    } else {
      const node = $('#settings-error');
      if (node) {
        node.textContent = message;
        node.hidden = false;
      } else {
        toast(message, true);
      }
    }
  }

  function connection() {
    const connectionNode = $('#connection');
    connectionNode.className = 'connection' + (live ? ' live' : '');
    connectionNode.innerHTML = `<b></b>${live ? (readOnly?'只读查看 · 已连接':'已连接本机状态') : '电脑暂未连接'}`;
    const revisionNode = $('#revision');
    revisionNode.hidden = home || !data;
    revisionNode.textContent = data ? `第 ${data.revision ?? '—'} 版` : '';
    $('#offline-banner').hidden = live;
    $('#export-banner').hidden = !data?.exportWarning && !sourceError;
    $('#export-banner').textContent = sourceError || data?.exportWarning || '';
    $('#last-updated').textContent = data?.readAt ? `读取于 ${time(data.readAt)} · 北京时间` : (live ? '本机服务已就绪' : '');
    $('#nav-task-count').textContent = data ? implementation().filter(task => task.status !== 'completed').length : '—';
  }

  function updateUrl() {
    const url = new URL(location.href);
    if (home) {
      url.searchParams.delete('project');
      url.hash = '';
    } else if (projectKey) {
      url.searchParams.set('project', projectKey);
      url.hash = view;
    }
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }

  async function requestJson(path, options = {}) {
    try {
      const response = await fetch(path, { cache: 'no-store', ...options });
      let payload = null;
      try { payload = await response.json(); } catch { payload = null; }
      if (!response.ok) {
        const error = new Error(payload?.error || `请求失败（${response.status}）`);
        error.httpStatus = response.status;
        error.code = payload?.code;
        throw error;
      }
      live = true;
      return payload;
    } catch (error) {
      if (error.httpStatus) throw error;
      live = false;
      connection();
      throw new Error('无法连接本机服务，不能保存或打开项目。已填写的内容仍保留，请确认工作台仍在运行后重试。');
    }
  }

  function projectRequest(body) {
    return requestJson('/api/project', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Project-Board': '1' },
      body: JSON.stringify(body)
    });
  }

  function stateRequest(key, revision) {
    return requestJson(`/api/state?project=${encodeURIComponent(key)}${Number.isSafeInteger(revision)?'&revision='+revision:''}`);
  }

  function setBusy(value) {
    busy = value;
    document.body.classList.toggle('is-busy', value);
    $$('#editor-actions button, .settings-actions button, .rules-actions button, .home-actions button').forEach(node => {
      if (value) node.setAttribute('aria-busy', 'true');
      else node.removeAttribute('aria-busy');
    });
  }

  function syncChrome() {
    document.body.classList.toggle('home-mode', home);
    const activeView = home ? null : view;
    $$('.nav-item[data-view]').forEach(node => {
      const active = node.dataset.view === activeView;
      node.classList.toggle('active', active);
      if (active) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    });
    const homeNav = $('.nav-home');
    homeNav?.classList.toggle('active', home);
    if (home) homeNav?.setAttribute('aria-current', 'page');
    else homeNav?.removeAttribute('aria-current');

    $('#breadcrumb-current').textContent = home ? '工作台' : VIEW_LABELS[view] || '项目总览';
    const crumbProject = $('#breadcrumb-project');
    const crumbSep = $('#breadcrumb-sep-project');
    crumbProject.hidden = home || !data;
    crumbSep.hidden = home || !data;
    crumbProject.textContent = data ? projectName() : '';
    $('#switch-project').hidden = home;
    $('#revision').hidden = home || !data;

    if (data) {
      $('#sidebar-project-name').textContent = projectName();
      $('#sidebar-project-desc').textContent = short(projectDescription() || projectGoal() || '暂无项目简介', 64);
      const pathNode = $('#sidebar-project-path');
      pathNode.textContent = data.project?.workspaceRoot || '';
      pathNode.title = data.project?.workspaceRoot || '';
      let sourceNode = $('#sidebar-project-source');
      if (!sourceNode) { sourceNode = document.createElement('div'); sourceNode.id = 'sidebar-project-source'; pathNode.before(sourceNode); }
      sourceNode.innerHTML = sourceBadge(data.project) + (sourceError ? '<small>来源暂未连接</small>' : '');
    }
    connection();
  }

  function normalizeEnvironment(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const strings = values => [...new Set((Array.isArray(values) ? values : []).map(value => String(value || '').trim()).filter(Boolean))];
    const storageRoots = strings(raw.storageRoots);
    const warnings = strings(raw.warnings);
    const emptyWorkspaces = (Array.isArray(raw.emptyWorkspaces) ? raw.emptyWorkspaces : [])
      .filter(item => item && typeof item === 'object')
      .map(item => ({ name: String(item.name || '').trim(), workspaceRoot: String(item.workspaceRoot || '').trim() }))
      .filter(item => item.name || item.workspaceRoot);
    const count = Number(raw.workspaceCount);
    return {
      scope: String(raw.scope || ''),
      storageRoots,
      dataDirectory: String(raw.dataDirectory || '').trim(),
      workbenchDirectory: String(raw.workbenchDirectory || '').trim(),
      workspaceCount: Number.isFinite(count) && count >= 0 ? Math.floor(count) : null,
      emptyWorkspaces,
      warnings,
      sources: Array.isArray(raw.sources) ? raw.sources : [{id:'windows',label:'Windows',kind:'windows',available:true,storageRoot:storageRoots[0],dataDirectory:raw.dataDirectory}]
    };
  }

  const optionsFor = shelf => shelf==='active' ? ['hide','archive','trash'] : shelf==='trashed' ? ['restore','purge'] : ['restore','trash'];
  function shelfTabs(scope,current,list) {
    return `<div class="shelf-tabs" role="group" aria-label="状态分类">${Object.entries(shelves).map(([id,name])=>
      `<button type="button" data-action="${scope}-shelf" data-id="${id}" aria-pressed="${current===id}">${name}<b>${list.filter(p=>visibility(p)===id).length}</b></button>`).join('')}</div>`;
  }
  function bulkActions(scope,shelf,undo) {
    return `<label class="bulk-all"><input type="checkbox" data-select-all="${scope}"> 全选</label>
      <span class="selection-count" aria-live="polite">已选 0 项</span>
      ${optionsFor(shelf).map(op=>button(labels[op],scope+'-batch',extra(op)+' disabled','compact quiet '+(op==='purge'||op==='trash'?'warn':''))).join('')}
      ${undo?button('撤销上次整理',scope+'-batch',extra('undo'),'compact text-button'):''}`;
  }
  function syncSelection(scope) {
    const nodes=$$(`[data-${scope}-select]:not(:disabled)`);
    const count=nodes.filter(n=>n.checked).length;
    const all=$(`[data-select-all="${scope}"]`);
    if (!all) return;
    all.disabled=!nodes.length;
    all.checked=count>0 && count===nodes.length;
    all.indeterminate=count>0 && count<nodes.length;
    $('.selection-count').textContent='已选 '+count+' 项';
    $$(`[data-action="${scope}-batch"]:not([data-id="undo"])`).forEach(b=>b.disabled=!count);
  }
  function projectMenu(key) {
    const p=projects.find(p=>p.key===key);
    if (!p || readOnly) return;
    const peers=projects.filter(t=>t.sourceId===p.sourceId && t.workspaceRoot===p.workspaceRoot && t.key!==key && visibility(t)==='active' && !t.missing);
    openDialog('项目整理',p.name,`
      <p class="note-box">${esc(p.projectId)} · ${shelves[visibility(p)]}<br>${esc(p.workspaceRoot)}</p>
      <p>隐藏或归档后，项目可从首页对应分类中恢复。移入回收站不会删除原文件。</p>
      ${p.canRebind?`<details class="merge-controls" ${p.missing?'open':''}><summary>重新关联项目文件夹</summary>
        ${field('新文件夹的完整路径','<input id="rebind-path" autocomplete="off">','文件夹移动后，使用同一来源中的新位置。')}
        ${button('预览关联','rebind-preview','','quiet compact')}</details>`:''}
      ${!p.missing && peers.length && visibility(p)==='active'?`<div class="merge-controls">
        ${field('合并到当前项目',`<select id="merge-source"><option value="">选择同一工作区的来源项目</option>${peers.map(t=>`<option value="${esc(t.key)}">${esc(t.name)} · ${esc(t.projectId)}</option>`).join('')}</select>`)}
        ${button('预览合并','merge-preview','','quiet compact')}</div>`:''}`,
      button('取消','close-editor','','quiet')+optionsFor(visibility(p)).map(op=>button(labels[op],'project-single',extra(op),'quiet '+(['trash','purge'].includes(op)?'warn':''))).join(''),{mode:'project',target:p});
  }
  async function previewRebind() {
    const target=dialogContext.target,workspaceRoot=$('#rebind-path').value.trim();
    if(!workspaceRoot)return formError('请输入已存在的完整目录。');
    const {result:r}=await projectRequest({action:'rebind-preview',projectKey:target.key,workspaceRoot});
    openDialog('重新关联工作区','核对 '+r.projects.length+' 个项目',
      `<p class="note-box">原位置<br>${esc(r.previousRoot)}<br>新位置<br>${esc(r.rootPath)}</p>
       <p>此工作区的所有项目将共同使用新目录。数据库和原始文件保持原位。绝对路径引用需自行核对，已打开的对话请重新连接。</p>
       <ul class="review-items">${r.projects.map(t=>`<li>${esc(t.name)} · ${esc(t.projectId)}</li>`).join('')}</ul>`+
       field('输入项目编号确认 · '+target.projectId,'<input id="rebind-confirm" autocomplete="off">'),
       button('取消','close-editor','','quiet')+button('确认关联','rebind-commit','','primary'),{mode:'rebind',target,preview:r});
  }
  async function commitRebind() {
    if(busy || readOnly)return;
    const {target,preview:r}=dialogContext,confirmation=$('#rebind-confirm').value.trim();
    if(confirmation!==target.projectId)return formError('请输入正确的项目编号。');
    setBusy(true);
    try {
      await projectRequest({action:'rebind',projectKey:target.key,confirmation,workspaceRoot:r.rootPath,projects:r.projects,previousRoot:r.previousRoot});
      $('#editor').close();projectUndo=[];await loadProjects({silent:true});toast('已重新关联工作区');
    } catch(e){formError(e.message);}finally{setBusy(false);}
  }
  async function previewMerge() {
    const target=dialogContext.target, sourceKey=$('#merge-source').value;
    if (!sourceKey) return formError('请先选择来源项目');
    const {result:r}=await projectRequest({action:'merge-preview',projectKey:target.key,sourceKey,expectedRevision:target.revision});
    const blocked=r.conflicts.length || r.blockers?.length;
    openDialog('合并预览',r.sourceName+' → '+r.targetName,`
      <div class="note-box">保留目标项目的设置和交接。来源项目将归档，原始历史可在归档中查阅。合并不会移动文件，导入的记录无法一键拆分。</div>
      <p>导入 ${r.tasks} 项任务、${r.contributions||0} 条贡献、${r.decisions} 条决定、${r.operations} 条操作和 ${r.artifacts} 条文件登记。跳过 ${r.identicalFiles} 条相同文件。</p>
      ${r.renamed.length?`<details><summary>自动调整 ${r.renamed.length} 个重复编号</summary>${r.renamed.map(x=>`<p>${esc(x.from)} → ${esc(x.to)}</p>`).join('')}</details>`:''}
      ${(r.blockers||[]).map(b=>`<p class="warn">${esc(b.message)} ${esc(b.ids?.join('、')||'')}</p>`).join('')}
      ${r.conflicts.length?`<p class="warn">文件版本冲突，请核对后重新预览。</p>${r.conflicts.map(x=>`<p>${esc(x)}</p>`).join('')}`:''}
      ${blocked?'':field('输入来源编号确认合并 · '+r.sourceId,'<input id="merge-confirm" autocomplete="off">')}`,
      button('取消','close-editor','','quiet')+(blocked?'':button('合并并归档来源','merge-commit','','primary')),
      {mode:'merge',target,sourceKey,preview:r});
  }
  async function commitMerge() {
    if (busy || readOnly) return;
    const {target,sourceKey,preview:r}=dialogContext;
    const confirmation=$('#merge-confirm').value.trim();
    if (confirmation!==r.sourceId) return formError('请输入正确的来源项目编号');
    setBusy(true);
    try {
      await projectRequest({action:'merge',projectKey:target.key,sourceKey,confirmation,expectedRevision:r.expectedRevision,sourceRevision:r.sourceRevision});
      $('#editor').close();projectUndo=[];await loadProjects({silent:true});toast('已合并并归档来源项目');
    } catch(e) {formError(e.message);} finally {setBusy(false);}
  }
  function askManage(scope,op,items) {
    if (readOnly || !items.length || busy) return;
    if (items.length>200) return toast('每次最多整理 200 项，请缩小选择范围。',true);
    const isProject=scope==='project', purge=op==='purge';
    const names=items.map(v=>isProject?v.name+' · '+v.projectId:v.id);
    const code=isProject?items.map(v=>v.projectId).join(' / '):data.projectId;
    const text=purge?'永久删除不能撤销。任务关联的贡献、决定、操作和文件登记会一起清除。原文件、历史备份和已导出的文件仍保留。':
      op==='trash'?'可从回收站恢复。任务关联记录会随任务一起收起，原文件保持不变。':
      op==='restore'?'所选记录将回到当前列表。':op==='undo'?'撤销最近一次整理，恢复到之前的分类。':'记录会移出当前列表，可在对应分类中恢复。';
    openDialog(isProject?'整理项目':'整理记录',labels[op]+' · '+items.length+' 项',
      `<div class="note-box">${text}</div><ul class="review-items">${names.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>
       ${isProject && items.length>1?'<p>各项目独立保存。未成功的项目会单独列出。</p>':''}
       ${purge?field('输入项目编号确认 · '+code,'<input id="purge-code" autocomplete="off">'):''}`,
      button('取消','close-editor','','quiet')+button('确认'+labels[op],'manage-confirm','','primary '+(purge?'danger':'')),
      {mode:'manage',scope,op,items,code});
  }
  async function applyManage() {
    if (busy || readOnly) return;
    const {scope,op,items,code,key,revision}=dialogContext;
    if (op==='purge' && $('#purge-code').value.trim()!==code) return formError('项目编号不一致，请核对');
    if (scope==='record') {
      return performChange({action:'manage-items',operation:op,items,expectedRevision:revision,confirmation:op==='purge'?code:undefined},
        {key,onSuccess(reply){recordUndo=reply.result.undo && {items:reply.result.undo,revision:reply.state.revision};}});
    }
    setBusy(true);
    const undo=[],errors=[];
    try {
      for (const p of items) {
        try {
          const {result}=await projectRequest({action:'manage-project',projectKey:p.key,operation:op,
            expectedRevision:p.revision,previous:p.previous,confirmation:op==='purge'?p.projectId:undefined});
          if (result.undo) undo.push({...p,revision:result.revision,previous:result.undo[0].previous});
        } catch(e) {errors.push(p.name+' · '+e.message);}
      }
      projectUndo=op==='undo'?[]:undo;
      $('#editor').close();
      await loadProjects({silent:true});
      if (errors.length>0) openDialog('项目整理','已处理 '+(items.length-errors.length)+' 项，以下项目未更改',
        errors.map(e=>`<p class="note-box">${esc(e)}</p>`).join(''),button('知道了','close-editor','','primary'));
      else toast('已'+labels[op]+' '+items.length+' 个项目');
    } finally { setBusy(false); }
  }
  function records() {
    const active={
      contribution:()=>(data.contributions||[]).map(c=>({id:c.contributionId,title:c.title})),
      task:()=>data.tasks.map(t=>({id:t.taskId,title:t.goal})),
      decision:()=>publicDecisions().map(d=>({id:d.decisionId,title:d.subject})),
      artifact:()=>data.artifacts.map(a=>({id:a.path,title:a.summary || a.path})),
      operation:()=>data.operations.map(o=>({id:o.operationId,title:o.tool+' · '+o.target,started:o.status==='started'}))
    };
    return [...active[recordKind]().map(i=>({...i,kind:recordKind,visibility:'active'})), ...(data.inactive||[]).filter(i=>i.kind===recordKind)];
  }
  function organizePage() {
    return heading('PROJECT / 09','整理与回收','对当前项目中的记录进行整理。任务与关联记录一同收起，恢复任务后可继续管理。')+
      `<section class="panel work-panel">
        <div class="record-tools"><select id="record-kind" aria-label="记录类型">${Object.entries(kinds).map(([k,label])=>`<option value="${k}"${selected(recordKind,k)}>${label}</option>`).join('')}</select>
        <input id="record-search" type="search" aria-label="筛选记录" value="${esc(recordSearch)}" placeholder="搜索编号、名称或路径"></div>
        ${shelfTabs('record',recordShelf,records())}
        ${editable()?`<div class="organize-bar">${bulkActions('record',recordShelf,recordUndo?.revision===data.revision)}</div>`:''}
        <div id="record-list"></div></section>`;
  }
  function renderRecords() {
    const rows=records().filter(i=>i.visibility===recordShelf && (i.title+' '+i.id).toLowerCase().includes(recordSearch.trim().toLowerCase()));
    $('#record-list').innerHTML=rows.length?rows.map(i=>`<label class="review-row">
      ${editable()&&!i.started?`<input type="checkbox" data-record-select="${esc(i.id)}" aria-label="选择 ${esc(i.id)}">`:''}
      <span><strong>${esc(short(i.title,180))}</strong><small>${esc(i.id)}</small></span>
      ${i.started?(editable()?`<button type="button" class="text-link" data-action="abandon-operation" ${extra(i.id)}>核对进行中操作 ↗</button>`:'进行中'):''}
      ${i.kind==='task'&&recordShelf==='active'?`<button type="button" class="text-link" data-action="edit-task" ${extra(i.id)}>查看 ↗</button>`:''}
      </label>`).join(''):emptyState('没有符合条件的记录','切换记录类型或分类，也可以清空搜索。');
    syncSelection('record');
  }
  const threadTitle=t=>t.conversationTitle || '对话 '+t.conversationId.slice(0,12);
  const optionsHtml=(list,selectedId)=>list.map(([key,name])=>`<option value="${esc(key)}"${selected(selectedId,key)}>${esc(name)}</option>`).join('');
  const threadOptions=selectedId=>optionsHtml((data.conversations||[]).map(t=>[t.conversationId,threadTitle(t)+' · '+(t.count??t.items.length)+' 条']),selectedId);
  function libraryPanel() {
    const items=data.contributions||[],threads=data.conversations||[];
    return `<section class="panel work-panel library-preview"><div class="section-header"><h2>对话与资料</h2>
      ${button('查看全部 ↗','goto-library','','compact quiet')}</div>
      <p class="muted">${threads.length} 个对话 · ${data.contributionCount??items.length} 条贡献 · ${data.artifactCount??data.artifacts?.length??0} 份文件登记</p>
      ${items.slice(0,3).map(c=>`<button class="fact" type="button" data-action="edit-contribution" ${extra(c.contributionId)}>
        <span class="fact-label">${esc(categories[c.category])}</span><span>${esc(c.title)}</span></button>`).join('')||
        `<p class="muted">${(data.artifactCount||data.artifacts?.length)?'已有文件可在资料页检索。':'记录这次讨论的认识、成果和待解问题，附上原文位置。'}</p>`}
    </section>`;
  }
  function libraryPage() {
    return heading('LIBRARY / 04','对话与资料','按对话查看参与过的工作，或直接搜索标题、摘要、任务编号和原文位置。',
      editable()?button('＋ 记录贡献','new-contribution','','primary'):'')+
      `<section class="panel work-panel">
      <div class="library-tools">
        <select id="library-thread" aria-label="选择对话"><option value="">全部对话与手动登记</option>${threadOptions(threadId)}</select>
        <select id="library-kind" aria-label="资料类型"><option value="">所有类型</option>
          ${optionsHtml(Object.entries({...categories,artifact:'文件登记',decision:'讨论与决定',task:'任务',operation:'操作记录',project:'项目资料'}),libraryKind)}</select>
        <input id="library-search" aria-label="搜索资料" type="search" placeholder="搜索内容或原文位置" value="${esc(libraryQuery)}">
      </div><div id="library-list"></div></section>`;
  }
  function refLink(ref) {
    const web=/^https?:\/\//i.test(ref);
    return `<div class="library-ref">${web?`<a href="${esc(ref)}" rel="noopener noreferrer" target="_blank">${esc(ref)} ↗</a>`:`<code>${esc(ref)}</code>`}
      ${button('复制','copy-ref',extra(ref),'text-button compact')}</div>`;
  }
  function renderLibrary() {
    const q=libraryQuery.trim().toLowerCase(),list=[],links=new Map();
    for (const t of data.conversations||[]) {
      if (threadId && t.conversationId!==threadId) continue;
      for (const i of t.items) {
        const key=i.kind+'|'+i.id;
        if(!links.has(key))links.set(key,[]);
        links.get(key).push(threadTitle(t));
      }
    }
    function add(kind,id,title,body,date,action='',refs=[],category=kind,taskId='',decisionId='') {
      const threads=links.get(kind+'|'+id)||[];
      if (threadId && !threads.length || libraryKind && libraryKind!==category) return;
      if (q && ![title,body,id,taskId,decisionId,...refs,...threads].some(v=>String(v||'').toLowerCase().includes(q))) return;
      list.push({kind,id,title,body,date,action,refs,category,taskId,decisionId,threads});
    }
    for(const c of data.contributions||[])add('contribution',c.contributionId,c.title,c.summary,c.updatedAt,'edit-contribution',c.refs,c.category,c.taskId,c.decisionId);
    for(const a of data.artifacts||[])add('artifact',a.path,a.path.split(/[\\/]/).at(-1),a.summary,a.observed_at,'',[a.path],'artifact',a.task_id);
    for(const d of publicDecisions())add('decision',d.decisionId,d.subject,(names[d.status]||d.status)+' · '+d.decision,d.updatedAt,'edit-decision',[],'decision',d.taskId);
    for(const t of data.tasks)add('task',t.taskId,t.goal,t.taskId+' · '+names[t.flow||t.status],t.updatedAt,'edit-task');
    if (threadId||q||libraryKind==='operation')for(const o of data.operations)
      add('operation',o.operationId,o.target,o.tool+' · '+o.status,o.createdAt,'',[],'operation',o.taskId);
    if(links.has('project|D-PROJECT-SETTINGS'))add('project','D-PROJECT-SETTINGS','项目资料与交接',settings().handoff?.current || projectGoal(),settings().handoff?.at || data.updatedAt,'goto-settings');
    list.sort((a,b)=>String(b.date).localeCompare(String(a.date)));
    const selectedThread=(data.conversations||[]).find(t=>t.conversationId===threadId);
    $('#library-list').innerHTML=`<div class="library-summary">${esc(selectedThread?threadTitle(selectedThread)+' · '+time(selectedThread.updatedAt):'项目资料')} · ${list.length} 条</div>`+
      (list.slice(0,libraryLimit).map(i=>`<article class="library-entry">
        <div class="section-header"><span class="eyebrow">${esc(categories[i.category]||kinds[i.kind]||'项目')} · ${esc(time(i.date))}</span>
        ${i.action?button('查看 ↗',i.action,extra(i.id),'compact quiet'):''}</div>
        <h3>${esc(i.title)}</h3><p>${esc(i.action?short(i.body,360):i.body)}</p>
        ${i.refs.map(refLink).join('')}
        <div class="library-byline">${i.taskId&&data.tasks.some(t=>t.taskId===i.taskId)?button(esc(i.taskId),'edit-task',extra(i.taskId),'compact quiet'):''}
        ${i.decisionId&&publicDecisions().some(d=>d.decisionId===i.decisionId)?button('关联决定 ↗','edit-decision',extra(i.decisionId),'compact quiet'):''}
        ${i.threads.length?`<small>参与对话 · ${esc(i.threads.join('、'))}</small>`:''}</div></article>`).join('')||
        emptyState('还没有匹配的资料','你可以调整筛选条件，或先记录一份资料。'))+
      (list.length>libraryLimit?button('继续查看','more-library','','compact quiet'):'');
  }
  function editContribution(id) {
    const item=id?(data.contributions||[]).find(c=>c.contributionId===id):null;
    if(id&&!item)return toast('此条贡献已变更，请刷新',true);
    const locked=disabled();
    const body=field('类型',`<select id="contrib-category"${locked}>${optionsHtml(Object.entries(categories),item?.category||'finding')}</select>`)+
      field('标题',`<input id="contrib-title" maxlength="200" value="${esc(item?.title)}"${locked}>`)+
      field('摘要',`<textarea id="contrib-summary" maxlength="6000" placeholder="留下重要认识、依据或尚未解决的问题"${locked}>${esc(item?.summary)}</textarea>`)+
      field('原文位置（选填）',`<textarea id="contrib-refs" placeholder="每行一个工作区路径或网址"${locked}>${esc(item?.refs.join('\n'))}</textarea>`,'只保存引用，原文仍在原处。')+
      (item?.refs.map(refLink).join('')||'')+
      field('来源对话（选填）',`<select id="contrib-thread"${locked}><option value="">手动登记</option>${threadOptions(item?item.conversationId:threadId)}</select>`)+
      field('关联任务（选填）',`<select id="contrib-task"${item?' disabled':locked}><option value="">项目级贡献</option>${optionsHtml(data.tasks.map(t=>[t.taskId,t.taskId+' · '+short(t.goal,60)]),item?.taskId)}</select>`)+
      field('关联决定（选填）',`<select id="contrib-decision"${locked}><option value="">无关联决定</option>${optionsHtml(publicDecisions().map(d=>[d.decisionId,(d.taskId?d.taskId+' · ':'')+short(d.subject,60)]),item?.decisionId)}</select>`,'可关联项目级决定或同一任务下的决定。');
    openDialog('对话与资料',item?'查看贡献':'记录贡献',body,
      (item&&editable()?button('移入回收站','trash-contribution','','quiet'):'')+button('关闭','close-editor','','quiet')+
      (editable()?button('保存贡献','save-contribution','','primary'):''),{mode:'contribution',item,revision:data.revision});
  }
  function saveContribution() {
    const title=$('#contrib-title').value.trim(),summary=$('#contrib-summary').value.trim();
    if(!title||!summary)return formError('请填写标题和摘要。');
    return performChange({action:'save-contribution',expectedRevision:dialogContext.revision,contributionId:dialogContext.item?.contributionId,
      category:$('#contrib-category').value,title,summary,refs:lines($('#contrib-refs').value),
      taskId:$('#contrib-task').value||null,decisionId:$('#contrib-decision').value||null,conversationId:$('#contrib-thread').value||null});
  }
  function handoffPanel() {
    const h=settings().handoff||{};
    const body=Object.entries(handoffLabels).filter(([k])=>h[k]).map(([k,label])=>`<dt>${label}</dt><dd>${esc(h[k])}</dd>`).join('');
    return `<section class="panel work-panel"><div class="section-header"><h2>工作交接</h2>
      ${editable()?button('更新交接','edit-handoff','','compact quiet'):''}</div>
      ${body?`<dl class="handoff">${body}</dl><small>${esc(h.by)} · ${esc(time(h.at))}</small>`:'<p class="muted">记录成果、风险与下一步，让接手的人快速了解近况。</p>'}</section>`;
  }
  function editHandoff() {
    const h=settings().handoff||{};
    openDialog('跨对话共享','更新交接',Object.entries(handoffLabels).map(([k,label])=>
      field(label,`<textarea id="handoff-${k}" maxlength="2000">${esc(h[k]||'')}</textarea>`)).join(''),
      button('取消','close-editor','','quiet')+button('保存交接','save-handoff','','primary'),{mode:'handoff'});
  }
  function taskOverview(tasks) {
    const sorted=tasks.slice().sort((a,b)=>Number(b.taskId===data.overview?.progress?.nextTaskId)-Number(a.taskId===data.overview?.progress?.nextTaskId)
      || Number(a.status==='completed')-Number(b.status==='completed') || b.priority-a.priority);
    if (!tasks.length) return (data.tasks||[]).length?`<section class="panel work-panel">当前只有辅助任务。${button('查看辅助任务','see-admin','','text-button')}</section>`:'';
    return `<section class="panel work-panel"><div class="section-header"><h2>任务总览</h2>
      <button type="button" class="text-link" data-action="goto-tasks">全部 ${tasks.length} 项 ↗</button></div>
      ${sorted.slice(0,6).map(t=>`<button type="button" class="review-row" data-action="edit-task" ${extra(t.taskId)}>
        <span><strong>${t.milestone?'◆ ':''}${esc(short(t.goal,96))}</strong><small>${esc(t.taskId)} · ${esc(phaseName(t))} · P${t.priority||3}</small></span>
        ${pill(t.flow||t.status)}</button>`).join('')}</section>`;
  }
  function checksPage() {
    const issues=data.issues||[],project=projects.find(p=>p.key===currentKey());
    const similar=projects.filter(p=>project?.similar?.includes(p.key));
    const linked=data.tasks.filter(t=>t.milestone || t.dependsOn?.length);
    const line=(t)=>`<button type="button" class="review-row" data-action="edit-task" ${extra(t.taskId)}>
      <span><strong>${t.milestone?'◆ ':''}${esc(t.goal)}</strong>
      <small>${esc(t.taskId)} · ${t.dependsOn?.length?'前置 '+esc(t.dependsOn.join('、')):'无前置任务'}</small>
      ${t.unmet?.length?`<small class="warn">等待 ${esc(t.unmet.join('、'))}</small>`:''}</span>${pill(t.flow||t.status)}</button>`;
    return heading('PROJECT / 07','项目检查','按登记信息检查缺漏、阻塞与交付后的文件变化。提醒不会自动更改进度。',button('整理与回收','open-organize','','quiet'))+
      `<section class="panel work-panel"><div class="section-header"><h2>待核对 · ${issues.length}</h2>${button('项目设置','goto-settings','','compact quiet')}</div>
      ${issues.map(i=>`<button type="button" class="review-row" data-action="${i.taskId?'edit-task':'goto-settings'}" ${extra(i.taskId)}>
      <span><strong>${esc(i.message)}</strong><small>${esc(i.taskId||'项目资料')}</small></span><span>查看 ↗</span></button>`).join('')||'<p>目前没有发现缺漏。</p>'}
      ${similar.length?`<h3>疑似重名 · 请在首页核对</h3>${similar.map(p=>`<p>${esc(p.name)} · ${esc(p.workspaceRoot)}</p>`).join('')}`:''}</section>
      <section class="panel work-panel"><div class="section-header"><h2>里程碑与依赖</h2><span>◆ 里程碑</span></div>
      ${linked.map(line).join('')||'<p>可在任务详情中指定前置任务或勾选里程碑。</p>'}</section>`;
  }

  function homeProjectCard(project, index) {
    const total = Number(project.taskCount) || 0;
    const done = Number(project.completedCount) || 0;
    const percent = project.percent ?? (total ? Math.round(done/total*100) : 0);
    const showPercent = total>0 && project.progressMode!=='hidden';
    const missing = Boolean(project.missing);
    const unavailable = Boolean(project.sourceUnavailable);
    const isLast = project.key === lastProjectKey;
    return `<article class="home-project-card${missing ? ' is-missing' : ''}" data-project="${esc(project.key)}">
      <div class="home-card-top">
        ${readOnly || (missing && !project.hasDatabase) || unavailable ? `<span class="home-card-index">${String(index+1).padStart(2,'0')}</span>` :
          `<label class="choice-box" title="选择项目"><input type="checkbox" data-project-select="${esc(project.key)}" aria-label="选择项目 ${esc(project.name)}"></label>`}
        <div class="home-card-title">
          <span class="eyebrow">${isLast ? '上次打开 / LAST' : 'SHARED PROJECT'}</span>
          <h3>${esc(project.name || '未命名项目')}</h3>
        </div>
        ${missing ? '<span class="pill gray">文件夹不可用</span>' : isLast ? '<span class="pill">上次打开</span>' : ''}
      </div>
      <p class="home-card-desc">${esc(project.description || (readOnly?'暂无项目简介。':'可以从一份资料、一次讨论或一项任务开始。'))}</p>
      <div class="home-path" title="${esc(project.workspaceRoot || '')}">${esc(project.workspaceRoot || '路径未知')}</div>
      <div class="source-row">${sourceBadge(project)}${project.similar?.length?'<span class="flag">疑似重名</span>':''}${project.blocked?`<span class="flag">${project.blocked} 项受阻</span>`:''}${project.review?`<span class="flag">${project.review} 项待验收</span>`:''}${unavailable ? '<span class="source-warning">来源暂未连接 · 上次记录</span>' : ''}</div>
      <div class="home-card-stats">
        <span><b>${total}</b> 项任务</span>
        <span><b>${done}</b> 项完成</span>
        <span>${showPercent ? total ? `${percent}%` : '探索中' : total?'不显示比例':'探索中'}</span>
      </div>
      <div class="home-progress" ${showPercent?'':'hidden'} aria-hidden="true"><span style="width:${percent}%"></span></div>
      <div class="home-card-actions">
        ${readOnly||(missing&&!project.hasDatabase)||unavailable?'':button('整理','project-menu',extra(project.key),'quiet compact')}
        ${missing&&!project.hasDatabase ? '<span class="compact-note">请恢复记录库后再打开</span>' : button(missing?'只读查看':'打开项目', 'switch-project', `data-id="${esc(project.key)}"${unavailable ? ' disabled' : ''}`, 'primary compact')}
        ${missing ? '' : button('打开文件夹', 'open-folder-home', `data-id="${esc(project.key)}"${unavailable ? ' disabled' : ''}`, 'quiet compact')}
      </div>
    </article>`;
  }

  function renderHome() {
    syncChrome();
    const allProjects = Array.isArray(projects) ? projects : [];
    const shelfProjects=allProjects.filter(p=>visibility(p)===homeShelf);
    const visibleProjects = shelfProjects.filter(p => homeSourceFilter === 'all' || sourceKind(p) === homeSourceFilter)
      .sort((a,b)=>(b.updatedAt||'').localeCompare(a.updatedAt||''));
    const last = allProjects.find(project => project.key === lastProjectKey && visibility(project)==='active') || null;
    const environment = homeEnvironment;
    const storageRoots = environment?.storageRoots || [];
    const primaryStorageRoot = storageRoots[0] || environment?.dataDirectory || '';
    const dataDirectory = environment?.dataDirectory || '';
    const workbenchDirectory = environment?.workbenchDirectory || '';
    const emptyWorkspaces = environment?.emptyWorkspaces || [];
    const emptyCount = emptyWorkspaces.length;
    const workspaceCount = environment?.workspaceCount;
    const warnings = environment?.warnings || [];
    const warningPanel = warnings.length ? `<section class="home-warning" role="alert"><div class="home-warning-mark" aria-hidden="true">!</div><div><strong>环境提示</strong><ul>${warnings.map(warning => `<li>${esc(warning)}</li>`).join('')}</ul></div></section>` : '';
    const workspaceSummary = workspaceCount === null || typeof workspaceCount === 'undefined'
      ? '项目来自共享状态汇总'
      : `扫描到 ${workspaceCount} 个工作区${emptyCount ? `，其中 ${emptyCount} 个尚未建立项目` : ''}`;
    let cardArea = '';
    if (homeLoading && !allProjects.length) {
      cardArea = '<div class="home-loading"><span class="spinner" aria-hidden="true"></span><strong>正在读取全域项目…</strong><p>项目列表来自本机共享状态，不会访问网络。</p></div>';
    } else if (homeError && !allProjects.length) {
      cardArea = `<div class="home-empty error-empty"><span class="home-empty-mark">!</span><h3>暂时无法读取项目列表</h3><p>${esc(homeError)}</p><div class="empty-actions">${button('重新读取', 'reload-projects', '', 'primary')}${button('打开项目文件夹', 'open-existing-folder', '', 'quiet')}</div></div>`;
    } else if (!allProjects.length) {
      cardArea = `<div class="home-empty"><span class="home-empty-mark">＋</span><h3>共享状态里还没有项目</h3><p>${emptyCount ? `已扫描到 ${emptyCount} 个工作区尚未建立项目。` : ''}打开项目文件夹读取已有项目，或在空文件夹里新建一个项目。</p><div class="empty-actions">${button('打开项目文件夹', 'open-existing-folder', '', 'primary')}${button('新建项目', 'new-project', '', 'quiet')}</div></div>`;
    } else {
      cardArea = visibleProjects.length ? `<div class="home-project-grid">${visibleProjects.map(homeProjectCard).join('')}</div>` : emptyState('这里没有项目','切换项目分类或来源查看其他项目。');
    }
    const pendingWorkspaces = allProjects.length && emptyCount
      ? `<div class="home-pending-note"><span aria-hidden="true"></span><p>另有 ${emptyCount} 个工作区尚未建立项目，因此不会显示为空项目。</p></div>`
      : '';

    $('#content').innerHTML = `<div class="home-shell">
      <section class="home-hero">
        <div class="home-hero-copy">
          <div class="eyebrow">GLOBAL WORKBENCH / 本机全域</div>
          <h1>项目工作台</h1>
          <p>查看各工作区的项目进度、交接与待验收任务。</p>
          <div class="home-actions">
            ${button('打开项目文件夹', 'open-existing-folder', '', 'primary')}
            ${button('新建项目', 'new-project', '', 'quiet')}
            ${button('输入文件夹路径', 'enter-folder-path', '', 'text-button')}
            ${last && !last.missing && !last.sourceUnavailable ? button('继续上次项目', 'switch-project', `data-id="${esc(last.key)}"`, 'text-button') : ''}
          </div>
          <div class="home-footnote"><span>共享状态自动汇总</span><span>项目数据留在本机</span><span>可从回收站恢复</span></div>
        </div>
        <div class="home-orbit" aria-hidden="true">
          <span class="orbit-ring ring-one"></span>
          <span class="orbit-ring ring-two"></span>
          <span class="orbit-core"><b>${allProjects.length}</b><small>个项目</small></span>
          <span class="orbit-node node-one"></span>
          <span class="orbit-node node-two"></span>
          <span class="orbit-label label-one">全域汇总</span>
          <span class="orbit-label label-two">共享状态</span>
          <span class="orbit-label label-three">可追溯</span>
        </div>
      </section>
      ${warningPanel}
      <section class="home-recent">
        <div class="section-header home-section-head">
          <div><div class="eyebrow">ALL PROJECTS / 全域项目</div><h2>${shelves[homeShelf]}项目</h2><p class="home-section-copy">${readOnly?'选择项目查看进度和交接。':'勾选项目可批量整理。移入回收站会保留工作文件。'}</p></div>
          <span>显示 ${visibleProjects.length} / 共 ${allProjects.length} 个项目</span>
        </div>
        ${shelfTabs('project',homeShelf,allProjects)}
        <div class="source-filters" role="group" aria-label="项目来源筛选">${[['all','全部'],['windows','Windows'],['wsl','WSL']].map(([kind,label])=>button(`${label} <small>${kind==='all'?shelfProjects.length:shelfProjects.filter(p=>sourceKind(p)===kind).length}</small>`, 'filter-source', `data-id="${kind}" aria-pressed="${homeSourceFilter===kind}"`, homeSourceFilter===kind?'primary compact':'quiet compact')).join('')}</div>
        ${!readOnly?`<div class="organize-bar" id="project-bar">${bulkActions('project',homeShelf,projectUndo.length>0)}</div>`:''}
        ${homeShelf==='active'?pendingWorkspaces:''}
        ${cardArea}
      </section>
      <section class="home-environment">
        <div class="section-header home-section-head">
          <div><div class="eyebrow">LOCAL PATHS / 本机位置</div><h2>数据与程序位置</h2><p class="home-section-copy">${esc(workspaceSummary)}</p></div>
        </div>
        <div class="home-env-grid">
          ${(environment?.sources || []).map(source=>`<article class="home-env-card">
            <div class="home-env-head"><div><span>${source.kind==='wsl'?'WSL':'WINDOWS'} / SHARED STATE</span><h3>${esc(source.label)}</h3></div><span class="pill ${source.available?'green':'amber'}">${source.available?'已连接':'暂未连接'}</span></div>
            <p class="home-env-help">${Number(source.projectCount)||0} 个项目 · ${Number(source.workspaceCount)||0} 个工作区${source.distribution?' · '+esc(source.distribution):''}</p>
            ${source.error?`<p class="source-warning">${esc(source.error)}</p>`:''}
            <div class="home-env-path"><span>共享状态目录</span><code>${esc(source.storageRoot || '未提供')}</code></div>
            ${source.dataDirectory?`<div class="home-env-path"><span>入口登记与连接记录</span><code>${esc(source.dataDirectory)}</code></div>`:''}
            <div class="home-env-actions">${button('打开共享状态目录','open-state-folder',`data-id="${esc(source.id)}"${source.available?'':' disabled'}`,'quiet compact')}</div>
          </article>`).join('')}
          <article class="home-env-card">
            <div class="home-env-head"><div><span>WORKBENCH</span><h3>工作台程序</h3></div><b>02</b></div>
            <div class="home-env-path"><span>程序目录</span><code>${esc(workbenchDirectory || '服务未提供目录信息')}</code></div>
            <p class="home-env-help">程序与共享状态分开保存；项目数据不会被写进程序目录。</p>
            <div class="home-env-actions">${button('打开工作台目录', 'open-program-folder', workbenchDirectory ? '' : 'disabled', 'quiet compact')}</div>
          </article>
        </div>
      </section>
    </div>`;
  }

  async function loadProjects(options = {silent:false}) {
    const silent = Boolean(options.silent);
    if (!silent) {
      homeLoading = true;
      homeError = '';
      if (home) renderHome();
    }
    try {
      const reply = await requestJson('/api/projects');
      viewMode(reply.readOnly);
      projects = Array.isArray(reply.projects) ? reply.projects : [];
      homeEnvironment = normalizeEnvironment(reply.environment);
      lastProjectKey = reply.lastProjectKey || null;
      homeError = '';
      live = true;
    } catch (error) {
      homeError = error.message;
      live = false;
    } finally {
      homeLoading = false;
      if (home) {renderHome();syncSelection('project');}
      connection();
    }
  }

  function receiveState(state, key, options = {}) {
    if (!state) return;
    const fresh = Boolean(options.fresh);
    if (fresh && $('#editor').open) $('#editor').close();
    data = state;
    viewMode(state.readOnly);
    sourceError = '';
    projectKey = state.projectKey || key || projectKey;
    home = false;
    live = true;
    if (fresh && options.resetView) view = 'overview';
    if (!VIEWS.includes(view)) view = 'overview';
    if (fresh) {
      threadId='';libraryQuery='';libraryKind='';libraryLimit=30;
      recordUndo=null; recordShelf='active';recordKind='task';recordSearch='';taskFlow='all';
      taskSearch = '';
      phaseFilter = '';
      homeShelf="active";
      showAdmin = false;
      decisionFilter = 'all';
      taskLayout = 'list';
      historyRevision = null;historyOffset=0;decisionLimit=30;
      rulesDirty = false;
      settingsDirty = false;
      settingsDraft = null;
      rulesRevision = data.revision;
      settingsRevision = data.revision;
    } else {
      if (!rulesDirty) rulesRevision = data.revision;
      if (!settingsDirty) settingsRevision = data.revision;
    }
    updateUrl();
    render();
    if (fresh) window.scrollTo({top:0,behavior:'instant'});
  }

  function currentDialogSnapshot() {
    return $$('#editor-body input, #editor-body textarea, #editor-body select').map((node, index) => {
      const value = node.type === 'checkbox' || node.type === 'radio' ? (node.checked ? '1' : '0') : node.value;
      return `${index}:${value}`;
    }).join('\u0001');
  }

  function editorHasPotentialChanges() {
    if (!$('#editor').open || !dialogContext || dialogBaseline === null) return false;
    return currentDialogSnapshot() !== dialogBaseline;
  }

  function confirmLeave(message = '当前有尚未保存的修改。离开后这些输入会丢失，继续吗？') {
    if (!rulesDirty && !settingsDirty && !editorHasPotentialChanges()) return true;
    return window.confirm(message);
  }

  function resetUnsaved() {
    rulesDirty = false;
    settingsDirty = false;
    settingsDraft = null;
    if ($('#editor').open) $('#editor').close();
  }

  function goHome() {
    if (home) {
      renderHome();
      return;
    }
    if (!confirmLeave()) return;
    resetUnsaved();
    home = true;
    data = null;
    projectKey = null;
    view = 'overview';
    historyRevision = null;
    updateUrl();
    renderHome();
    window.scrollTo({top:0,behavior:'instant'});
    loadProjects({ silent: Boolean(projects.length) });
  }

  async function switchToProject(key) {
    if (!key || busy) return;
    if (!home && !confirmLeave('切换项目会离开当前工作区，尚未保存的输入会丢失。继续吗？')) return;
    setBusy(true);
    try {
      const reply = readOnly ? {ok:true,state:await stateRequest(key),projectKey:key} : await projectRequest({ action: 'switch', key });
      if (!reply?.ok || !reply.state) throw new Error(reply?.error || '没有读到这个项目');
      receiveState(reply.state, reply.projectKey || key, { fresh: true, resetView: true });
      toast(`已打开「${projectName()}」`);
    } catch (error) {
      toast(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  async function openFolder(pathKey = currentKey()) {
    if (!pathKey || busy) return;
    setBusy(true);
    try {
      const reply = await projectRequest({ action: 'open-folder', projectKey: pathKey });
      if (!reply?.ok) throw new Error(reply?.error || '无法打开项目文件夹');
      toast('已在文件管理器中打开项目文件夹');
    } catch (error) {
      toast(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  async function openEnvironmentFolder(action, sourceId) {
    if (busy) return;
    const label = action === 'open-state-folder' ? '共享状态目录' : '工作台程序目录';
    setBusy(true);
    try {
      const reply = await projectRequest({ action, ...(action === 'open-state-folder' && sourceId ? {sourceId} : {}) });
      if (!reply?.ok) throw new Error(reply?.error || `无法打开${label}`);
      toast(`已在文件管理器中打开${label}`);
    } catch (error) {
      toast(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  async function pickFolder(intent) {
    if (busy) return;
    setBusy(true);
    toast('请在本机文件夹选择窗口中选择项目目录');
    try {
      const reply = await projectRequest({ action: 'pick-folder' });
      if (reply?.canceled) {
        toast('已取消选择');
        return;
      }
      if (!reply?.workspaceRoot) throw new Error('没有取得所选文件夹路径');
      await probeFolder(reply.workspaceRoot, intent);
    } catch (error) {
      toast(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  async function probeFolder(workspaceRoot, intent) {
    const reply = await projectRequest({ action: 'open', workspaceRoot });
    if (reply?.needsProjectChoice) {
      showProjectChoice(reply, workspaceRoot, intent);
      return;
    }
    if (reply?.needsCreation) {
      showCreateProject(reply.workspaceRoot || workspaceRoot, reply.suggestedName || '', intent);
      return;
    }
    if (reply?.ok && reply.state) {
      if (intent === 'new') {
        showExistingFolder(reply, workspaceRoot);
        return;
      }
      receiveState(reply.state, reply.projectKey, { fresh: true, resetView: true });
      toast(`已打开「${projectName()}」`);
      return;
    }
    throw new Error(reply?.error || '无法确认这个文件夹中的项目');
  }

  function showProjectChoice(reply, workspaceRoot, intent) {
    const choices = Array.isArray(reply.projects) ? reply.projects : [];
    openDialog('选择项目 / PROJECT', '请选择要打开的项目', `
      <div class="note-box">工作台只打开你选中的项目。已收起的项目可以在首页恢复。</div>
      <div class="path-inline" title="${esc(workspaceRoot)}">${esc(workspaceRoot)}</div>
      <div class="choice-list">${choices.map((item, index) => `<button class="choice-row" type="button" data-action="choose-project" data-id="${index}"><span><strong>${esc(item.name || '未命名项目')}</strong><small>${esc(item.projectId || '')} · ${({active:'活跃',hidden:'已隐藏',trashed:'回收站',archived:'已归档'})[item.visibility] || '活跃'}</small></span><span aria-hidden="true">↗</span></button>`).join('')}</div>
      ${intent === 'new' ? '<p class="compact-note">这是已有项目。新建项目不能覆盖它；请改用其他空文件夹。</p>' : ''}
    `, button('换个文件夹', 'pick-other', '', 'quiet push-left') + button('取消', 'close-editor', '', 'quiet'), { mode: 'project-choice', workspaceRoot, choices, intent });
  }

  function showCreateProject(workspaceRoot, suggestedName, intent) {
    const fallback = String(workspaceRoot || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '新项目';
    openDialog('新建项目 / CREATE', '在这个文件夹建立项目', `
      <div class="note-box">这里还没有项目。项目名称可以与文件夹名称不同；之后仍可在“项目设置”中修改。</div>
      <div class="path-inline" title="${esc(workspaceRoot)}">${esc(workspaceRoot)}</div>
      ${field('项目名称', `<input id="new-project-name" value="${esc(suggestedName || fallback)}" autocomplete="off">`, '会显示在项目首页与侧栏。')}
      ${field('项目编号',`<input id="new-project-id" value="${esc(fallback)}" maxlength="150">`,'插件按编号定位项目。已永久清除的编号请勿重复使用。')}
      ${field('项目简介（选填）','<input id="new-project-description" placeholder="项目范围与交付物">')}
      ${field('项目目标（选填）', `<textarea id="new-project-goal" placeholder="这个项目最终要解决什么？"></textarea>`, '目标可以稍后在项目设置中补充。')}
      <p class="compact-note">${intent === 'new' ? '确认后会建立独立项目记录，并在项目目录生成可读导出。' : '如果只是打开已有项目，请重新选择对应文件夹。'}</p>
    `, button('换个文件夹', 'pick-other', '', 'quiet push-left') + button('取消', 'close-editor', '', 'quiet') + button('创建项目', 'create-project', '', 'primary'), { mode: 'create-project', workspaceRoot, intent });
  }

  function showExistingFolder(reply, workspaceRoot) {
    openDialog('已有项目 / EXISTING', '这个文件夹里已经有项目', `
      <div class="note-box">为避免覆盖已有数据，新建流程不会写入这个文件夹。你可以直接打开其中的项目，或换一个空文件夹。</div>
      <div class="path-inline" title="${esc(workspaceRoot)}">${esc(workspaceRoot)}</div>
      <div class="choice-list"><div class="choice-row static"><span><strong>${esc(reply?.state?.project?.name || reply?.state?.settings?.name || '已有项目')}</strong><small>${esc(workspaceRoot)}</small></span></div></div>
    `, button('换个文件夹', 'pick-other', '', 'quiet push-left') + button('取消', 'close-editor', '', 'quiet') + button('打开已有项目', 'open-existing-reply', '', 'primary'), { mode: 'existing-project', workspaceRoot, intent: 'open', reply });
  }

  async function chooseProject(index) {
    const context = dialogContext;
    const choice = context?.choices?.[Number(index)];
    if (!choice) return;
    setBusy(true);
    try {
      const reply = await projectRequest({ action: 'open', workspaceRoot: context.workspaceRoot, projectId: choice.projectId });
      if (reply?.needsCreation) {
        showCreateProject(reply.workspaceRoot || context.workspaceRoot, reply.suggestedName || '', context.intent);
        return;
      }
      if (!reply?.ok || !reply.state) throw new Error(reply?.error || '无法打开所选项目');
      receiveState(reply.state, reply.projectKey, { fresh: true, resetView: true });
      toast(`已打开「${projectName()}」`);
    } catch (error) {
      formError(error.message);
      toast(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  async function createProject() {
    const context = dialogContext;
    if (!context?.workspaceRoot) return;
    const name = $('#new-project-name')?.value.trim() || '';
    const goal = $('#new-project-goal')?.value.trim() || '';
    if (!name) {
      formError('请填写项目名称。');
      $('#new-project-name')?.focus();
      return;
    }
    setBusy(true);
    try {
      const reply = await projectRequest({ action: 'create', workspaceRoot: context.workspaceRoot, name, goal,projectId:$('#new-project-id').value.trim(),description:$('#new-project-description').value.trim() });
      if (!reply?.ok || !reply.state) throw new Error(reply?.error || '新建项目失败');
      receiveState(reply.state, reply.projectKey, { fresh: true, resetView: true });
      toast(`已新建并打开「${projectName()}」`);
    } catch (error) {
      formError(error.message);
      toast(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  function openDialog(kicker, name, body, actions, context = {}) {
    dialogContext = { ...context, key: currentKey(), revision: data?.revision ?? null };
    $('#editor-kicker').textContent = kicker;
    $('#editor-title').textContent = name;
    $('#editor-body').innerHTML = body;
    $('#editor-body').scrollTop=0;
    $('#editor-actions').innerHTML = actions;
    $('#editor-error').hidden = true;
    $('#editor-error').textContent = '';
    dialogBaseline = currentDialogSnapshot();
    if (!$('#editor').open) $('#editor').showModal();
  }

  async function performChange(body, options = {}) {
    const key = options.key || currentKey();
    if (!editable()) {
      formError('本机服务未连接或当前项目只读，不能保存修改。');
      return null;
    }
    if (!key) {
      formError('没有识别到当前项目，不能写入。请先打开一个项目。');
      return null;
    }
    if (busy) return null;
    setBusy(true);
    const settingsError = $('#settings-error');
    if (settingsError) settingsError.hidden = true;
    $('#editor-error').hidden = true;
    try {
      const reply = await requestJson('/api/change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Project-Board': '1' },
        body: JSON.stringify({ ...body, projectKey: key })
      });
      if (!reply?.ok) throw new Error(reply?.error || '保存失败');
      if (reply.state?.projectKey && reply.state.projectKey !== key) throw new Error('返回的项目与当前页面不一致，已停止写入。');
      if (options.onSuccess) options.onSuccess(reply);
      receiveState(reply.state, key, { fresh: false });
      if (options.close !== false) $('#editor').close();
      toast(reply.state?.exportWarning || `已保存 · 第 ${reply.state?.revision} 版`, Boolean(reply.state?.exportWarning));
      return reply;
    } catch (error) {
      formError(error.message);
      toast(error.message, true);
      return null;
    } finally {
      setBusy(false);
    }
  }

  function heading(eyebrow, name, description, action = '') {
    return `<div class="page-heading"><div><div class="eyebrow">${esc(eyebrow)}</div><h1>${esc(name)}</h1><p class="subtle">${esc(description)}</p></div>${action}</div>`;
  }

  function summary(event) {
    const payload = event?.payload || {};
    if (event.type.startsWith('contribution_')) return payload.title || '更新了资料';
    if (event.type==='project_configured') return '更新了项目资料和协作设置';
    if (event.type === 'task_created') return payload.goal || '新增了一项任务';
    if (event.type === 'task_updated') return (payload.reason ? payload.reason + ' · ' : '') + (payload.after?.goal || '调整了任务说明与完成条件');
    if (event.type === 'task_reopened' || event.type === 'task_released') return payload.reason || '任务回到待办';
    if (event.type === 'task_claimed') return '承接者：' + (payload.ownerAgent === 'user' ? '我' : payload.ownerAgent || '未注明');
    if (event.type === 'task_completed') return `已登记 ${payload.evidence?.length || 0} 项完成依据`;
    if (event.type.startsWith('decision_')) return `${payload.subject || '讨论议题'} · ${names[payload.status] || payload.status || ''}`;
    if (event.type.startsWith('artifact_')) return payload.summary || '已观察文件版本';
    if (event.type.startsWith('operation_')) return payload.target?.split(/[\\/]/).pop() || event.objectId;
    if (event.type === 'project_created') return payload.name || payload.projectName || '建立了本机项目';
    if (event.type.includes('settings')) return payload.summary || '项目资料、阶段或任务归属已更新';
    if (event.type.includes('rules')) return '项目协作约定已更新';
    return event.objectId || '项目状态发生变化';
  }

  function overview() {
    const tasks = implementation();
    const done = tasks.filter(task => task.status === 'completed').length;
    const stats=data.overview?.progress || {};
    const hidden=stats.mode==='hidden'||!tasks.length;
    const percent = stats.percent ?? (tasks.length ? Math.round(done/tasks.length*100):0);
    const counts = {
      pending: tasks.filter(task => (task.flow||task.status) === 'pending').length,
      running: tasks.filter(task => (task.flow||task.status) === 'running').length,
      completed: done
    };
    const unassigned=tasks.filter(t=>!phaseOf(t));
    const phaseList = [...phases(),...(unassigned.length?[{id:'__unassigned',name:'未分阶段',text:'可直接打开任务指定阶段。',tasks:unassigned.map(t=>t.taskId)}]:[])];
    const currentPhase = phases().find(item => {
      const list = tasks.filter(task => Array.isArray(item.tasks) && item.tasks.includes(task.taskId));
      return list.some(task => task.status !== 'completed');
    }) || null;
    const nextTask = data.overview ? tasks.find(t=>t.taskId===stats.nextTaskId) :
      tasks.find(task=>task.status==='running') || tasks.find(task=>task.status==='pending');
    const publicList = publicDecisions();
    const proposed = publicList.filter(item => item.status === 'proposed');
    const accepted = publicList.filter(item => item.status === 'accepted');
    const goal = projectGoal();
    const description = projectDescription();
    const recent = (data.events || []).slice(0, 4);

    const phaseSection = phases().length ? `<section class="overview-phases">
      <div class="section-header"><h2>项目阶段</h2><span>${phases().length} 个阶段 · 点击查看任务</span></div>
      <div class="phase-grid">${phaseList.map((item, index) => {
        const list = tasks.filter(task => Array.isArray(item.tasks) && item.tasks.includes(task.taskId));
        const count = list.filter(task => task.status === 'completed').length;
        const phasePercent = stats.phases?.find(s=>s.id===(item.id==='__unassigned'?null:item.id))?.percent ?? (list.length ? Math.round(count/list.length*100):0);
        return `<button class="phase-card${item === currentPhase ? ' current' : ''}" type="button" data-action="phase" data-id="${esc(item.id)}">
          <div class="number">${item.id==='__unassigned'?'待整理':esc(item.id || String(index + 1).padStart(2, '0'))}${item === currentPhase ? '<b>当前推进</b>' : ''}</div>
          <h3>${esc(item.name || '未命名阶段')}</h3>
          <p>${esc(item.text || '没有填写阶段说明。')}</p>
          <div class="phase-track" ${hidden?'hidden':''}><span style="width:${phasePercent}%"></span></div>
          <div class="bottom"><span>${list.length ? `${count} / ${list.length} 项完成` : '未关联任务'}</span><span aria-hidden="true">↗</span></div>
        </button>`;
      }).join('')}</div>
    </section>` : `<section class="overview-phases">
      <div class="section-header"><h2>项目阶段</h2><span>可选配置</span></div>
      <div class="panel settings-empty"><span class="empty-symbol" aria-hidden="true">—</span><div><h3>还没有设置阶段</h3><p>阶段不是必填项。你可以直接管理任务，也可以按自己的项目方法在设置中增加阶段。</p></div>${button('配置阶段', 'goto-settings', '', 'quiet compact')}</div>
    </section>`;

    return heading('PROJECT / 01', '项目总览', description || '从真实目标、任务与讨论进入当前项目。所有数字均由本机共享状态计算。', button('查看全部任务 ↗', 'goto-tasks', '', 'quiet')) + `
    <div class="hero">
      <section class="project-card">
        <div class="project-top"><span class="eyebrow">${goal?'PROJECT OBJECTIVE / 项目目标':'RECENT / 近期工作'}</span>${currentPhase ? pill('running', currentPhase.name) : ''}</div>
        <h2 class="goal-copy">${esc(goal || data.overview?.recentWork || data.contributions?.[0]?.title || publicList.at(-1)?.subject || '从一次讨论或一份资料开始')}</h2>
        <p>${esc(short(settings().description || settings().handoff?.results || data.contributions?.[0]?.summary || (goal?'查看已有资料、决定和下一步。':'随着讨论深入，可以随时补充目标与计划。'),220))}</p>
        <div class="project-meta"><span>${phases().length} 个阶段</span><span>${tasks.length} 项实施任务</span><span>${proposed.length} 项议题待讨论</span></div>
        <div class="focus-actions">${button('对话与资料 ↗','goto-library','','compact quiet')}${editable()?button('记录贡献','new-contribution','','compact quiet'):''}</div>
      </section>
      <section class="progress-card${hidden?' count-only':''}">
        <div class="progress-top"><span class="eyebrow">${stats.mode==='weighted'?'加权进度':hidden?'任务数量':'实施任务'} / PROGRESS</span><span class="progress-percent">${hidden?'':percent+'%'}</span></div>
        <div class="progress-main">
          <div class="progress-ring" style="--pct:${percent}"><div><strong>${done}</strong><small> / ${tasks.length}</small><span>已完成</span></div></div>
          <div class="progress-breakdown"><span><i></i>待办<b>${counts.pending}</b></span><span><i></i>进行中<b>${counts.running}</b></span><span><i></i>已完成<b>${counts.completed}</b></span></div>
        </div>
        <div class="flow-counts"><span>受阻 ${stats.blocked||0}</span><span>待验收 ${stats.review||0}</span><span>里程碑 ${stats.milestones?.length||0}</span></div>
        ${tasks.length ? '' : `<div class="progress-empty">还没有实施任务。${button('新增第一项任务', 'new-task', disabled(), 'compact text-button')}</div>`}
      </section>
    </div>
    <div class="overview-layout">
      <div>
        ${libraryPanel()}
        ${tasks.length?taskOverview(tasks):''}
        ${phases().length?phaseSection:''}
        ${handoffPanel()}
        <section class="recent-section">
          <div class="section-header"><h2>最近变化</h2><button class="text-link" type="button" data-action="goto-history">全部历史 ↗</button></div>
          ${recent.length ? `<div class="panel recent-panel">${recent.map(event => `<div class="recent-row"><span class="recent-dot"></span><span>${esc(types[event.type] || event.type)}<span class="muted">${esc(short(summary(event), 95))}</span></span><span class="date">${esc(time(event.createdAt))}</span></div>`).join('')}</div>` : '<div class="panel recent-panel"><div class="recent-row"><span class="recent-dot"></span><span>还没有历史记录。<span class="muted">第一次保存后，这里会出现可追溯的变化。</span></span><span class="date">—</span></div></div>'}
        </section>
      </div>
      <aside class="overview-side">
        <button class="panel check-link" type="button" data-view="checks"><strong>项目检查 · ${data.issues?.length || 0}</strong><span>${esc(data.issues?.[0]?.message || '暂无待核对项')} ↗</span></button>
        <section class="panel next-panel">
          <div class="panel-kicker">NEXT / 下一步<span>${esc(stats.reason || '按当前状态')}</span></div>
          ${nextTask ? `<button class="next-task" type="button" data-action="edit-task" data-id="${esc(nextTask.taskId)}"><span class="task-id">${esc(nextTask.taskId)} · ${esc(phaseName(nextTask))}</span><strong>${esc(short(nextTask.goal, 96))}</strong><small><span>${nextTask.acceptanceCriteria?.length || 0} 条完成条件</span><span>打开任务 ↗</span></small></button>` : `<div class="panel-empty-copy"><p>${esc(stats.reason||'暂无可执行任务。')}</p>${button('新增任务 ＋', 'new-task', disabled(), 'compact quiet')}</div>`}
        </section>
        <section class="panel focus-panel">
          <div class="panel-kicker">DISCUSS / 待讨论<span>${proposed.length} 项</span></div>
          ${proposed.length ? proposed.slice(0, 3).map(item => `<div class="focus-topic"><h3>${esc(item.subject)}</h3><p>${esc(short(item.decision, 90))}</p><button class="text-link" type="button" data-action="edit-decision" data-id="${esc(item.decisionId)}">查看 / 继续讨论 ↗</button></div>`).join('') : `<div class="panel-empty-copy"><span class="pill gray">还没有待讨论议题</span><p>建议与结论分开记录，确认前不会进入共同方向。</p>${button('记录一个新议题 ＋', 'new-decision', disabled(), 'compact quiet')}</div>`}
        </section>
        <section class="panel facts">
          <div class="section-header"><h2>已确认方向</h2><span>${accepted.length} 项</span></div>
          ${accepted.length ? accepted.slice(0, 4).map(item => `<button class="fact" type="button" data-action="edit-decision" data-id="${esc(item.decisionId)}"><span class="fact-label">CONFIRMED</span><span>${esc(item.subject)}</span></button>`).join('') : '<p class="facts-empty">还没有已确认的方向。待讨论议题只有在你确认并填写依据后，才会出现在这里。</p>'}
        </section>
      </aside>
    </div>`;
  }

  function nextTaskId() {
    const prefix = taskPrefix();
    const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matcher = new RegExp('^' + escapeRegExp(prefix) + '(\\d+)$', 'i');
    const numbers = (data.tasks || []).map(task => matcher.exec(task.taskId)).filter(Boolean).map(match => Number(match[1]));
    let number = Math.max(0, ...numbers) + 1;
    let candidate = prefix + String(number).padStart(2, '0');
    const used = new Set(data.reservedTaskIds || data.tasks.map(task=>task.taskId));
    while (used.has(candidate)) {
      number += 1;
      candidate = prefix + String(number).padStart(2, '0');
    }
    return candidate;
  }

  function tasksPage() {
    const total = implementation().length;
    if (phaseFilter && !phases().some(item => item.id === phaseFilter) && phaseFilter !== '__unassigned') phaseFilter = '';
    const phaseOptions= phases().map(item => `<option value="${esc(item.id)}" ${phaseFilter === item.id ? 'selected' : ''}>${esc(item.name || item.id)}</option>`).join('');
    return heading('WORK / 02', '任务看板', '点开任务即可查看、修改或推进。完成条件与依据会随任务一起保留，辅助任务不进入实施进度。', button('＋ 新增任务', 'new-task', disabled(), 'primary')) + `
    <div class="toolbar">
      <input class="search" id="task-search" aria-label="搜索任务" placeholder="搜索任务、编号或内容…" value="${esc(taskSearch)}">
      <select id="task-flow" aria-label="筛选任务状态">${[['all','全部状态'],['blocked','受阻'],['review','待验收'],['milestone','里程碑'],['pending','待办'],['running','进行中'],['completed','已完成']].map(([v,l])=>`<option value="${v}"${selected(taskFlow,v)}>${l}</option>`).join('')}</select>
      <select id="phase-filter" aria-label="筛选阶段"><option value="">全部阶段</option>${phaseOptions}${phases().length ? `<option value="__unassigned" ${phaseFilter === '__unassigned' ? 'selected' : ''}>未分阶段</option>` : ''}</select>
      <div class="tabs">${[['list', '任务列表'], ['board', '状态看板']].map(([key, label]) => `<button type="button" data-action="task-layout" data-id="${key}" class="${taskLayout === key ? 'active' : ''}">${label}</button>`).join('')}</div>
      <label class="summary-count"><input id="show-admin" type="checkbox" ${showAdmin ? 'checked' : ''}> 显示辅助任务</label>
      <span class="toolbar-note" id="task-result-count">共 ${total} 项实施任务</span>
    </div>
    <div id="task-columns"></div>`;
  }

  function filteredTasks() {
    let tasks = [...(data.tasks || [])];
    if (!showAdmin) tasks = tasks.filter(task => !isAdmin(task));
    if (taskFlow!=='all') tasks=tasks.filter(t=>taskFlow==='milestone'?t.milestone:(t.flow||t.status)===taskFlow);
    if (phaseFilter === '__unassigned') tasks = tasks.filter(task => !phaseOf(task));
    else if (phaseFilter) tasks = tasks.filter(task => phaseOf(task)?.id === phaseFilter);
    const query = taskSearch.trim().toLowerCase();
    if (query) {
      tasks = tasks.filter(task => [task.taskId, task.goal, (task.acceptanceCriteria || []).join(' '), phaseName(task)]
        .join(' ').toLowerCase().includes(query));
    }
    return tasks;
  }

  function columns() {
    const container = $('#task-columns');
    if (!container || !data) return;
    const tasks = filteredTasks();
    const countNode = $('#task-result-count');
    if (countNode) countNode.textContent = `显示 ${tasks.length} 项${showAdmin ? '（含辅助）' : ''}`;
    if (!tasks.length) {
      const allEmpty = (data.tasks || []).length === 0;
      container.innerHTML = emptyState(
        allEmpty ? '这个项目还没有任务' : '没有匹配的任务',
        allEmpty ? '直接从第一项要做的事情开始。完成条件稍后也可以补充。' : '可以调整搜索词、阶段筛选，或显示辅助任务。',
        allEmpty ? button('＋ 新增第一项任务', 'new-task', disabled(), 'primary') : button('清除筛选', 'clear-task-filters', '', 'quiet')
      );
      return;
    }
    if (taskLayout === 'list') {
      container.innerHTML = `<div class="task-list">${tasks.map(task => `<button class="task-row task-${esc(task.status)}" type="button" data-action="edit-task" data-id="${esc(task.taskId)}" title="${esc(task.goal)}">
        <span class="task-id">${esc(task.taskId)}</span>
        <span class="task-main"><strong>${task.milestone?'◆ ':''}${esc(task.goal)}</strong><small>${esc(phaseName(task))} · 优先级 ${task.priority||3}${task.unmet?.length?' · 等待 '+esc(task.unmet.join('、')):''}${isAdmin(task) ? ' · <span class="task-admin">辅助任务</span>' : ''}</small></span>
        <span class="task-cond"><b>${task.acceptanceCriteria?.length || 0}</b> 条条件</span>
        <span class="task-owner">${esc(ownerName(task))}</span>
        <span class="task-status">${pill(task.flow||task.status)}</span>
        <span class="task-arrow" aria-hidden="true">↗</span>
      </button>`).join('')}</div>`;
      return;
    }
    container.innerHTML = `<div class="kanban">${['pending', 'running', 'completed'].map(status => {
      const list = tasks.filter(task => task.status === status);
      return `<section class="column"><div class="column-heading"><span class="status-dot ${status}"></span><strong>${names[status]}</strong><span class="count">${list.length}</span></div>${list.length ? list.map(task => `<button class="task-card" type="button" data-action="edit-task" data-id="${esc(task.taskId)}"><div class="task-top"><span>${esc(task.taskId)}</span><span class="task-tag">${esc(phaseName(task))}${isAdmin(task) ? ' · 辅助' : ''}</span></div><h3>${task.milestone?'◆ ':''}${esc(task.goal)}</h3>${pill(task.flow||task.status)}<div class="meta"><span>${task.acceptanceCriteria?.length || 0} 条完成条件</span><span class="owner">${esc(ownerName(task))}</span></div></button>`).join('') : '<div class="empty column-empty">这里还没有任务</div>'}</section>`;
    }).join('')}</div>`;
  }

  function evidenceText(item) {
    if (typeof item === 'string') return item;
    const proof = item?.proof;
    const value = typeof proof === 'string' ? proof : JSON.stringify(proof ?? '');
    return `${item?.criterion || '完成依据'}：${value}`;
  }

  function planFields(task={},locked=false) {
    const phaseId=task.phaseId ?? (phaseFilter==='__unassigned' || task.taskId ? '' : phaseFilter);
    const flag=(id,label,value)=>`<label class="plan-check"><input type="checkbox" id="plan-${id}"${value?' checked':''}> ${label}</label>`;
    const known = (data.tasks||[]).filter(t=>t.taskId!==task.taskId);
    const deps=task.dependsOn||[];
    const choices=[...known,...deps.filter(id=>!known.some(t=>t.taskId===id)).map(taskId=>({taskId,goal:'已收起'}))];
    return `<fieldset class="plan-fields" ${locked?'disabled':''}><legend>安排与依赖</legend>
      <div class="plan-grid">
        ${field('阶段',`<select id="plan-phase"><option value="">未分阶段</option>${phases().map(p=>`<option value="${esc(p.id)}"${selected(phaseId,p.id)}>${esc(p.name)}</option>`).join('')}</select>`)}
        ${field('优先级',`<select id="plan-priority">${[5,4,3,2,1].map(n=>`<option value="${n}"${selected(task.priority||3,n)}>${n} ${n===5?'· 最高':n===3?'· 普通':n===1?'· 最低':''}</option>`).join('')}</select>`)}
        ${field('任务权重',`<input type="number" min="0.01" max="100000" step="any" value="${esc(task.weight??1)}" id="plan-weight">`)}
      </div>
      <div class="plan-checks">${flag('milestone','里程碑',task.milestone)}${flag('admin','辅助任务',task.isAdministrative)}${flag('review','待验收',task.review && task.status!=='completed')}</div>
      ${field('阻塞原因',`<input id="plan-block" maxlength="1000" placeholder="留空表示没有额外阻塞" value="${esc(task.blockReason||'')}">`)}
      ${choices.length?`<details class="dependencies"><summary>前置任务 · 已选 ${deps.length} 项</summary><div>${choices.map(t=>`<label class="plan-check"><input type="checkbox" data-dependency="${esc(t.taskId)}"${deps.includes(t.taskId)?' checked':''}> ${esc(t.taskId)} · ${esc(short(t.goal,60))}</label>`).join('')}</div></details>`:''}
      ${task.unmet?.length?`<p class="warn">等待完成 ${esc(task.unmet.join('、'))}</p>`:''}
    </fieldset>`;
  }
  function getPlan() {
    return {phaseId:$('#plan-phase').value||null,priority:Number($('#plan-priority').value),weight:Number($('#plan-weight').value),
      administrative:$('#plan-admin').checked,milestone:$('#plan-milestone').checked,review:$('#plan-review').checked,
      blockReason:$('#plan-block').value.trim(),dependsOn:$$('[data-dependency]:checked').map(n=>n.dataset.dependency)};
  }

  function editTask(id) {
    const task = (data.tasks || []).find(item => item.taskId === id);
    if (!task) return;
    const own = !task.ownerAgent || task.ownerAgent === 'user';
    const locked = !editable() || !own || task.status === 'completed';
    let actions = button('关闭', 'close-editor', '', 'quiet');
    if (editable()) {
      if (task.status!=='running') actions+=button('移入回收站','trash-task','','quiet warn');
      if (task.status === 'completed') actions += button('重新打开', 'reopen-task-dialog', '', 'quiet');
      else if (!own) actions += button('收回任务', 'release-task-dialog', '', 'quiet');
      else {
        if (task.status === 'pending' && !['review','blocked'].includes(task.flow)) actions += button('开始任务', 'start-task', '', 'quiet');
        if (task.status === 'running') actions += button('退回待办', 'release-task-dialog', '', 'quiet');
        actions += button('登记完成', 'complete-task-dialog', task.flow==='blocked'?' disabled':'', 'quiet') + button('保存修改', 'save-task', '', 'primary');
      }
    }
    const completion = (task.completionEvidence || []).length
      ? '<div class="note-box"><strong>已登记完成依据</strong><br>' + (task.completionEvidence || []).map(item => esc(evidenceText(item))).join('<br><br>') + '</div>'
      : '';
    const phaseText = phaseOf(task) ? `阶段：${phaseOf(task).name}` : '未分阶段';
    openDialog(task.taskId, editable() ? '任务详情与修改' : '任务详情', `
      <div class="drawer-meta">${pill(task.flow||task.status)}${isAdmin(task) ? '<span class="pill gray">辅助任务</span>' : ''}<small>${esc(phaseText)} · 承接者：${esc(ownerName(task))} · 任务第 ${task.version} 版</small></div>
      ${task.status === 'completed' ? '<div class="note-box">已完成任务保留验收记录。如需调整，请先重新打开并说明原因。</div>' : !own ? '<div class="note-box">此任务已有承接者。你可以查看；如需调整，请先收回任务并说明原因。</div>' : ''}
      ${field('任务说明', `<textarea id="task-goal" ${locked ? 'readonly' : ''}>${esc(task.goal)}</textarea>`)}
      ${field('完成条件', `<textarea class="criteria-area" id="task-criteria" ${locked ? 'readonly' : ''}>${esc((task.acceptanceCriteria || []).join('\n'))}</textarea>`, '每行一条，说明怎样判断这项任务完成。')}
      ${planFields(task,locked)}
      ${!locked ? field('修改说明（选填）', '<input id="task-reason" placeholder="这次调整的原因…">') : ''}
      ${completion}
    `, actions, { mode: 'task', task });
  }

  function taskInputChanged() {
    if (!dialogContext?.task || !$('#task-goal') || !$('#task-criteria')) return false;
    return $('#task-goal').value.trim() !== String(dialogContext.task.goal || '').trim()
      || currentDialogSnapshot()!==dialogBaseline
      || JSON.stringify(lines($('#task-criteria').value)) !== JSON.stringify(dialogContext.task.acceptanceCriteria || []);
  }

  function needSaved() {
    if (taskInputChanged()) {
      toast('先保存任务说明与完成条件，再推进状态。', true);
      return false;
    }
    return true;
  }

  function openCompletion() {
    if (!needSaved()) return;
    const task = dialogContext.task;
    const criteria = task.acceptanceCriteria || [];
    if (!criteria.length) {
      formError('这项任务还没有完成条件。请先补充至少一条，再登记完成。');
      return;
    }
    openDialog(task.taskId, '登记任务完成', `
      <div class="note-box">请为每条条件填写实际产物位置、测得结果或核验说明。保存后任务才会记为完成，记录会进入历史。</div>
      ${criteria.map((criterion, index) => `<label class="evidence-item"><strong>${index + 1}. ${esc(criterion)}</strong><textarea data-proof="${index}" aria-label="第 ${index + 1} 条完成依据" placeholder="实际产物、核验结果或可复查位置…"></textarea></label>`).join('')}
    `, button('返回任务', 'back-task', '', 'quiet') + button('保存完成记录', 'confirm-complete', '', 'primary'), { mode: 'completion', task });
  }

  function reasonDialog(reopen = false) {
    if (!reopen && !needSaved()) return;
    const task = dialogContext.task;
    openDialog(task.taskId, reopen ? '重新打开任务' : '退回待办 / 收回任务', `
      <div class="note-box">${reopen ? '之前的完成记录会保留在历史中。重新打开后，任务回到待办。' : '任务将回到未领取状态，承接关系与原因会保留在历史中。'}</div>
      ${field('原因', '<textarea id="action-reason" placeholder="请说明这次调整的原因…"></textarea>', '收回别人的任务或重新打开已完成任务时，必须写明原因。')}
    `, button('返回任务', 'back-task', '', 'quiet') + button(reopen ? '重新打开' : '确认退回待办', reopen ? 'confirm-reopen' : 'confirm-release', '', 'primary'), { mode: 'reason', task });
  }

  function newTask() {
    openDialog('新增工作 / TASK', '新增任务', `
      ${field('任务编号', `<input id="new-task-id" value="${esc(nextTaskId())}" autocomplete="off">`, `默认使用当前项目的编号前缀「${taskPrefix()}」，可以修改，但不能与已有任务重复。`)}
      ${field('任务说明', '<textarea id="new-task-goal" placeholder="要完成什么？依赖哪些已有结果？"></textarea>')}
      ${field('完成条件', '<textarea class="criteria-area" id="new-task-criteria" placeholder="每行一条完成条件…"></textarea>', '至少写一条。完成后需要逐条填写依据。')}
      ${planFields()}
    `, button('取消', 'close-editor', '', 'quiet') + button('创建任务', 'create-task', '', 'primary'), { mode: 'new-task' });
  }

  function createTask() {
    const taskId = $('#new-task-id').value.trim();
    const goal = $('#new-task-goal').value.trim();
    const criteria = lines($('#new-task-criteria').value);
    if (!taskId) { formError('请填写任务编号。'); return; }
    if (!goal) { formError('请填写任务说明。'); return; }
    if (!criteria.length) { formError('请至少填写一条完成条件。'); return; }
    if (data.reservedTaskIds?.includes(taskId) || data.tasks.some(task => task.taskId === taskId)) { formError('这个任务编号已经存在，请换一个。'); return; }
    return performChange({ action: 'create-task', expectedRevision: dialogContext.revision, taskId, goal, acceptanceCriteria: criteria, options:getPlan() }, { key: dialogContext.key });
  }

  function taskBase() {
    return {
      expectedRevision: dialogContext.revision,
      expectedTaskVersion: dialogContext.task.version,
      taskId: dialogContext.task.taskId
    };
  }

  function decisionsPage() {
    const all = publicDecisions();
    if (!['all', 'proposed', 'accepted', 'invalidated'].includes(decisionFilter)) decisionFilter = 'all';
    const list = all.filter(item => decisionFilter === 'all' || item.status === decisionFilter);
    const counts = {
      all: all.length,
      proposed: all.filter(item => item.status === 'proposed').length,
      accepted: all.filter(item => item.status === 'accepted').length,
      invalidated: all.filter(item => item.status === 'invalidated').length
    };
    const meta = {
      proposed: { title: '待讨论', note: '方案与建议仍在讨论，未确认前不视为共同方向。' },
      accepted: { title: '已确认', note: '已经形成共识，并记录了依据或确认内容。' },
      invalidated: { title: '已撤销', note: '不再作为当前方向，但记录继续保留以便追溯。' }
    };
    const groups = decisionFilter === 'all' ? ['proposed', 'accepted', 'invalidated'] : [decisionFilter];
    const card = item => `<article class="decision-card" data-tone="${esc(item.status)}">${pill(item.status)}<h3>${esc(item.subject)}</h3><p>${esc(short(item.decision,300))}${item.excerpt&&item.decision?.length>=120?'…':''}</p><div class="decision-foot"><span>更新于 ${esc(time(item.updatedAt))} · ${item.evidenceCount ?? item.evidence?.length ?? 0} 条依据</span>${button('查看 / 修改', 'edit-decision', `data-id="${esc(item.decisionId)}"`, 'compact quiet')}</div></article>`;
    return heading('CONSENSUS / 03', '讨论与决定', '待讨论的建议与已确认的方向分开记录。只有确认并填写依据的内容，才会进入共同方向。', button('＋ 新增议题', 'new-decision', disabled(), 'primary')) + `
      <div class="toolbar">
        <div class="tabs">${[['all', '全部'], ['proposed', '待讨论'], ['accepted', '已确认'], ['invalidated', '已撤销']].map(([status, label]) => `<button type="button" data-action="decision-filter" data-id="${status}" class="${decisionFilter === status ? 'active' : ''}">${label}<b>${counts[status]}</b></button>`).join('')}</div>
        <span class="toolbar-note">共 ${list.length} 项议题${all.length ? '' : ' · 尚无议题'}</span>
      </div>
      ${all.length ? `<div class="decision-sections">${groups.map(status => {
        const items = list.filter(item => item.status === status);
        if (!items.length && decisionFilter !== 'all') return `<div class="empty">此分类暂无议题。切换到“全部”可查看其他内容。</div>`;
        if (!items.length) return '';
        return `<section class="decision-group" data-tone="${status}"><div class="group-head"><div class="group-title"><i></i><h2>${meta[status].title}</h2><b>${items.length}</b></div><p>${meta[status].note}</p></div><div class="decision-grid">${items.slice(0,decisionLimit).map(card).join('')}</div>${items.length>decisionLimit?button('查看更多议题','more-decisions','','quiet compact'):''}</section>`;
      }).join('')}</div>` : emptyState('还没有讨论议题', '把一个尚未确定的问题记下来，先标为待讨论；形成依据后再确认，避免把建议误当成结论。', button('＋ 记录第一个议题', 'new-decision', disabled(), 'primary'))}`;
  }

  async function editDecision(id, preset = null) {
    let decision = id ? (data.decisions || []).find(item => item.decisionId === id) : null;
    if (decision?.excerpt) {
      const snapshot=data;
      const detail=await getDetails('decision',{id});
      if (data!==snapshot || home) return;
      decision=detail.item;
    }
    if(id&&!decision)return toast('请先刷新再查看决定。',true);
    const item = decision || preset || { subject: '', decision: '', evidence: [], status: 'proposed' };
    const evidence = (item.evidence || []).map(value => typeof value === 'string' ? value : JSON.stringify(value)).join('\n');
    openDialog(id || '共同讨论', id ? '查看与修改决定' : '新增议题', `
      ${field('议题', `<input id="decision-subject" value="${esc(item.subject)}" ${editable() ? '' : 'readonly'}>`)}
      ${field('内容', `<textarea class="criteria-area" id="decision-text" ${editable() ? '' : 'readonly'}>${esc(item.decision)}</textarea>`)}
      ${field('当前状态', `<select id="decision-status" ${editable() ? '' : 'disabled'}>${[['proposed', '待讨论 · 方案或建议'], ['accepted', '已确认 · 已形成结论'], ['invalidated', '已撤销 · 保留历史']].map(([status, label]) => `<option value="${status}" ${item.status === status ? 'selected' : ''}>${label}</option>`).join('')}</select>`, '“待讨论”不等于共同方向。确认前请补充依据或达成共识的内容。')}
      ${field('依据 / 原因', `<textarea id="decision-evidence" ${editable() ? '' : 'readonly'}>${esc(evidence)}</textarea>`, '每行一条。确认结论时至少填写一条。')}
    `, button('关闭', 'close-editor', '', 'quiet') + (editable() ? button('保存决定', 'save-decision', '', 'primary') : ''), { mode: 'decision', decisionId: id || null });
  }

  function saveDecision() {
    const subject = $('#decision-subject').value.trim();
    const decision = $('#decision-text').value.trim();
    const status = $('#decision-status').value;
    const evidence = lines($('#decision-evidence').value);
    if (!subject) { formError('请填写议题。'); return; }
    if (!decision) { formError('请填写议题内容。'); return; }
    if (status === 'accepted' && !evidence.length) {
      formError('确认结论前，请至少填写一条依据或达成共识的内容。');
      return;
    }
    return performChange({ action: 'save-decision', expectedRevision: dialogContext.revision, decisionId: dialogContext.decisionId, subject, decision, status, evidence }, { key: dialogContext.key });
  }

  function historicalCounts(revision) {
    const tasks = new Map();
    const decisions = new Map();
    const hidden = internalIds();
    const events = [...(data.events || [])].filter(event => Number(event.revision) <= revision).reverse();
    for (const event of events) {
      if (event.objectType === 'task') {
        if (event.type === 'task_created' || event.type === 'task_released' || event.type === 'task_reopened') tasks.set(event.objectId, 'pending');
        if (event.type === 'task_claimed') tasks.set(event.objectId, 'running');
        if (event.type === 'task_completed') tasks.set(event.objectId, 'completed');
        if (event.type === 'record_imported' && event.payload?.status) tasks.set(event.objectId,event.payload.status);
        if (event.type === 'task_updated' && event.payload?.after?.status) tasks.set(event.objectId, event.payload.after.status);
      }
      if (event.objectType === 'decision' && !hidden.has(event.objectId) && event.payload?.status) {
        decisions.set(event.objectId, event.payload.status);
      }
    }
    return { total: tasks.size, completed: [...tasks.values()].filter(status => status === 'completed').length, decisions: decisions.size };
  }

  function eventTone(event) {
    if (['task_completed', 'decision_recorded'].includes(event.type) && event.payload?.status === 'accepted') return 'green';
    if (event.type === 'task_completed') return 'green';
    if (event.type === 'task_released' || event.type === 'task_reopened' || event.payload?.status === 'invalidated') return 'red';
    if (event.type === 'task_claimed' || event.payload?.status === 'proposed') return 'amber';
    if (event.type.includes('settings') || event.type.includes('rules') || event.type === 'project_created') return 'blue';
    return 'gray';
  }

  function settingsDiff(before, after) {
    const old = before || {};
    const next = after || {};
    const formatPhases = value => (Array.isArray(value) ? value : []).map(phase => `${phase.id || '—'} · ${phase.name || '未命名'}（${Array.isArray(phase.tasks) ? phase.tasks.length : 0} 项）`).join('\n') || '无阶段';
    const formatAdmins = value => (Array.isArray(value) ? value : []).join('、') || '无';
    return `<div class="diff settings-diff">
      <div><h4>修改前</h4><dl><dt>项目名称</dt><dd>${esc(old.name || '—')}</dd><dt>目标</dt><dd>${esc(old.goal || '—')}</dd><dt>简介</dt><dd>${esc(old.description || '—')}</dd><dt>编号前缀</dt><dd>${esc(old.taskPrefix || '—')}</dd></dl><pre>${esc(formatPhases(old.phases))}</pre><p class="diff-label">辅助任务：${esc(formatAdmins(old.administrativeTaskIds))}</p></div>
      <div><h4>修改后</h4><dl><dt>项目名称</dt><dd>${esc(next.name || '—')}</dd><dt>目标</dt><dd>${esc(next.goal || '—')}</dd><dt>简介</dt><dd>${esc(next.description || '—')}</dd><dt>编号前缀</dt><dd>${esc(next.taskPrefix || '—')}</dd></dl><pre>${esc(formatPhases(next.phases))}</pre><p class="diff-label">辅助任务：${esc(formatAdmins(next.administrativeTaskIds))}</p></div>
    </div>`;
  }

  function eventDetail(event) {
    const payload = event.payload || {};
    if (payload.before && payload.after && (event.type.includes('settings') || payload.after.phases || payload.after.taskPrefix)) return settingsDiff(payload.before, payload.after);
    if (payload.before && payload.after) {
      const render = value => {
        if (!value || typeof value !== 'object') return `<p>${esc(value || '—')}</p>`;
        return `<p><strong>${esc(value.goal || '任务')}</strong></p>${value.acceptanceCriteria ? '<ul>' + value.acceptanceCriteria.map(item => `<li>${esc(item)}</li>`).join('') + '</ul>' : ''}<span class="pill ${value.status === 'completed' ? 'green' : value.status === 'running' ? 'amber' : ''}">${esc(names[value.status] || value.status || '—')}</span>`;
      };
      return `<div class="diff"><div><h4>修改前</h4>${render(payload.before)}</div><div><h4>修改后</h4>${render(payload.after)}</div></div>${payload.reason ? `<p>修改原因：${esc(payload.reason)}</p>` : ''}`;
    }
    if (event.type.startsWith('decision_')) {
      return `<p>${esc(payload.decision || '')}</p><p class="muted">依据 / 原因：</p><ul>${(payload.evidence || []).map(item => `<li>${esc(typeof item === 'string' ? item : JSON.stringify(item))}</li>`).join('') || '<li>尚未填写</li>'}</ul>`;
    }
    if (event.type === 'task_completed') return (payload.evidence || []).map(item => `<p><strong>${esc(typeof item === 'string' ? '完成依据' : item.criterion)}</strong><br>${esc(typeof item === 'string' ? item : typeof item.proof === 'string' ? item.proof : JSON.stringify(item.proof))}</p>`).join('') || '<p class="muted">没有可显示的完成依据。</p>';
    if (event.type === 'task_created') return `<p>${esc(payload.goal || '')}</p><ul>${(payload.acceptanceCriteria || []).map(item => `<li>${esc(item)}</li>`).join('')}</ul>`;
    if (event.type === 'task_released' || event.type === 'task_reopened') return `<p>${esc(payload.reason || '没有填写原因')}</p>`;
    if (event.type === 'project_created') return `<p>项目：${esc(payload.name || payload.projectName || event.objectId || '')}</p>${payload.workspaceRoot ? `<p class="muted">位置：${esc(payload.workspaceRoot)}</p>` : ''}`;
    if (event.type.includes('rules')) return `<pre>${esc(payload.rules || payload.after || JSON.stringify(payload, null, 2))}</pre>`;
    if (payload && Object.keys(payload).length) return `<pre>${esc(JSON.stringify(payload, null, 2))}</pre>`;
    return '<p class="muted">这一事件没有附加详情。</p>';
  }

  function historyPage() {
    const maximum = Math.max(1, Number(data.revision) || 1);
    const revision = Math.min(maximum, Math.max(1, historyRevision ?? (Number(data.revision) || 1)));
    const counts = data.historyPage?.counts || historicalCounts(revision);
    const list = [...(data.historyPage?.events || data.events || [])]
      .filter(event => Number(event.revision) <= revision)
      .sort((a, b) => (Number(b.revision) - Number(a.revision)) || (new Date(b.createdAt) - new Date(a.createdAt)));
    return heading('TRACE / 05', '历史记录', '拖动时间线回看当前可见记录的变化，展开事件查看详情与完成依据。', button('回到最新', 'history-latest', '', 'quiet'))
      + `<section class="panel history-controls">
        <div><strong id="history-version">第 ${revision} 版 ${revision === Number(data.revision) ? '· 当前最新' : '· 历史状态'}</strong><input id="history-slider" type="range" min="1" max="${maximum}" value="${revision}" aria-label="查看历史版本" ${maximum === 1 ? 'disabled' : ''}><div class="intro-row"><span>首次登记</span><span>第 ${Number(data.revision) || 0} 版</span></div></div>
        <div class="history-stats"><span><b>${counts.total}</b>当时任务</span><span><b>${counts.completed}</b>已完成</span><span><b>${counts.decisions}</b>决定</span></div>
      </section>
      ${data.historyPage?`<div class="toolbar">${button('较新记录','history-prev',historyOffset?'':' disabled','quiet compact')}<small>第 ${historyOffset+1} 至 ${historyOffset+list.length} 条</small>${button('更早记录','history-next',data.historyPage.nextOffset?'':' disabled','quiet compact')}</div>`:''}
      <div class="history-list">${list.length ? list.map(event => {
        const tone = eventTone(event);
        const mark = { green: '✓', amber: '·', red: '↺', blue: '◆', gray: '—' }[tone] || '·';
        const objectLabel = event.objectType === 'artifact' ? String(event.objectId || '').split(/[\\/]/).pop() : event.objectId;
        return `<details class="event event-${tone}"><summary><div class="event-head"><span class="event-badge" aria-hidden="true">${mark}</span><span class="pill">第 ${event.revision ?? '—'} 版</span><strong>${esc(types[event.type] || event.type)}</strong><time>${esc(time(event.createdAt))}</time></div><p class="event-summary">${esc(summary(event))}</p></summary><div class="event-detail"><p class="muted">操作者：${esc(event.actorId === 'user' ? '我（用户）' : event.actorId || '未注明')} · 对象：${esc(objectLabel || '—')}</p>${eventDetail(event)}</div></details>`;
      }).join('') : emptyState('还没有历史事件', '任务、讨论或项目设置的第一次保存会在这里留下记录。')}</div>`;
  }

  function cloneSettings() {
    const source = settings();
    const sourcePhases = Array.isArray(source.phases) ? source.phases : (Array.isArray(data?.phases) ? data.phases : []);
    const adminIds = new Set(Array.isArray(source.administrativeTaskIds) ? source.administrativeTaskIds : []);
    for (const task of data?.tasks || []) if (isAdmin(task)) adminIds.add(task.taskId);
    return {
      name: source.name || data?.project?.name || '',
      description: source.description ?? data?.project?.description ?? '',
      goal: source.goal ?? data?.project?.goal ?? '',
      taskPrefix: source.taskPrefix || 'TASK-',
      progressMode:source.progressMode||'count',aliases:(source.aliases||[]).join('，'),
      phases: sourcePhases.map(phase => ({
        id: String(phase.id || '').trim(),
        name: String(phase.name || '').trim(),
        weight:phase.weight??1, text: String(phase.text || ''),
        tasks: [...new Set((Array.isArray(phase.tasks) ? phase.tasks : []).map(String))]
      })),
      administrativeTaskIds: [...adminIds]
    };
  }

  function ensureSettingsDraft() {
    if (!settingsDraft) {
      settingsDraft = cloneSettings();
      if (!settingsDirty) settingsRevision = data?.revision ?? null;
    }
    return settingsDraft;
  }

  function currentSettingsDraft() {
    return settingsDraft || cloneSettings();
  }

  function draftPhaseOf(taskId) {
    return currentSettingsDraft().phases.find(phase => phase.tasks.includes(taskId)) || null;
  }

  function updateSettingsDirtyUI() {
    $$('[data-settings-state]').forEach(node => {
      node.textContent = settingsDirty ? '有未保存的修改' : '所有设置已保存';
      node.classList.toggle('dirty', settingsDirty);
    });
    $$('[data-action="save-settings"]').forEach(node => {
      if (settingsDirty) node.classList.add('has-changes');
      else node.classList.remove('has-changes');
    });
  }

  function markSettingsDirty() {
    settingsDirty = true;
    updateSettingsDirtyUI();
    syncSettingsDerivedUI();
  }

  function syncSettingsDerivedUI() {
    if (view !== 'settings' || !settingsDraft) return;
    const draft = settingsDraft;
    const labels = new Map(draft.phases.map(phase => [phase.id, phase.name || phase.id]));
    $$('select[data-task-phase]').forEach(select => {
      Array.from(select.options).forEach(option => { if (option.value && labels.has(option.value)) option.textContent = labels.get(option.value); });
    });
    $$('.phase-edit-card[data-phase-index]').forEach(card => {
      const phase = draft.phases[Number(card.dataset.phaseIndex)];
      if (!phase) return;
      const count = phase.tasks.length;
      const counter = card.querySelector('.phase-count');
      const detail = card.querySelector('.phase-count-box');
      if (counter) counter.textContent = `${count} 项任务`;
      if (detail) detail.textContent = count ? `${count} 项任务已归入此阶段` : '还没有任务归入';
      card.querySelector('[data-action="remove-phase"]')?.setAttribute('aria-label', `删除阶段 ${phase.name || phase.id}`);
    });
    const projectTitle = $('.project-facts h3');
    if (projectTitle) projectTitle.textContent = draft.name.trim() || '未命名项目';
    const prefixHelp = $('#setting-prefix')?.parentElement.querySelector('small');
    if (prefixHelp) prefixHelp.textContent = `新建任务会使用「${draft.taskPrefix || 'TASK-'}」作为编号前缀。`;
    const counters = $$('.project-facts dd');
    if (counters.length >= 4) {
      counters[2].textContent = `${draft.phases.reduce((sum,p)=>sum+p.tasks.length,0)} 项`;
      counters[3].textContent = `${draft.administrativeTaskIds.length} 项`;
    }
  }

  function nextPhaseId() {
    const used = new Set(currentSettingsDraft().phases.map(phase => phase.id));
    let number = 1;
    while (used.has('P' + number)) number += 1;
    return 'P' + number;
  }

  function settingsPage() {
    if (!settingsDirty) settingsRevision = data.revision;
    const draft = ensureSettingsDraft();
    const taskList = data.tasks || [];
    const phaseCards = draft.phases.map((phase, index) => {
      const count = phase.tasks.length;
      return `<article class="phase-edit-card" data-phase-index="${index}">
        <div class="phase-edit-head"><span class="phase-id">${esc(phase.id || '阶段')}</span><span class="phase-count">${count} 项任务</span><button class="icon-button phase-remove" type="button" data-action="remove-phase" data-id="${index}" aria-label="删除阶段 ${esc(phase.name || phase.id)}">×</button></div>
        <div class="settings-grid">
          <label class="field"><span>阶段名称</span><input data-phase-field="name" data-phase-index="${index}" value="${esc(phase.name)}" placeholder="例如：资料核查"></label>
          <label class="field"><span>阶段权重</span><input type="number" min="0.01" max="100000" step="any" data-phase-field="weight" data-phase-index="${index}" value="${esc(phase.weight??1)}"></label>
          <label class="field settings-wide"><span>阶段说明</span><textarea data-phase-field="text" data-phase-index="${index}" placeholder="说明这个阶段的完成边界；可以留空。">${esc(phase.text)}</textarea></label>
        </div>
      </article>`;
    }).join('');

    const assignmentRows = taskList.length ? taskList.map(task => {
      const assigned = draftPhaseOf(task.taskId);
      const adminChecked = draft.administrativeTaskIds.includes(task.taskId);
      return `<div class="assign-row">
        <div class="assign-task"><span class="task-id">${esc(task.taskId)}</span><span><strong>${esc(task.goal)}</strong><small>${esc(names[task.status] || task.status)} · ${esc(ownerName(task))}</small></span></div>
        <label class="admin-check" title="辅助任务不计入实施进度"><input type="checkbox" data-admin-task="${esc(task.taskId)}" ${adminChecked ? 'checked' : ''}> 辅助</label>
        <select data-task-phase="${esc(task.taskId)}" aria-label="${esc(task.taskId)} 的阶段归属"><option value="">未分阶段</option>${draft.phases.map(phase => `<option value="${esc(phase.id)}" ${assigned?.id === phase.id ? 'selected' : ''}>${esc(phase.name || phase.id)}</option>`).join('')}</select>
      </div>`;
    }).join('') : `<div class="settings-empty"><span class="empty-symbol" aria-hidden="true">—</span><div><h3>还没有任务</h3><p>先保存项目资料，然后去任务页新增任务；任务归属会在这里出现。</p></div>${button('去新增任务', 'goto-tasks', '', 'quiet compact')}</div>`;

    const name = draft.name.trim();
    const prefix = draft.taskPrefix.trim();
    return heading('SETTINGS / 06', '项目设置', '项目名称、目标、阶段与任务归属都在这里维护。阶段可以留空，保存后会进入历史记录。') + `
      <div class="settings-layout">
        <div class="settings-main">
          <section class="panel settings-panel">
            <div class="section-header"><h2>项目资料</h2><span>显示在首页、侧栏与总览</span></div>
            <div class="settings-grid">
              <label class="field settings-wide"><span>项目名称</span><input id="setting-name" value="${esc(draft.name)}" maxlength="120" placeholder="例如：毕业设计项目"></label>
              <label class="field settings-wide"><span>项目目标</span><textarea id="setting-goal" placeholder="这个项目最终要解决什么？">${esc(draft.goal)}</textarea></label>
              <label class="field settings-wide"><span>项目简介</span><textarea id="setting-description" placeholder="说明对象、范围与协作方式；可以留空。">${esc(draft.description)}</textarea></label>
              ${field('项目别名',`<input id="setting-aliases" value="${esc(draft.aliases)}" placeholder="多个别名用逗号分隔">`,'插件可用别名接入相同项目。')}
              ${field('进度方式',`<select id="setting-progress">${[['count','按任务数量'],['weighted','按阶段与任务权重'],['hidden','隐藏百分比']].map(([v,l])=>`<option value="${v}"${selected(draft.progressMode,v)}>${l}</option>`).join('')}</select>`,'加权时先算各阶段完成率，再按阶段权重汇总。未分阶段按权重 1 计入，空阶段不计。')}
              <label class="field"><span>任务编号前缀</span><input id="setting-prefix" value="${esc(draft.taskPrefix)}" maxlength="24" placeholder="TASK-"><small>新建任务会从「${esc(prefix || 'TASK-')}01」开始自动编号。</small></label>
            </div>
          </section>

          <section class="panel settings-panel">
            <div class="section-header settings-section-head"><div><h2>项目阶段</h2><span>${draft.phases.length ? `${draft.phases.length} 个阶段` : '可以留空'}</span></div>${button('＋ 新增阶段', 'add-phase', '', 'quiet compact')}</div>
            ${draft.phases.length ? `<div class="phase-editor">${phaseCards}</div>` : `<div class="settings-empty"><span class="empty-symbol" aria-hidden="true">—</span><div><h3>还没有阶段</h3><p>阶段不是必需项。你可以按自己的项目方法添加，也可以只管理任务。</p></div>${button('添加第一个阶段', 'add-phase', '', 'quiet compact')}</div>`}
          </section>

          <section class="panel settings-panel">
            <div class="section-header"><h2>任务归属与类型</h2><span>每项任务可选择一个阶段</span></div>
            ${assignmentRows}
            ${taskList.length ? '<p class="settings-help">辅助任务不计入实施进度与下一步建议，但仍可在任务页查看、搜索和追溯。删除阶段不会删除任务。</p>' : ''}
          </section>

          <div class="settings-actions panel">
            <div id="settings-error" class="inline-error" role="alert" hidden></div>
            <div class="settings-save-row"><span data-settings-state class="${settingsDirty ? 'dirty' : ''}">${settingsDirty ? '有未保存的修改' : '所有设置已保存'}</span>${button('保存设置', 'save-settings', disabled(), 'primary')}</div>
          </div>
        </div>
        <aside class="settings-side">
          <section class="panel project-facts">
            <div class="eyebrow">CURRENT PROJECT</div>
            <h3>${esc(name || '未命名项目')}</h3>
            <dl>
              <dt>项目文件夹</dt><dd class="path-value">${esc(data.project?.workspaceRoot || '—')}</dd>
              <dt>任务</dt><dd>${taskList.length} 项</dd>
              <dt>已分阶段</dt><dd>${taskList.filter(task => draftPhaseOf(task.taskId)).length} 项</dd>
              <dt>辅助任务</dt><dd>${draft.administrativeTaskIds.length} 项</dd>
            </dl>
            <div class="project-fact-actions">${button('打开项目文件夹', 'open-folder', '', 'quiet compact')}</div>
          </section>
          <section class="panel settings-help-card">
            <h3>修改如何生效</h3>
            <ul><li>输入不会自动保存；点击“保存设置”后才写入。</li><li>轮询刷新不会覆盖尚未保存的设置或约定。</li><li>保存失败会保留当前输入，可调整后重试。</li><li>阶段和辅助标记会进入历史，可追溯修改前后。</li></ul>
          </section>
        </aside>
      </div>`;
  }

  function markRulesDirty() {
    rulesDirty = true;
    $$('[data-rules-state]').forEach(node => {
      node.textContent = '有未保存的修改';
      node.classList.add('dirty');
    });
  }

  function handleSettingsInput(target) {
    const draft = ensureSettingsDraft();
    if (target.id === 'setting-name') draft.name = target.value;
    else if (target.id === 'setting-goal') draft.goal = target.value;
    else if (target.id === 'setting-description') draft.description = target.value;
    else if (target.id === 'setting-aliases') draft.aliases=target.value;
    else if (target.id === 'setting-progress') draft.progressMode=target.value;
    else if (target.id === 'setting-prefix') draft.taskPrefix = target.value;
    else if (target.dataset.phaseField) {
      const index = Number(target.dataset.phaseIndex);
      const phase = draft.phases[index];
      if (phase) phase[target.dataset.phaseField] = target.value;
    } else {
      return;
    }
    markSettingsDirty();
  }

  function assignTaskToPhase(taskId, phaseId) {
    const draft = ensureSettingsDraft();
    for (const phase of draft.phases) phase.tasks = phase.tasks.filter(id => id !== taskId);
    if (phaseId) draft.phases.find(phase => phase.id === phaseId)?.tasks.push(taskId);
    markSettingsDirty();
  }

  function toggleAdministrative(taskId, checked) {
    const draft = ensureSettingsDraft();
    const set = new Set(draft.administrativeTaskIds);
    if (checked) set.add(taskId);
    else set.delete(taskId);
    draft.administrativeTaskIds = [...set];
    markSettingsDirty();
  }

  function addPhase() {
    const draft = ensureSettingsDraft();
    draft.phases.push({ id: nextPhaseId(), name: '新阶段', text: '', tasks: [] });
    markSettingsDirty();
    render();
    const input = $(`[data-phase-field="name"][data-phase-index="${draft.phases.length - 1}"]`);
    input?.focus();
    input?.select();
  }

  function removePhase(index) {
    const draft = ensureSettingsDraft();
    const phase = draft.phases[index];
    if (!phase) return;
    if (!window.confirm(`删除阶段「${phase.name || phase.id}」？阶段内的任务不会被删除，会回到“未分阶段”。`)) return;
    draft.phases.splice(index, 1);
    markSettingsDirty();
    render();
  }

  function saveSettings() {
    const draft = ensureSettingsDraft();
    const name = draft.name.trim();
    const prefix = draft.taskPrefix.trim();
    const cleanedPhases = draft.phases.map((phase, index) => ({
      id: String(phase.id || nextPhaseId()).trim(),
      name: String(phase.name || '').trim(),
      weight:Number(phase.weight??1), text: String(phase.text || '').trim(),
      tasks: [...new Set((phase.tasks || []).filter(taskId => data.reservedTaskIds?.includes(taskId) || data.tasks.some(task=>task.taskId===taskId)))]
    }));
    if (!name) {
      formError('请填写项目名称。');
      $('#setting-name')?.focus();
      return;
    }
    if (!prefix) {
      formError('请填写任务编号前缀。');
      $('#setting-prefix')?.focus();
      return;
    }
    const emptyPhase = cleanedPhases.findIndex(phase => !phase.name);
    if (emptyPhase >= 0) {
      formError(`第 ${emptyPhase + 1} 个阶段还没有名称。`);
      $(`[data-phase-field="name"][data-phase-index="${emptyPhase}"]`)?.focus();
      return;
    }
    if (new Set(cleanedPhases.map(phase => phase.id)).size !== cleanedPhases.length) {
      formError('阶段标识发生重复，请刷新页面后重试。');
      return;
    }
    const seen = new Set();
    for (const phase of cleanedPhases) {
      phase.tasks = phase.tasks.filter(taskId => {
        if (seen.has(taskId)) return false;
        seen.add(taskId);
        return true;
      });
    }
    const settingsPayload = {
      name,
      description: String(draft.description || '').trim(),
      goal: String(draft.goal || '').trim(),
      taskPrefix: prefix,
      aliases:draft.aliases.split(/[,，]/).map(s=>s.trim()).filter(Boolean),progressMode:draft.progressMode,
      phases: cleanedPhases,
      administrativeTaskIds: [...new Set((draft.administrativeTaskIds || []).filter(taskId => data.reservedTaskIds?.includes(taskId) || data.tasks.some(task=>task.taskId===taskId)))]
    };
    const revision = settingsRevision ?? data.revision;
    return performChange({ action: 'save-settings', expectedRevision: revision, settings: settingsPayload }, {
      close: false,
      key: currentKey(),
      onSuccess(reply) {
        settingsDirty = false;
        settingsDraft = null;
        settingsRevision = reply.state?.revision ?? revision;
      }
    });
  }

  function saveRules() {
    if (!rulesRevision && rulesRevision !== 0) rulesRevision = data.revision;
    return performChange({ action: 'save-rules', expectedRevision: rulesRevision, rules: $('#rules-text').value }, {
      close: false,
      key: currentKey(),
      onSuccess(reply) {
        rulesDirty = false;
        rulesRevision = reply.state?.revision ?? rulesRevision;
      }
    });
  }

  function rulesPage() {
    if (!rulesDirty) rulesRevision = data.revision;
    return heading('AGREEMENT / 05', '登记原则', '左侧是可以共同修改的项目约定。右侧是工作台执行的数据保护规则，只读说明。') + `
      <div class="rules-layout">
        <section class="panel rules-editor">
          <div class="section-header"><h2>项目协作约定</h2><span>可修改 · 保存后保留历史</span></div>
          <label class="field"><span>共同约定</span><textarea id="rules-text" ${editable() ? '' : 'readonly'} placeholder="可以写下这个项目如何讨论、如何确认、如何验收。">${esc(data.rules || '')}</textarea><small>这段文字会共享给所有打开本项目的人。保存前请确认没有把待讨论建议写成结论。</small></label>
          <div class="rules-actions"><span data-rules-state class="${rulesDirty ? 'dirty' : 'muted'}">${rulesDirty ? '有未保存的修改' : '尚未修改'}</span>${button('保存约定', 'save-rules', disabled(), 'primary')}</div>
        </section>
        <aside class="panel system-rules">
          <h3>当前服务的保护规则</h3>
          <span class="pill gray">说明 · 此处不修改程序规则</span>
          <ul><li>保存前核对项目版本，避免覆盖别人的更新。</li><li>已被承接的任务保持占用；收回时说明原因。</li><li>完成任务需为全部条件填写实际依据。</li><li>任务、决定、设置与约定的变化保留历史。</li><li>保存前自动备份项目共享状态。</li><li>页面只连接这台电脑上的工作台服务。</li></ul>
          <p>登记成功表示记录已经保存，不等于项目结果已经通过真实性核验；仍须对照实际产物检查。</p>
        </aside>
      </div>`;
  }

  function getDetails(section,params={}) {
    return requestJson('/api/details?'+new URLSearchParams({project:currentKey(),section,revision:data.revision,...params}));
  }
  let detailRequest=0;
  async function loadDetails(section) {
    const snapshot=data,request=++detailRequest;
    try {
      const reply=await getDetails(section,section==='history'?{at:historyRevision??data.revision,offset:historyOffset}:{});
      if (request!==detailRequest || snapshot!==data || home || reply.revision!==snapshot.revision) return;
      if (section==='history') snapshot.historyPage=reply;
      else {
        snapshot.artifacts=reply.artifacts;snapshot.operations=reply.operations;
        snapshot.contributions=reply.contributions;snapshot.conversations=reply.conversations;
        const texts=new Map(reply.decisionTexts.map(d=>[d.decisionId,d.decision]));
        for(const d of snapshot.decisions)if(texts.has(d.decisionId))d.decision=texts.get(d.decisionId);
        snapshot.deferred.library=false;
      }
      if(view===section || section==='library'&&view==='organize') render();
    } catch(e) {
      if(request!==detailRequest||snapshot!==data||home||!(view===section||section==='library'&&view==='organize'))return;
      $('#content').innerHTML=emptyState('需要刷新资料',e.message,button('重新读取','detail-refresh','','quiet'));
    }
  }
  function render() {
    if (home || !data) {
      home = true;
      renderHome();
      return;
    }
    syncChrome();
    const renderers = { overview, library:libraryPage, checks:checksPage, organize:organizePage, tasks: tasksPage, decisions: decisionsPage, history: historyPage, rules: rulesPage, settings: settingsPage };
    if (!VIEWS.includes(view)) view = 'overview';
    $('#breadcrumb-current').textContent = VIEW_LABELS[view];
    const section=['library','organize'].includes(view)&&data.deferred?.library?'library':
      view==='history'&&data.deferred?.history&&(data.historyPage?.at!==(historyRevision??data.revision)||data.historyPage?.offset!==historyOffset)?'history':null;
    if (section) {
      $('#content').innerHTML='<div class="loading">正在读取当前版本的资料…</div>';
      void loadDetails(section);return;
    }
    $('#content').innerHTML = (data.overview && data.overview.visibility!=='active'?`<div class="note-box">这个项目位于「${shelves[data.overview.visibility]}」，仅供查阅。请在全域项目中恢复后编辑。</div>`:'')+renderers[view]();
    if (view==='organize') renderRecords();
    if (view==='library') renderLibrary();
    if (view === 'tasks') columns();
    if (view === 'settings') updateSettingsDirtyUI();
  }

  function goto(next) {
    if (!VIEWS.includes(next) || !data) return;
    if (next === view) {
      updateUrl();
      return;
    }
    if (!confirmLeave()) return;
    if (rulesDirty || settingsDirty) {
      rulesDirty = false;
      settingsDirty = false;
      settingsDraft = null;
    }
    if (view === 'settings' && !settingsDirty) settingsDraft = null;
    if ($('#editor').open) $('#editor').close();
    view = next;
    updateUrl();
    render();
    $('#content').focus({ preventScroll: true });
    window.scrollTo({top:0,behavior:'instant'});
  }

  async function refresh(announce = false) {
    if (home) {
      if (busy || (!announce && ($('#editor').open || $('[data-project-select]:checked')))) return;
      await loadProjects({ silent: true });
      if (announce) toast(live ? '项目列表已刷新' : (homeError || '无法连接本机服务'), !live);
      return;
    }
    if (!projectKey || busy || (!announce && $('[data-record-select]:checked'))) return;
    const key = projectKey;
    try {
      const startRevision=data?.revision;
      const latest = await stateRequest(key,!announce && live && !sourceError ? startRevision : undefined);
      if (key !== projectKey || busy || startRevision!==data?.revision) return;
      if (latest?.unchanged) { live=true; connection(); return; }
      if (latest?.needProject) throw new Error('这个项目已经无法读取，请返回全域项目重新选择。');
      const changed = !data || latest.revision !== data.revision || !live || Boolean(sourceError);
      sourceError = '';
      if(changed)data = latest;
      viewMode(latest.readOnly);
      live = true;
      if (!rulesDirty) rulesRevision = data.revision;
      if (!settingsDirty) {
        settingsRevision = data.revision;
        if (view === 'settings') settingsDraft = null;
      }
      if (rulesDirty || settingsDirty) {
        connection();
        if (announce) toast('已读取最新状态；你尚未保存的修改仍保留。');
        return;
      }
      if (changed) render();
      else connection();
      if (announce) toast('已读取最新共享状态。');
    } catch (error) {
      if (error.code === 'SOURCE_UNAVAILABLE') {
        sourceError = `当前项目来源暂未连接。${error.message} Windows 项目仍可从全域项目中打开。`;
        live = true;
        if (!rulesDirty && !settingsDirty && !$('#editor').open) render();
      } else if (!error.httpStatus) live = false;
      connection();
      if (announce) toast(error.message, true);
    }
  }

  async function handleAction(name, id) {
    switch (name) {
      case 'goto-library': threadId='';libraryQuery='';libraryKind='';return goto('library');
      case 'new-contribution':return editContribution();
      case 'edit-contribution':return editContribution(id);
      case 'save-contribution':return saveContribution();
      case 'more-library':libraryLimit+=30;return renderLibrary();
      case 'trash-contribution':if(confirmLeave())return askManage('record','trash',[{kind:'contribution',id:dialogContext.item.contributionId}]);return;
      case 'copy-ref':{
        try {await navigator.clipboard.writeText(id);toast('已复制原文位置');}
        catch {openDialog('原文位置','选择并复制路径',field('路径',`<textarea readonly>${esc(id)}</textarea>`),button('关闭','close-editor'));$('#editor-body textarea').select();}
        return;
      }
      case 'see-admin': showAdmin=true;return goto('tasks');
      case 'project-shelf':homeShelf=id;return renderHome();
      case 'record-shelf':recordShelf=id;recordSearch='';return render();
      case 'project-menu':return projectMenu(id);
      case 'project-single':return askManage('project',id,[dialogContext.target]);
      case 'project-batch':return askManage('project',id,id==='undo'?projectUndo:$$('[data-project-select]:checked').map(n=>projects.find(p=>p.key===n.dataset.projectSelect)));
      case 'record-batch':return askManage('record',id,id==='undo'?recordUndo.items:$$('[data-record-select]:checked').map(n=>({kind:recordKind,id:n.dataset.recordSelect})));
      case 'trash-task':if (needSaved()) return askManage('record','trash',[{kind:'task',id:dialogContext.task.taskId}]);return;
      case 'manage-confirm':return applyManage();
      case 'abandon-operation':{
        const op=data.operations.find(o=>o.operationId===id&&o.status==='started');
        if (!op || !editable()) return;
        return openDialog('核对进行中操作',op.tool,`
          <p class="note-box">先向原执行者核实操作已停止。确认后将这条记录标为失败，保留原始结果和原因。外部进程不会停止，此项无法撤销。</p>
          <p>${esc(op.target)}</p><p>${esc(op.actorId || '')} · ${esc(op.createdAt)}</p>
          ${field('结束原因','<textarea id="abandon-reason" maxlength="3000"></textarea>')}
          ${field('输入操作编号确认 · '+op.operationId,'<input id="abandon-code" autocomplete="off">')}`,
          button('取消','close-editor','','quiet')+button('确认已停止并标为失败','confirm-abandon','','primary danger'),
          {mode:'abandon',op});
      }
      case 'confirm-abandon':{
        const {key,revision,op}=dialogContext;
        const reason=$('#abandon-reason').value.trim(),confirmation=$('#abandon-code').value.trim();
        if(!reason || confirmation!==op.operationId) return formError('请填写原因并核对操作编号');
        return performChange({action:'manage-items',operation:'abandon',reason,confirmation,expectedRevision:revision,
          items:[{kind:'operation',id:op.operationId}]},{key});
      }
      case 'rebind-preview':return previewRebind();
      case 'rebind-commit':return commitRebind();
      case 'merge-preview':return previewMerge();
      case 'merge-commit':return commitMerge();
      case 'edit-handoff':return editHandoff();
      case 'open-organize':return goto('organize');
      case 'save-handoff':return performChange({action:'save-handoff',expectedRevision:dialogContext.revision,
        handoff:Object.fromEntries(Object.keys(handoffLabels).map(k=>[k,$('#handoff-'+k).value.trim()]))},{key:dialogContext.key});
      case 'go-home': return goHome();
      case 'filter-source': homeSourceFilter = ['all','windows','wsl'].includes(id) ? id : 'all'; return renderHome();
      case 'enter-folder-path': return openDialog('打开项目 / FOLDER','输入项目文件夹路径',field('文件夹完整路径','<input id="folder-path-input" autocomplete="off" placeholder="/home/用户名/项目">','Windows 与已连接的 WSL 路径均可。'),button('取消','close-editor','','quiet')+button('读取文件夹','probe-folder-path','','primary'),{mode:'folder-path'});
      case 'probe-folder-path': {
        const path = $('#folder-path-input')?.value.trim();
        if (!path) return formError('请填写文件夹完整路径。');
        setBusy(true);
        try { await probeFolder(path,'open'); } finally { setBusy(false); }
        return;
      }
      case 'open-existing-folder': return pickFolder('open');
      case 'new-project': return pickFolder('new');
      case 'reload-projects': return loadProjects();
      case 'switch-project': return switchToProject(id);
      case 'open-folder':
      case 'open-folder-home': return openFolder(id || currentKey());
      case 'open-state-folder':
      case 'open-program-folder': return openEnvironmentFolder(name,id);
      case 'choose-project': return chooseProject(id);
      case 'pick-other': {
        if (!confirmLeave('换一个文件夹会关闭当前窗口，已填写的内容会丢失。继续吗？')) return;
        const intent = dialogContext?.intent || 'open';
        if ($('#editor').open) $('#editor').close();
        return pickFolder(intent);
      }
      case 'create-project': return createProject();
      case 'open-existing-reply': {
        const reply = dialogContext?.reply;
        if (reply?.state) {
          receiveState(reply.state, reply.projectKey, { fresh: true, resetView: true });
          toast(`已打开「${projectName()}」`);
        } else if (reply?.projectKey) await switchToProject(reply.projectKey);
        return;
      }
      case 'goto-tasks': return goto('tasks');
      case 'goto-history': return goto('history');
      case 'goto-settings': return goto('settings');
      case 'phase': taskFlow='all';taskSearch='';phaseFilter = id; return goto('tasks');
      case 'new-task': return newTask();
      case 'task-layout': taskLayout = id; return render();
      case 'clear-task-filters': taskFlow='all';taskSearch = ''; phaseFilter = ''; showAdmin = false; return render();
      case 'edit-task': return editTask(id);
      case 'close-editor':
        if (!confirmLeave('编辑窗口里有尚未保存的输入。关闭后会丢失，继续吗？')) return;
        return $('#editor').close();
      case 'back-task':
        if (!confirmLeave('返回任务详情会放弃这里已填写的内容。继续吗？')) return;
        return editTask(dialogContext?.task?.taskId);
      case 'save-task': {
        const goal = $('#task-goal').value.trim();
        const criteria = lines($('#task-criteria').value);
        if (!goal) { formError('请填写任务说明。'); return; }
        if (!criteria.length) { formError('请至少填写一条完成条件。'); return; }
        return performChange({ ...taskBase(), action: 'update-task', goal, acceptanceCriteria: criteria, options:getPlan(), reason: $('#task-reason')?.value || '' }, { key: dialogContext.key });
      }
      case 'create-task': return createTask();
      case 'start-task':
        if (!needSaved()) return;
        return performChange({ ...taskBase(), action: 'start-task' }, { key: dialogContext.key });
      case 'complete-task-dialog': return openCompletion();
      case 'release-task-dialog': return reasonDialog(false);
      case 'reopen-task-dialog': return reasonDialog(true);
      case 'confirm-release':
      case 'confirm-reopen': {
        const reason = $('#action-reason')?.value.trim() || '';
        if (!reason) { formError('请说明这次调整的原因。'); $('#action-reason')?.focus(); return; }
        if (name === 'confirm-release') return performChange({ ...taskBase(), action: 'release-task', reason, force: dialogContext.task.ownerAgent !== 'user' }, { key: dialogContext.key });
        return performChange({ ...taskBase(), action: 'reopen-task', reason }, { key: dialogContext.key });
      }
      case 'confirm-complete': {
        const evidence = (dialogContext?.task?.acceptanceCriteria || []).map((criterion, index) => ({
          criterion,
          proof: $(`[data-proof="${index}"]`)?.value.trim() || ''
        }));
        if (evidence.some(item => !item.proof)) {
          formError('请为每条完成条件填写实际产物、核验结果或可复查位置。');
          return;
        }
        return performChange({ ...taskBase(), action: 'complete-task', evidence }, { key: dialogContext.key });
      }
      case 'new-decision': return editDecision(null);
      case 'edit-decision': return editDecision(id);
      case 'more-decisions':decisionLimit+=30;return render();
      case 'decision-filter': decisionLimit=30;decisionFilter = id; return render();
      case 'save-decision': return saveDecision();
      case 'detail-refresh':await refresh(true);return render();
      case 'history-prev':historyOffset=Math.max(0,historyOffset-80);return render();
      case 'history-next':historyOffset=data.historyPage.nextOffset;return render();
      case 'history-latest': historyRevision = null;historyOffset=0; return render();
      case 'save-rules': return saveRules();
      case 'add-phase': return addPhase();
      case 'remove-phase': return removePhase(Number(id));
      case 'save-settings': return saveSettings();
      default: return undefined;
    }
  }

  document.addEventListener('click', event => {
    const nav = event.target.closest('[data-view]');
    if (nav) {
      goto(nav.dataset.view);
      return;
    }
    const target = event.target.closest('[data-action]');
    if (!target || target.disabled) return;
    Promise.resolve(handleAction(target.dataset.action, target.dataset.id)).catch(error => toast(error.message, true));
  });

  document.addEventListener('input', event => {
    const target = event.target;
    if (target.id==='library-search') {libraryQuery=target.value;libraryLimit=30;renderLibrary();return;}
    if (target.id==='record-search') { recordSearch=target.value; renderRecords();return; }
    if (target.id === 'task-search') {
      taskSearch = target.value;
      columns();
    } else if (target.id === 'history-slider') {
      historyRevision = Number(target.value);historyOffset=0;
      clearTimeout(historyTimer);
      $('#history-version').textContent='第 '+historyRevision+' 版';
      historyTimer=setTimeout(()=>{if (view==='history' && !home){render();requestAnimationFrame(()=>$('#history-slider')?.focus());}},180);
    } else if (target.id === 'rules-text') {
      markRulesDirty();
    } else if (['setting-name', 'setting-goal', 'setting-description', 'setting-prefix','setting-aliases','setting-progress'].includes(target.id) || target.dataset.phaseField) {
      handleSettingsInput(target);
    }
  });

  document.addEventListener('change', event => {
    const target = event.target;
    if (target.id==='library-thread'||target.id==='library-kind') {
      threadId=$('#library-thread').value;libraryKind=$('#library-kind').value;libraryLimit=30;renderLibrary();return;
    }
    if (target.id==='record-kind') {recordKind=target.value;recordSearch='';render();return;}
    if (target.id==='task-flow') {taskFlow=target.value;columns();return;}
    if (target.hasAttribute('data-dependency')) $('.dependencies summary').textContent='前置任务 · 已选 '+$$('[data-dependency]:checked').length+' 项';
    if (target.dataset.selectAll) {
      const scope=target.dataset.selectAll;
      $$(`[data-${scope}-select]:not(:disabled)`).forEach(n=>n.checked=target.checked);
      syncSelection(scope);return;
    }
    if (target.hasAttribute('data-project-select')) return syncSelection('project');
    if (target.hasAttribute('data-record-select')) return syncSelection('record');
    if (target.id === 'phase-filter') {
      phaseFilter = target.value;
      columns();
    } else if (target.id === 'show-admin') {
      showAdmin = target.checked;
      columns();
    } else if (target.dataset.taskPhase) {
      assignTaskToPhase(target.dataset.taskPhase, target.value);
      render();
    } else if (target.dataset.adminTask) {
      toggleAdministrative(target.dataset.adminTask, target.checked);
      render();
    }
  });

  $('#editor-form').addEventListener('submit', event => event.preventDefault());
  $('#close-editor').addEventListener('click', () => {
    if (!confirmLeave('编辑窗口里有尚未保存的输入。关闭后会丢失，继续吗？')) return;
    $('#editor').close();
  });
  $('#editor').addEventListener('cancel', event => {
    if (editorHasPotentialChanges() && !window.confirm('编辑窗口里有尚未保存的输入。关闭后会丢失，继续吗？')) event.preventDefault();
  });
  $('#editor').addEventListener('close', () => { if (!$('#editor').open) {dialogContext = null; dialogBaseline = null;} });
  $('#refresh').addEventListener('click', () => refresh(true));
  window.addEventListener('beforeunload', event => {
    if (rulesDirty || settingsDirty || editorHasPotentialChanges()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  window.addEventListener('hashchange', () => {
    if (home) return;
    const next = location.hash.slice(1);
    if (!VIEWS.includes(next) || next === view) return;
    if (!confirmLeave()) {
      history.replaceState(null, '', `?project=${encodeURIComponent(projectKey)}#${view}`);
      return;
    }
    rulesDirty = false;
    settingsDirty = false;
    settingsDraft = null;
    view = next;
    render();
  });

  function boot() {
    if (home) {
      renderHome();
      loadProjects();
      return;
    }
    syncChrome();
    $('#content').innerHTML = '<div class="loading">正在打开项目…</div>';
    (async () => {
      try {
        const reply = await stateRequest(projectKey);
        if (reply?.needProject) throw new Error('没有找到这个项目，请从“全域项目”重新选择。');
        receiveState(reply, reply.projectKey || projectKey, { fresh: true });
        void loadProjects({silent:true}).then(()=>{if(view==='checks'&&!home)render();});
      } catch (error) {
        home = true;
        data = null;
        projectKey = null;
        view = 'overview';
        homeLoading = false;
        homeError = error.message;
        updateUrl();
        renderHome();
        toast(error.message, true);
      }
    })();
  }

  boot();
  setInterval(() => {
    if (!document.hidden) refresh(false);
  }, 15000);
})();
