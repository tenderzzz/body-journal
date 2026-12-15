import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FoodCatalog } from '../electron/core/nutrition';
import { HealthStore } from '../electron/core/store';
import { availableBuild } from '../electron/core/device-folder';
import { compareVersions,exchangeVersions } from '../src/shared/device-version';
import { buildQuickMealOptions,pickQuickMeal,materializePicks,recipesForSave,foodPresetToIngredient } from '../src/shared/quick-meals';
import { adjustMeal,withPredictions,previousPredictions } from '../src/shared/meal-log';
import { personalReport } from '../src/shared/evaluation';
import { beginWorkout,finishWorkout,priorSessions,compareSet,workoutAnalysis,workoutText } from '../src/shared/repeat-training';
import { detailOf } from '../src/shared/record-detail';
import { healthRecord } from '../src/mobile/analysis';
import type { HealthRecord,Ingredient,SetEntry } from '../src/shared/types';

const catalog=new FoodCatalog([]);
const range=(n:number)=>({low:n,high:n});
function food(grams:number):Ingredient {
  return {name:'鸡胸肉',foodId:null,grams:range(grams),assumption:'估计',nutrition:{source:'label',basis:'测试',
    per100g:{kcal:range(200),protein:range(20),carbs:range(0),fat:range(5)}}};
}
const at='2026-11-01T10:20:30.000Z';
function meal():HealthRecord {
  return {kind:'meal',text:'麻辣香锅',occurredAt:at,timezone:'Asia/Shanghai',id:randomUUID(),
    revision:1,createdAt:at,updatedAt:at,deleted:false,attachments:[],body:null,status:'ready',source:'manual',
    analysis:{at,summary:'估算',assumptions:[],questions:[],ingredients:[food(200)],engine:'gemini'}};
}
function temp(t:test.TestContext) {
  const dir=mkdtempSync(path.join(tmpdir(),'bj-check-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const phoneCopy=(r:HealthRecord)=>healthRecord({id:r.id,kind:r.kind,occurredAt:r.occurredAt,timezone:r.timezone,
  text:r.text,deleted:r.deleted,photos:[],portions:r.userPortions??[],detail:detailOf(r)});

test('usual recipe remains stable across a large meal, a separate drink and an explicit change in a backdated capture',t=>{
  const root=temp(t),s=new HealthStore(root,catalog,path.join(root,'inbox'),false);
  t.after(()=>s.close());
  const capture=(day:number)=>s.importEnvelope({version:1,id:randomUUID(),kind:'meal',timezone:'Asia/Shanghai',
    text:'麻辣香锅',occurredAt:new Date(Date.UTC(2026,10,day,4)).toISOString()}).record;
  for(const day of [1,2])s.applyAnalysis(capture(day).id,{summary:'香锅',ingredients:[food(day===1?300:500)]},'local',1,true);
  function get(){
    return buildQuickMealOptions({records:s.records().map(phoneCopy),dishes:s.commonDishes(),catalog})[0];
  }
  const option=get();
  assert.equal(option.macros?.kcal.low,600);
  assert.equal(option.last?.macros.kcal.low,1000);
  const p=pickQuickMeal(option.id,option.name,option.ingredients);
  p.scale=2;
  const drink=pickQuickMeal('food:drink','饮料',[{...food(100),name:'饮料'}]);
  const first=materializePicks([p,drink],1,catalog);
  const recipes=recipesForSave([option],[p,drink],first.ingredients);
  const saved=s.applyAnalysis(capture(5).id,{summary:'快选',ingredients:first.ingredients},'local',1,true,undefined,recipes);
  assert.equal(saved.analysis?.macros?.kcal.low,1400);
  assert.equal(get().macros?.kcal.low,600);
  assert.equal(get().last?.macros.kcal.low,1200);
  assert.equal(get().last?.items.length,1);
  const next=pickQuickMeal(option.id,option.name,option.ingredients);
  next.scale=1.25;next.promote=true;
  const items=materializePicks([next],1,catalog).ingredients;
  const pinned=s.applyAnalysis(capture(4).id,{summary:'更新平常份',ingredients:items},'local',1,true,undefined,recipesForSave([get()],[next],items));
  assert.equal(get().macros?.kcal.low,750);
  assert.equal(get().last?.macros.kcal.low,1200);
  s.adjustMeal(pinned.id,pinned.revision,{index:0,amount:222});
  assert.equal(get().macros?.kcal.low,750);
  assert.throws(()=>s.adjustMeal(pinned.id,pinned.revision,{index:0,amount:333}),/更新/);
  assert.equal(s.record(saved.id).analysis?.macros?.kcal.low,1400);
});

test('weighing uses the model estimate before local corrections, is opt-in, round trips and supports removal',t=>{
  const dir=temp(t),s=new HealthStore(dir,catalog,path.join(dir,'inbox'),false);
  t.after(()=>s.close());
  const r=s.importEnvelope({version:1,id:randomUUID(),kind:'meal',text:'鸡胸肉',occurredAt:at,timezone:'Asia/Shanghai'}).record;
  const a=s.applyAnalysis(r.id,{summary:'鸡胸肉',ingredients:[food(200)]},'gemini',1,false,{provider:'gemini',model:'test',promptVersion:'1'});
  assert.equal(previousPredictions(a).length,1);
  const corrected=s.adjustMeal(r.id,a.revision,{index:0,amount:160});
  assert.equal(personalReport([corrected]).count,0);
  const b=s.adjustMeal(r.id,corrected.revision,{index:0,amount:150,reference:'weighed'});
  const sync=phoneCopy(b);
  assert.equal(sync.analysis?.macros?.kcal.low,300);
  assert.equal(sync.mealLog?.checks?.[0].estimates[0].range.high,200);
  assert.equal(sync.mealLog?.checks?.[0].actual,150);
  assert.equal(sync.mealLog?.checks?.[0].estimates[0].model,'gemini · test');
  assert.equal(personalReport([sync]).foods[0].bias,1/3);
  const again=adjustMeal(sync,{index:0,amount:170,reference:'label'},catalog);
  assert.equal(personalReport([again]).count,1);
  assert.equal(personalReport([{...again,deleted:true}]).count,0);
  assert.equal(personalReport([adjustMeal(again,{index:0,remove:again.mealLog!.checks![0].key},catalog)]).count,0);
  assert.throws(()=>adjustMeal(sync,{index:0,amount:-2},catalog));
  assert.throws(()=>adjustMeal(sync,{index:4,amount:100},catalog));
});

test('direct edits preserve ml and partial consumption, never assume water density',()=>{
  const r=meal();
  const milk=foodPresetToIngredient({name:'牛奶',labelBasis:{quantity:100,unit:'ml'},perServing:{kcal:60,protein:3,carbs:5,fat:3}});
  r.analysis!.ingredients=[{...milk,consumedFraction:range(0.5)}];
  const next=adjustMeal(r,{index:0,amount:550},catalog);
  assert.deepEqual(next.analysis?.ingredients?.[0].amount,{low:550,high:550,unit:'ml'});
  assert.equal(next.analysis?.macros?.kcal.low,165);
  assert.equal(next.analysis?.ingredients?.[0].grams.high,0);
  assert.throws(()=>adjustMeal(r,{index:0,amount:550,reference:'label'},catalog),/没有/);
});

test('photo comparison pairs the same food, meal and model and excludes unpaired observations',()=>{
  const r=meal();
  r.mealLog=withPredictions({...r,analysis:null},r.analysis!,false);
  const second={...r.analysis!,ingredients:[food(165)]};
  r.mealLog=withPredictions(r,second,true);
  r.mealLog=withPredictions(r,{...second,engine:'deepseek'},false);
  const check=adjustMeal(r,{index:0,amount:150,reference:'weighed'},catalog);
  const stats=personalReport([check]);
  assert.equal(stats.count,1);
  assert.equal(stats.models.length,2);
  assert.deepEqual(stats.paired,[{model:'gemini',n:1,text:1/3,photo:0.1}]);
  assert.equal(stats.stable.length,0);
  const stable=[check,{...check,id:'second'},{...check,id:'third'}];
  assert.equal(personalReport(stable).stable.length,1);
  assert.deepEqual(personalReport(stable).recipes,[{title:'麻辣香锅',n:3}]);
  const incomplete={...stable[0],analysis:{...stable[0].analysis!,ingredients:[food(150),{...food(50),name:'蔬菜'}]}};
  assert.deepEqual(personalReport([incomplete,...stable.slice(1)]).recipes,[]);
});

test('repeat training expands sets without silently completing them or copying previous pain or effort',t=>{
  const dir=temp(t),s=new HealthStore(dir,catalog,path.join(dir,'inbox'),false);
  t.after(()=>s.close());
  const row:SetEntry={exercise:'杠铃卧推',kg:45,reps:10,sets:3,confirmed:true,loadBasis:'total',pain:'旧记录',rir:2};
  const r:HealthRecord={...meal(),kind:'training',text:'练胸',analysis:{...meal().analysis!,ingredients:undefined,
    sets:[row,{...row,exercise:'上斜哑铃卧推',loadBasis:'per_hand',kg:16,sets:1}],training:{part:'chest',completion:'completed'}}};
  const incomplete:HealthRecord={...r,analysis:{...r.analysis!,training:{part:'chest',completion:'planned'}}};
  assert.equal(priorSessions([incomplete,{...r,deleted:true},{...r,status:'pending'}]).length,0);
  assert.equal(priorSessions([r],Date.parse(at)).length,0);
  const draft=beginWorkout(priorSessions([r])[0]);
  assert.equal(draft.rows.length,4);
  assert.equal(finishWorkout(draft),undefined);
  draft.rows[1].done=true;draft.rows[1].reps='9';draft.rows[1].kg='47.5';
  draft.rows[3].done=true;
  assert.equal(compareSet(draft.rows[1]),'+2.5 kg · -1 次');
  const w=finishWorkout(draft)!;
  assert.equal(w.sets.length,2);
  assert.equal(w.sets[0].pain,undefined);
  assert.equal(w.sets[0].rir,undefined);
  assert.equal(w.sets[1].loadBasis,'per_hand');
  const entry=s.importEnvelope({id:randomUUID(),version:1,kind:'training',text:workoutText(w,''),occurredAt:at,timezone:r.timezone}).record;
  const saved=phoneCopy(s.applyAnalysis(entry.id,workoutAnalysis(w),'local',entry.revision));
  assert.deepEqual(saved.analysis?.sets?.map(i=>[i.kg,i.reps,i.sets]),[[47.5,9,1],[16,10,1]]);
  assert.equal(saved.analysis?.training?.completion,'completed');
  draft.rows[1].reps='-1';assert.equal(finishWorkout(draft),undefined);
});

test('version read is independent of failed upload, retries and advertises only approved release fields to capable peers',async t=>{
  const dir=temp(t),archive=randomUUID(),mac={archive,device:randomUUID(),platform:'mac' as const,version:'0.10.0'};
  const phone={archive,device:randomUUID(),platform:'iphone' as const,version:'0.10.0',build:'17'};
  const info={version:'0.10.0',iosBuild:'17',at,notes:'测试说明'};
  writeFileSync(path.join(dir,'installer-folder.txt'),dir);
  mkdirSync(path.join(dir,'release'));
  writeFileSync(path.join(dir,'release/build.json'),JSON.stringify({...info,private:'do not send'}));
  assert.equal(availableBuild(dir),undefined);
  for(const name of ['身体手记-mac-arm64.zip','BodyJournal-iPhone.ipa'])writeFileSync(path.join(dir,'release',name),'test');
  assert.deepEqual(availableBuild(dir),info);
  assert.ok(compareVersions(mac.version,'0.9.11')>0);
  const files=new Map<string,string>();
  const folder={write:async(name:string,data:string)=>{files.set(name,data);},read:async(name:string)=>files.get(name)!};
  const first=await exchangeVersions({...mac,available:info},folder,[]);
  assert.equal(first.sent?.available,undefined);
  const old=await exchangeVersions(phone,folder,[...files.keys()]);
  const fail=await exchangeVersions({...mac,available:info},{...folder,write:async()=>{throw Error('offline');}},[...files.keys()],first);
  assert.equal(fail.writeFailed,true);
  assert.equal(fail.sent,first.sent);
  assert.deepEqual(fail.peer,old.sent);
  const next=await exchangeVersions({...mac,available:info},folder,[...files.keys()],fail,new Date(Date.now()+200));
  const result=await exchangeVersions(phone,folder,[...files.keys()],old);
  assert.deepEqual(result.peer?.available,info);
  assert.equal(next.writeFailed,undefined);
});
