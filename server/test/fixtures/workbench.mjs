import {pathToFileURL} from 'node:url';
const {createWorkbench}=await import(pathToFileURL(resolve(process.env.WORKBENCH_APP||'workbench/app','server.mjs')));
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {WorkspaceStoreRouter} from '../../src/workspace-store.js';
const root=mkdtempSync(join(process.argv[2],'ui-'));
const workspaceRoot=join(root,'美食工作室');
mkdirSync(workspaceRoot);
const dataRoot=join(root,'store');
const router=new WorkspaceStoreRouter({dataRoot});
const {store}=router.open(workspaceRoot);
const projectId='美食',actorId='user';
const p={projectId,actorId};
store.withConversation({conversationId:'thread-a',conversationTitle:'菜单试做'},()=>store.applyBatch({...p,expectedRevision:0,ops:[
  {op:'configureProject',actorId,settings:{goal:'周末晚餐 · 为四人试做一份江南菜单',description:'整理选菜、采购与试吃反馈，确认最终菜单。',phases:[{id:'P1',name:'设计菜单',text:'选定菜品与预算。'},{id:'P2',name:'试做与反馈'}],handoff:{current:'安排试吃',results:'已确认四道菜',next:'核对采购清单'}}},
  {op:'createTask',taskId:'T-01',goal:'确认三菜一汤与预算',acceptanceCriteria:['给出菜单'],options:{phaseId:'P1'}},
  {op:'completeTask',taskId:'T-01',actorId,evidence:['给出菜单']},
  {op:'createTask',taskId:'T-02',goal:'核对采购清单和食材用量',acceptanceCriteria:['清单完整'],options:{phaseId:'P1',priority:4,milestone:true}},
  {op:'createTask',taskId:'T-03',goal:'完成试做和用时记录',acceptanceCriteria:['保留记录'],options:{phaseId:'P2',dependsOn:['T-02']}},
  {op:'createTask',taskId:'T-04',goal:'收集试吃意见',acceptanceCriteria:['记录四人反馈']},
  {op:'recordDecision',subject:'菜单风格',decision:'少油少盐，兼顾季节与口味。',actorId},
  {op:'observeArtifact',path:'菜单.md',contentHash:'first',actorId},
  {op:'recordOperation',tool:'check',target:'菜单.md',args:{},status:'succeeded',actorId}
]}));
store.withConversation({conversationId:'thread-b',conversationTitle:'选材讨论'},()=>store.recordContribution({...p,category:'finding',
  title:'新鲜食材的选择',summary:'菜市场周末有新到的冬笋，可实地比较价格。',refs:['研究/食材记录.md','https://example.org/market']}));
store.createTask({...p,projectId:'美食-备选',taskId:'T-02',goal:'收集备选食谱',acceptanceCriteria:['三份']});
store.createTask({...p,projectId:'旧项目',taskId:'T-001',goal:'完成归档测试'});
for(let n=0;n<105;n++)store.observeArtifact({...p,path:'档案/图册'+n+'.md',contentHash:'v1',summary:'图册参考'});
store.recordDecision({...p,subject:'长内容验证',decision:'完整内容'.repeat(100)+'末尾标记',evidence:['原始依据']});
store.recordOperation({...p,operationId:'unclosed',target:'检查食材',tool:'sample',status:'started',args:{}});
router.close();
const app=await createWorkbench({storageRoot:dataRoot,dataDirectory:join(root,'desk'),publishRunning:false,skipNativeOpen:true});
writeFileSync(join(root,'ready.txt'),app.baseUrl,'utf8');
console.log(app.baseUrl);
process.stdin.resume(); process.stdin.on('end',async()=>{await app.close();});
