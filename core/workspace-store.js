import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync, statSync, renameSync } from "node:fs";
import { dirname, basename, join, resolve } from "node:path";
import { ProjectStateStore, StateError } from "./store.js";

function requireWorkspaceRoot(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new StateError(
      "WORKSPACE_REQUIRED",
      "workspaceRoot is required when PROJECT_STATE_DB is not configured",
    );
  }
  return value.trim();
}

function canonicalWorkspaceRoot(workspaceRoot) {
  const absolute = resolve(requireWorkspaceRoot(workspaceRoot));
  try {
    if (!statSync(absolute).isDirectory()) throw new StateError("WORKSPACE_NOT_FOUND","请选择项目文件夹");
    return realpathSync.native(absolute);
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    throw new StateError("WORKSPACE_NOT_FOUND", `workspace does not exist: ${absolute}`);
  }
}

function workspaceSlug(rootPath) {
  const cleaned = basename(rootPath)
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/[. ]+$/g, "")
    .slice(0, 48);
  return cleaned || "workspace";
}

// A moved leaf cannot be realpathed, but its surviving ancestors still can.
// This preserves Windows short-name and junction aliases during recovery.
function recoveryIdentity(value) {
  let ancestor = resolve(value);
  const missing = [];
  while (true) {
    try { ancestor = realpathSync.native(ancestor); break; }
    catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
      const parent = dirname(ancestor);
      if (parent === ancestor) break;
      missing.unshift(basename(ancestor));
      ancestor = parent;
    }
  }
  const canonical = join(ancestor, ...missing);
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}
const normalized = recoveryIdentity;
function metadataOf(stateDirectory) {
  try { return JSON.parse(readFileSync(join(stateDirectory,'workspace.json'),'utf8')); }
  catch { return null; }
}
function retainedWorkspace(rootPath,dataRoot) {
  const matches=[];
  for (const entry of existsSync(dataRoot)?readdirSync(dataRoot,{withFileTypes:true}):[]) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const stateDirectory=join(resolve(dataRoot),entry.name), m=metadataOf(stateDirectory);
    if (typeof m?.rootPath!=='string' || normalized(m.rootPath)!==normalized(rootPath)) continue;
    const databasePath=join(stateDirectory,'state.db');
    if (!existsSync(databasePath)) continue;
    matches.push({workspaceId:entry.name,name:basename(m.rootPath),rootPath:m.rootPath,stateDirectory,databasePath});
  }
  if (matches.length>1) throw new StateError('WORKSPACE_CONFLICT','此路径对应多个记录库，请先核对工作区');
  return matches[0];
}

export function describeWorkspace(workspaceRoot, dataRoot, {rebindFrom} = {}) {
  const rootPath = canonicalWorkspaceRoot(workspaceRoot);
  const identity = process.platform === "win32"
    ? rootPath.replaceAll("\\", "/").toLowerCase()
    : rootPath;
  const hash = createHash("sha256").update(identity).digest("hex").slice(0, 12);
  const name = basename(rootPath);
  const workspaceId = `${workspaceSlug(rootPath)}-${hash}`;
  const stateDirectory = join(resolve(dataRoot), workspaceId);
  const old = metadataOf(stateDirectory);
  if (old && (!rebindFrom || normalized(stateDirectory)!==normalized(rebindFrom)) && typeof old.rootPath==='string' && normalized(old.rootPath)!==normalized(rootPath)) {
    const retained=retainedWorkspace(rootPath,dataRoot);
    if (retained) return retained;
    throw new StateError('WORKSPACE_MOVED','该工作区已重新关联，请使用新的项目路径',{rootPath:old.rootPath});
  }
  if (!existsSync(join(stateDirectory,'state.db'))) {
    const retained=retainedWorkspace(rootPath,dataRoot);
    if (retained) return retained;
  }
  return {
    workspaceId,
    name,
    rootPath,
    stateDirectory,
    databasePath: join(stateDirectory, "state.db"),
  };
}

