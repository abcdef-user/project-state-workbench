import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, resolve, basename, dirname, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ProjectStateStore } from './engine/store.js';
import { describeWorkspace, rebindWorkspace } from './engine/workspace-store.js';
import { createProjectContext, defaultSettings } from './project-store.mjs';

export const APP_ID = 'project-workbench';
import { readBoard, projectList, duplicates } from './engine/board.js';
export const VERSION = '1.4.0';
export const SETTINGS_ID = 'D-PROJECT-SETTINGS';
export const parse = (s, fallback = null) => { try { return JSON.parse(s); } catch { return fallback; } };
export const problem = (code, message) => Object.assign(new Error(message), { code });
export const defaultDataDirectory = () => join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ProjectWorkbench');
export function atomicJson(path, value) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8'); renameSync(temporary, path);
}
export function detectSharedRoot() {
  const base = join(homedir(), '.codex', 'plugins', 'cache', 'personal', 'project-shared-state');
  if (!existsSync(base)) return null;
  const versions = readdirSync(base).sort((a,b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const version of versions) {
    try {
      const config = JSON.parse(readFileSync(join(base, version, '.mcp.json'), 'utf8'));
      const root = Object.values(config.mcpServers || {}).find(v => v.env?.PROJECT_STATE_ROOT)?.env.PROJECT_STATE_ROOT;
      if (typeof root === 'string' && isAbsolute(root)) return resolve(root);
    } catch {}
  }
  return null;
}
function canonicalFolder(value) {
  if (typeof value !== 'string' || !isAbsolute(value) || !existsSync(value) || !statSync(value).isDirectory()) throw problem('WORKSPACE_NOT_FOUND', '请选择一个存在的项目文件夹。');
  return realpathSync.native(resolve(value));
}
const identityPath=p=>process.platform==='win32'?p.toLowerCase():p;
function samePath(a,b) { return identityPath(resolve(a)) === identityPath(resolve(b)); }
function keyFor(root, database, project) { return createHash('sha256').update([identityPath(root), identityPath(database), project].join('\0')).digest('hex').slice(0,24); }
function readProjects(databasePath) {
  if (!existsSync(databasePath)) return [];
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return projectList(db);
  } finally { db.close(); }
}

export class ProjectManager {
  constructor(options = {}) {
    this.dataDirectory = resolve(options.dataDirectory || defaultDataDirectory());
    mkdirSync(this.dataDirectory, {recursive:true});
    this.registryPath = join(this.dataDirectory, 'projects.json');
    const saved = parse(existsSync(this.registryPath) ? readFileSync(this.registryPath,'utf8') : '', null);
    if (saved === null && existsSync(this.registryPath)) throw problem('REGISTRY_INVALID', '项目列表文件无法读取。请保留原文件并检查备份，不会覆盖它。');
    this.registry = saved || {version:1,projects:[],lastProjectKey:null};
    this.contexts = new Map();
    const nativeRoot = options.storageRoot ? null : process.env.PROJECT_STATE_ROOT || detectSharedRoot();
    this.storageRoots = [...new Set([options.storageRoot || nativeRoot || join(this.dataDirectory,'workspaces'), ...(options.storageRoot ? [] : [join(this.dataDirectory,'workspaces')])].map(root=>resolve(root)))];
    const bootstrap = parse(existsSync(join(this.dataDirectory,'bootstrap.json')) ? readFileSync(join(this.dataDirectory,'bootstrap.json'),'utf8') : '', {});
    for (const e of bootstrap.entries || []) {
      if (!existsSync(e.workspaceRoot) || !existsSync(e.databasePath)) continue;
      const root=canonicalFolder(e.workspaceRoot), key=keyFor(root,resolve(e.databasePath),e.projectId);
      if(!this.registry.projects.some(p=>p.projectId===e.projectId && samePath(p.databasePath,e.databasePath))) this.registry.projects.push({...e,workspaceRoot:root,databasePath:resolve(e.databasePath),key});
    }
    this.discover();
    this.persist();
  }
  persist() { atomicJson(this.registryPath,this.registry); }
  discover() {
    const warnings=[], emptyWorkspaces=[];
    let workspaceCount=0, changed=false;
    for(const storageRoot of this.storageRoots){
      if(!existsSync(storageRoot)) continue;
      let folders, actualRoot;
      try { actualRoot=realpathSync.native(storageRoot);folders=readdirSync(storageRoot,{withFileTypes:true}); }
      catch { warnings.push('无法读取共享状态目录：'+storageRoot);continue; }
      for(const folder of folders){
        if(!folder.isDirectory() || folder.isSymbolicLink()) continue;
        const stateDirectory=join(storageRoot,folder.name), metadataPath=join(stateDirectory,'workspace.json'), databasePath=join(stateDirectory,'state.db');
        if(!existsSync(metadataPath)||!existsSync(databasePath)) continue;
        try{
          const actualDirectory=realpathSync.native(stateDirectory);
          if(!actualDirectory.toLowerCase().startsWith((actualRoot+sep).toLowerCase())) throw new Error('工作区目录超出共享状态位置。');
          const metadata=parse(readFileSync(metadataPath,'utf8'));
          if(!metadata || typeof metadata.rootPath!=='string' || !isAbsolute(metadata.rootPath)) throw new Error('工作区元数据无效。');
          const workspaceRoot=existsSync(metadata.rootPath)?canonicalFolder(metadata.rootPath):resolve(metadata.rootPath);
          const projects=readProjects(databasePath);workspaceCount++;
          if(!projects.length) emptyWorkspaces.push({name:metadata.name||basename(workspaceRoot),workspaceRoot});
          for(const project of projects){
            const key=keyFor(workspaceRoot,resolve(databasePath),project.projectId);
            const prior=this.registry.projects.find(p=>p.projectId===project.projectId && samePath(p.databasePath,databasePath));
            if (prior && prior.key!==key) {
              this.contexts.get(prior.key)?.store.close(); this.contexts.delete(prior.key);
              if(this.registry.lastProjectKey===prior.key) this.registry.lastProjectKey=key;
              delete prior.outputRoot;delete prior.snapshotPath;
              Object.assign(prior,{workspaceRoot,key}); changed=true;
            }
            if (prior) continue;
            this.registry.projects.push({key,workspaceRoot,databasePath:resolve(databasePath),projectId:project.projectId,name:project.name,discovered:true});
            changed=true;
          }
        }catch(error){warnings.push('未能读取工作区 '+folder.name+'：'+error.message);}
      }
    }
    this.environment={scope:'global',storageRoots:this.storageRoots,dataDirectory:this.dataDirectory,workbenchDirectory:resolve(dirname(fileURLToPath(import.meta.url)),'..'),workspaceCount,emptyWorkspaces,warnings};
    if(changed) this.persist();
  }
  context(key) {
    if(typeof key !== 'string' || !key) throw problem('PROJECT_REQUIRED','请先选择一个项目。');
    const entry=this.registry.projects.find(p=>p.key===key);
    if(!entry) throw problem('PROJECT_NOT_FOUND','此项目尚未连接，请从项目首页打开。');
    if(!existsSync(entry.databasePath)) throw problem('PROJECT_MISSING','项目文件夹或共享记录已移动，请重新选择项目文件夹。');
    const metadata=join(dirname(entry.databasePath),'workspace.json');
    if (existsSync(metadata)) {
      const current=parse(readFileSync(metadata,'utf8'));
      if (!current?.rootPath || !samePath(current.rootPath,entry.workspaceRoot)) throw problem('WORKSPACE_MOVED','路径已变更，请刷新首页。');
    }
    if(!this.contexts.has(key)) this.contexts.set(key,createProjectContext(new ProjectStateStore(entry.databasePath),entry));
    return this.contexts.get(key);
  }
  catalog() {
    this.discover();
    const projects=this.registry.projects.map(e=>{
      let info={key:e.key,name:e.name||e.initialSettings?.name||e.projectId,description:e.description||e.initialSettings?.description||'',workspaceRoot:e.workspaceRoot,projectId:e.projectId,taskCount:0,completedCount:0,missing:!existsSync(e.workspaceRoot)||!existsSync(e.databasePath)};
      if(existsSync(e.databasePath)){
        let db;
        try{
          db=new DatabaseSync(e.databasePath,{readOnly:true});
          db.exec('BEGIN DEFERRED');
          const project=db.prepare('SELECT revision,updated_at FROM projects WHERE project_id=?').get(e.projectId);
          if(!project) return null;
          const {settings,overview}=readBoard(db,e.projectId,defaultSettings(e),true);
          const {progress}=overview;
          info={...info,hasDatabase:true,canRebind:this.storageRoots.some(root=>samePath(root,dirname(dirname(e.databasePath))))
            && existsSync(join(dirname(e.databasePath),'workspace.json')),name:settings.name,description:settings.description || overview.goal || overview.recentWork || overview.description,aliases:settings.aliases,
            visibility:overview.visibility,previous:overview.previous,revision:project.revision,updatedAt:project.updated_at,
            taskCount:progress.count,completedCount:progress.done,percent:progress.percent,progressMode:progress.mode,
            blocked:progress.blocked,review:progress.review};
          db.exec('COMMIT');
        }catch{info.missing=true;}finally{db?.close();}
      }
      return info;
    }).filter(Boolean);
    const similar=duplicates(projects);
    for(const project of projects) project.similar=similar.get(project.key)||[];
    return {projects,lastProjectKey:this.registry.lastProjectKey,environment:this.environment};
  }
  inspect(value) {
    this.discover();
    const workspaceRoot=canonicalFolder(value);
    const known=this.registry.projects.filter(e=>samePath(e.workspaceRoot,workspaceRoot)&&existsSync(e.databasePath));
    const databases=[...new Set([...known.map(e=>e.databasePath),...this.storageRoots.map(root=>describeWorkspace(workspaceRoot,root).databasePath)])];
    for(const databasePath of databases){
      let projects;
      try{projects=readProjects(databasePath);}catch{throw problem('DATABASE_READ_ERROR','现有共享记录无法读取，已保留原文件。');}
      if(projects.length) return {workspaceRoot,databasePath,projects};
    }
    return {workspaceRoot,projects:[]};
  }
  register(entry) {
    const key=keyFor(entry.workspaceRoot,entry.databasePath,entry.projectId);
    if(!this.registry.projects.some(e=>e.key===key)) this.registry.projects.push({...entry,key});
    this.registry.lastProjectKey=key; this.persist();
    return {ok:true,projectKey:key,state:this.context(key).sync()};
  }
  open(body) {
    const found=this.inspect(body.workspaceRoot);
    if(!found.projects.length) return {ok:true,needsCreation:true,workspaceRoot:found.workspaceRoot,suggestedName:basename(found.workspaceRoot)};
    const active=found.projects.filter(p=>p.visibility==='active');
    if(!body.projectId&&active.length!==1) return {ok:true,needsProjectChoice:true,workspaceRoot:found.workspaceRoot,projects:found.projects};
    const selected=body.projectId ? found.projects.find(p=>p.projectId===body.projectId) : active[0];
    if(!selected) throw problem('PROJECT_NOT_FOUND','此文件夹内没有选择的项目。');
    return this.register({workspaceRoot:found.workspaceRoot,databasePath:found.databasePath,projectId:selected.projectId,name:selected.name});
  }
  create(body) {
    const workspaceRoot=canonicalFolder(body.workspaceRoot), name=String(body.name||'').trim(), goal=String(body.goal||'').trim();
    if(!name||name.length>120||goal.length>12000) throw problem('INVALID_INPUT','请填写合适的项目名称与目标。');
    const projectId=String(body.projectId||basename(workspaceRoot)).trim();
    if(!projectId||projectId.length>150) throw problem('INVALID_INPUT','项目名称过长。');
    const existing=this.inspect(workspaceRoot);
    if(existing.projects.some(p=>p.projectId===projectId)) throw problem('PROJECT_EXISTS','这个文件夹已经有项目，请使用“打开项目”。');
    const workspace=describeWorkspace(workspaceRoot,this.storageRoots[0]);
    const databasePath=existing.databasePath||workspace.databasePath;
    mkdirSync(workspace.stateDirectory,{recursive:true});
    const metadata=join(workspace.stateDirectory,'workspace.json');
    if(!existsSync(metadata)) writeFileSync(metadata,JSON.stringify({workspaceId:workspace.workspaceId,name:workspace.name,rootPath:workspace.rootPath,createdAt:new Date().toISOString()},null,2),'utf8');
    const entry={workspaceRoot,databasePath,projectId,name};
    const settings={...defaultSettings(entry),name,goal,description:body.description||''};
    const store=new ProjectStateStore(databasePath);
    try { store.configureProject({projectId,actorId:'user',settings,expectedRevision:0}); }
    finally{store.close();}
    return this.register(entry);
  }
  switch(key) { const context=this.context(key);this.registry.lastProjectKey=key;this.persist();return {ok:true,projectKey:key,state:context.sync()}; }
  rebind(body) {
    const entry=this.registry.projects.find(p=>p.key===body.projectKey);
    if (!entry || !existsSync(entry.databasePath) || !this.storageRoots.some(root=>samePath(root,dirname(dirname(entry.databasePath)))))
      throw problem('PROJECT_MISSING','请先核对共享记录的位置');
    const directory=dirname(entry.databasePath),root=canonicalFolder(body.workspaceRoot);
    if (!samePath(directory,realpathSync.native(directory))) throw problem('WORKSPACE_CONFLICT','请使用原工作区记录目录。');
    const preview=body.action==='rebind-preview';
    if (!preview && (body.confirmation!==entry.projectId || !body.previousRoot || !samePath(body.previousRoot,entry.workspaceRoot)))
      throw problem('CONFIRMATION_REQUIRED','请预览受影响的项目并核对项目编号。');
    if (this.registry.projects.some(p=>samePath(p.workspaceRoot,root) && !samePath(p.databasePath,entry.databasePath)))
      throw problem('WORKSPACE_CONFLICT','目标路径已关联其他记录库。');
    for (const storageRoot of this.storageRoots) {
      const target=describeWorkspace(root,storageRoot,{rebindFrom:directory});
      if(!samePath(target.databasePath,entry.databasePath) && existsSync(target.databasePath))
        throw problem('WORKSPACE_CONFLICT','目标路径已有其他项目。');
    }
    const context=this.context(body.projectKey);
    const db=context.store.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const projects=projectList(db).map(p=>({projectId:p.projectId,revision:p.revision,name:p.name}));
      if (!preview && JSON.stringify(body.projects)!==JSON.stringify(projects))
        throw problem('REVISION_CONFLICT','工作区已变更，请重新预览。');
      const result=rebindWorkspace({stateDirectory:directory,oldRoot:entry.workspaceRoot,newRoot:root,preview});
      db.exec('COMMIT');
      if (!preview) this.discover();
      return {ok:true,result:{...result,projects}};
    } catch (error) { if (db.isTransaction) db.exec('ROLLBACK');throw error; }
  }
  manage(body) {
    if (['rebind-preview','rebind'].includes(body.action)) return this.rebind(body);
    const context=this.context(body.projectKey);
    if (body.action!=='manage-project') {
      const source=this.registry.projects.find(e=>e.key===body.sourceKey);
      if (!source || !samePath(source.databasePath,context.entry.databasePath) || !samePath(source.workspaceRoot,context.entry.workspaceRoot))
        throw problem('PROJECT_SCOPE','仅能合并同一工作区内的项目。');
      body={...body,sourceId:source.projectId};
    }
    const result=context.manageProject(body);
    if (result.result.purged) {
      context.store.close();
      this.contexts.delete(body.projectKey);
      this.registry.projects=this.registry.projects.filter(e=>e.key!==body.projectKey);
      if (this.registry.lastProjectKey===body.projectKey) this.registry.lastProjectKey=null;
      this.persist();
    }
    return result;
  }
  details(key,options) { return this.context(key).details(options); }
  state(key,revision) {
    if(!key) return {needProject:true,project:null,projectKey:null,tasks:[],decisions:[],events:[],operations:[],artifacts:[],phases:[],settings:{phases:[]},internalDecisionIds:[],revision:0,rules:'',canEdit:false,readAt:new Date().toISOString()};
    const context=this.context(key);
    return context.unchanged(revision)?{projectKey:key,revision,unchanged:true}:context.sync();
  }
  change(body) { return {ok:true,...this.context(body.projectKey).mutate(body)}; }
  close() { for(const c of this.contexts.values())c.store.close();this.contexts.clear(); }
}