function ensureWorkspaceMetadata(workspace) {
  mkdirSync(workspace.stateDirectory, { recursive: true });
  const metadataPath = join(workspace.stateDirectory, "workspace.json");
  try {
    writeFileSync(metadataPath, `${JSON.stringify({
      workspaceId: workspace.workspaceId,
      name: workspace.name,
      rootPath: workspace.rootPath,
      createdAt: new Date().toISOString(),
    }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
}

// A rebind changes only the location in metadata. The SQLite file, stable id,
// archived projects, original source files and exports all stay where they are.
export function rebindWorkspace({stateDirectory,oldRoot,newRoot,preview=true}) {
  const metadata=metadataOf(stateDirectory);
  if (typeof metadata?.rootPath!=='string' || normalized(metadata.rootPath)!==normalized(oldRoot)
      || !existsSync(join(stateDirectory,'state.db'))) throw new StateError('WORKSPACE_CONFLICT','工作区绑定已变化，请重新预览');
  const rootPath=canonicalWorkspaceRoot(newRoot);
  if (normalized(oldRoot)===normalized(rootPath)) throw new StateError('INVALID_INPUT','请选择新的项目目录');
  const dataRoot=resolve(stateDirectory,'..');
  const destination=describeWorkspace(rootPath,dataRoot,{rebindFrom:stateDirectory});
  if (normalized(destination.stateDirectory)!==normalized(stateDirectory) &&
      (existsSync(destination.databasePath) || existsSync(join(destination.stateDirectory,'workspace.json'))))
    throw new StateError('WORKSPACE_CONFLICT','目标目录已有其他共享记录，不能覆盖');
  const result={workspaceId:basename(stateDirectory),rootPath,previousRoot:metadata.rootPath};
  if (preview) return result;
  const file=join(stateDirectory,'workspace.json'),temp=file+'.'+randomUUID()+'.tmp';
  writeFileSync(temp,JSON.stringify({...metadata,...result,name:basename(rootPath),movedAt:new Date().toISOString()},null,2)+'\n','utf8');
  renameSync(temp,file);
  return result;
}

export function assertBinding(workspace) {
  if (!workspace) return;
  const metadata=metadataOf(workspace.stateDirectory);
  if (typeof metadata?.rootPath!=='string'||normalized(metadata.rootPath)!==normalized(workspace.rootPath))
    throw new StateError('WORKSPACE_MOVED','工作区绑定已变更，请重新打开会话');
}

export class WorkspaceStoreRouter {
  constructor({ dbPath = null, dataRoot = null, defaultWorkspaceRoot = null } = {}) {
    this.dbPath = dbPath;
    this.dataRoot = resolve(dataRoot ?? join(process.cwd(), "data", "workspaces"));
    this.defaultWorkspaceRoot = defaultWorkspaceRoot;
    this.stores = new Map();
    this.directStore = dbPath ? new ProjectStateStore(dbPath) : null;
  }

  open(workspaceRoot = null) {
    if (this.directStore) {
      return { store: this.directStore, workspace: null };
    }

    const root = workspaceRoot ?? this.defaultWorkspaceRoot;
    let workspace;
    try {
      workspace = describeWorkspace(root, this.dataRoot);
    } catch (error) {
      if (error.code !== 'WORKSPACE_NOT_FOUND') throw error;
      const match=retainedWorkspace(root,this.dataRoot);
      if (!match) throw error;
      workspace = {...match,recovered:true};
    }
    ensureWorkspaceMetadata(workspace);
    let store = this.stores.get(workspace.workspaceId);
    if (!store) {
      store = new ProjectStateStore(workspace.databasePath);
      this.stores.set(workspace.workspaceId, store);
    }
    return { store, workspace };
  }

  close() {
    this.directStore?.close();
    for (const store of this.stores.values()) store.close();
    this.stores.clear();
  }
}
