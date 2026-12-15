import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parseTraining} from '../electron/core/parser';
import {estimateDay,evaluateExpenditureCalibration,refs} from '../src/shared/energy';
import {computeStats,needsAnalysis} from '../src/shared/stats';
import {HealthStore} from '../electron/core/store';
import {FoodCatalog} from '../electron/core/nutrition';
import type {HealthRecord,EnergyProfile,DailyEnergyInput} from '../src/shared/types';

const date='2026-10-15',stamp=date+'T18:00:00+08:00',zone='Asia/Shanghai';
const profile:EnergyProfile={id:'synthetic-profile',createdAt:stamp,effectiveDate:date,age:30,heightCm:180,sex:'male',activity:'seated',strengthMinutes:{low:45,high:60},strengthPerWeek:3,runMinutes:30,runPerWeek:1,runPace:360,generalAdult:true,usualSteps:3000};
function entry(id:string,patch:Partial<HealthRecord>):HealthRecord{return {id,kind:'training',occurredAt:stamp,timezone:zone,text:'',attachments:[],body:null,analysis:null,status:'ready',revision:1,createdAt:stamp,updatedAt:stamp,deleted:false,source:'synthetic',...patch};}
function estimate(record:HealthRecord,input:Partial<DailyEnergyInput>={}){
 const weight=entry('synthetic-weight',{kind:'body',body:{weightKg:80},occurredAt:date+'T08:00:00+08:00'});
 return estimateDay(date,zone,[weight,record],profile,{date,timezone:zone,steps:9000,stepsScope:'all',stepCoverage:'full',mealComplete:false,activityComplete:true,mealSources:[],activitySources:refs([record]),updatedAt:stamp,...input},null);
}
function incline(){return entry('synthetic-cardio',{text:'跑步机爬坡 坡度12% 1.8km 24min',analysis:{summary:'合成有氧结果',questions:[],assumptions:[],run:{km:1.8,minutes:24,terrain:'hilly',completion:'completed'},engine:'local',at:stamp}});}

test('incline treadmill input is locally retained as cardio with separate strength and grade units',()=>{
 const a=parseTraining('腿：\n跑步机爬坡 坡度12% 1.8km 24min\n深蹲 50kg 3x8')!;
 assert.equal(a.run!.activity,'incline');assert.equal(a.run!.inclinePercent,12);assert.equal(a.run!.inclineSource,'reported');
 assert.equal(a.training!.durationMinutes,undefined);assert.equal(a.sets![0].sets,3);
 const assumed=parseTraining('跑步机爬坡 坡度12 1.8km 24min')!;assert.equal(assumed.run!.inclineSource,'assumed');
 const degrees=parseTraining('跑步机爬坡 坡度10度 1.8km 24min')!;assert.ok(Math.abs(degrees.run!.inclinePercent!-17.6327)<.001);
 assert.equal(parseTraining('非训练步行距离2km')?.run,undefined);
 const planned=parseTraining('计划爬坡步行1.8km 24min')!;assert.equal(planned.run!.completion,'planned');
});
test('incline expenditure uses speed and grade and its step interval reaches the residual walking correction',()=>{
 const result=estimate(incline()),cardio=result.workouts.find(w=>w.kind==='run')!;
 assert.ok(cardio);assert.match(cardio.basis,/ACSM|爬坡/);assert.equal(cardio.method,'acsm-walking');
 const gross=(3.5+.1*75+1.8*75*.12)*80/200*24;
 assert.ok(Math.abs(cardio.extra.low-(gross-result.baseline!.high*24/1440))<1e-8);
 const walking=result.walking!,deduction=walking.deductions![0];
 assert.equal(deduction.method,'distance');assert.ok(deduction.range!.low<deduction.range!.high);
 assert.ok(walking.nonTrainingStepRange!.low<walking.nonTrainingStepRange!.high);assert.equal(walking.pending,undefined);
 const low=(9000-3000)*(.35*180/100)/1000-1.8;
 const high=(9000-3000)*(.45*180/100)/1000-1.8;
 assert.ok(Math.abs(walking.correction!.low-.5*80*low)<1e-8);assert.ok(Math.abs(walking.correction!.high-.5*80*high)<1e-8);
});
test('reported steps and cadence take precedence, and excluding treadmill steps leaves the full daily count',()=>{
 const r=incline();r.analysis!.run={...r.analysis!.run,steps:2400};let result=estimate(r);assert.equal(result.walking!.nonTrainingSteps,6600);assert.equal(result.walking!.deductions![0].method,'reported');
 r.analysis!.run={...r.analysis!.run,steps:undefined,cadence:100};result=estimate(r);assert.equal(result.walking!.nonTrainingSteps,6600);assert.equal(result.walking!.deductions![0].method,'cadence');
 r.analysis!.run!.stepsIncluded=false;result=estimate(r);assert.equal(result.walking!.nonTrainingSteps,9000);assert.equal(result.walking!.deductions!.length,0);assert.ok(result.workouts.length);
});
test('unknown uphill grade, partial totals and cross-midnight cardio retain pending evidence',()=>{
 const r=incline();r.text='户外爬坡步行1.8km 24min';const unknown=estimate(r);assert.ok(unknown.missing.some(m=>/坡度/.test(m)));assert.ok(!unknown.workouts.length);
 assert.equal(estimate(incline(),{stepCoverage:'partial'}).walking!.pending,'partial');
 const cross=incline();cross.occurredAt=date+'T23:55:00+08:00';assert.equal(estimate(cross).walking!.pending,'overlap');
});
test('migration corrects legacy incline once, preserves raw input and strength, and survives backup and overrides',t=>{
 const root=mkdtempSync(path.join(tmpdir(),'bodyjournal-cardio-'));const store=new HealthStore(root,new FoodCatalog([]),root+'/inbox',false);
 t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const r=store.importEnvelope({version:1,id:'synthetic-incline',kind:'training',text:'跑步机爬坡 坡度12 1.8km 24min\n卧推 50kg 3x8',occurredAt:stamp,timezone:zone}).record;
 const legacy=JSON.parse(JSON.stringify({...r,analysis:{...r.analysis!,run:{km:1.8,minutes:24,terrain:'hilly',completion:'completed'}}}));
 store.db.prepare('UPDATE records SET doc=? WHERE id=?').run(JSON.stringify(legacy),r.id);
 assert.equal(store.migrateCardio(),1);const fixed=store.record(r.id);
 assert.equal(fixed.text,r.text);assert.deepEqual(fixed.analysis!.sets,legacy.analysis!.sets);assert.equal(fixed.analysis!.run!.activity,'incline');assert.equal(store.migrateCardio(),0);
 const corrected=store.updateActivity({id:r.id,revision:fixed.revision,run:{inclinePercent:8,stepsIncluded:false}});
 assert.equal(corrected.analysis!.run!.inclinePercent,8);
 const again=store.applyAnalysis(r.id,{...corrected.analysis!,run:{...corrected.analysis!.run!,inclinePercent:12,stepsIncluded:true}},'local',corrected.revision);assert.equal(again.analysis!.run!.inclinePercent,8);assert.equal(again.analysis!.run!.stepsIncluded,false);
 const file=path.join(root,'roundtrip.bodyjournal');store.backup(file);store.restoreFile(file);assert.equal(store.record(r.id).analysis!.run!.stepsIncluded,false);
});

test('swimming logs preserve actual and elapsed time, meters, and completion independently of strength',()=>{
 const swim=parseTraining('游泳一个半小时，轻松，蛙泳')!;
 assert.equal(swim.run!.activity,'swimming');
 assert.equal(swim.run!.swimStroke,'breaststroke');
 assert.equal(swim.run!.elapsedMinutes,90);
 assert.equal(swim.run!.minutes,undefined);
 assert.equal(swim.run!.effort,'轻松');
 assert.equal(swim.run!.completion,'completed');
 assert.equal(swim.training!.durationMinutes,undefined);
 assert.deepEqual(swim.questions,[]);

 const mixed=parseTraining('游泳总时长 1小时20分钟\n实际游动 45 分钟\n自由泳 1,250 米\n卧推 45kg 3x8')!;
 assert.equal(mixed.run!.elapsedMinutes,80);
 assert.equal(mixed.run!.minutes,45);
 assert.equal(mixed.run!.km,1.25);
 assert.equal(mixed.run!.swimStroke,'freestyle');
 assert.equal(mixed.sets![0].sets,3);
 assert.equal(parseTraining('计划：\n游泳90分钟')!.run!.completion,'planned');
 assert.equal(parseTraining('游泳90分钟，后来取消游泳')!.run!.completion,'unknown');
});

function swimRecord(text:string) {
 return entry('synthetic-swim',{text,analysis:parseTraining(text)});
}

test('explicit swim time uses MET net of the same baseline with no step deduction or extra rest discount',()=>{
 const text='自由泳800米，实际游动30分钟，总时长50分钟';
 const result=estimate(swimRecord(text)), swim=result.workouts[0];
 assert.equal(result.walking!.nonTrainingSteps,9000);
 assert.deepEqual(result.walking!.deductions,[]);
 assert.equal(result.activityComplete,true);
 assert.equal(swim.method,'met');
 assert.equal(swim.assumed,false);
 assert.deepEqual(swim.minutes,{low:30,high:30});
 assert.deepEqual(swim.met,{low:5.8,high:5.8});
 const gross=5.8*3.5*80/200*30;
 assert.equal(swim.gross!.low,gross);
 assert.ok(Math.abs(swim.extra.low-(gross-result.baseline!.high*30/1440))<1e-8);
 const reported=estimate(swimRecord(text+'，活动热量 270 kcal，总热量 310 kcal'));
 assert.equal(reported.workouts.length,1);
 assert.equal(reported.workouts[0].method,'app-active');
 assert.deepEqual(reported.workouts[0].minutes,{low:30,high:50});
 assert.deepEqual(reported.workouts[0].comparison?.formula,swim.extra);
});

test('elapsed-only swimming uses visible scenarios, leaves source untouched and honors manual gaps',()=>{
 const record=swimRecord('蛙泳一个半小时，强度不大'), before=structuredClone(record);
 const result=estimate(record), swim=result.workouts[0];
 assert.equal(result.activityComplete,true);
 assert.equal(result.walking!.nonTrainingSteps,9000);
 assert.equal(swim.assumed,true);
 assert.deepEqual(swim.minutes,{low:45,high:67.5});
 assert.deepEqual(swim.met,{low:5.3,high:5.3});
 assert.match(swim.basis,/蛙泳.*休闲.*50%–75%.*45–67.5/);
 assert.ok(Math.abs(swim.extra.high-(5.3*3.5*80/200-result.baseline!.low/1440)*67.5)<1e-8);
 assert.equal(swim.gross!.high,5.3*3.5*80/200*67.5);
 assert.deepEqual(record,before);
 assert.equal(estimate(record,{activityComplete:false,autoCoverage:false}).activityComplete,false);
 const total=estimate(swimRecord('蛙泳90分钟，总热量 390 kcal')).workouts[0];
 assert.equal(total.method,'app-total');
 assert.equal(total.assumed,false);
 assert.equal(total.comparison?.formula,null);
 assert.doesNotMatch(total.basis,/50%/);
 const unclear=estimate(swimRecord('蛙泳90分钟，消耗 300 kcal')).workouts[0];
 assert.equal(unclear.comparison?.selected,'formula');
 assert.equal(unclear.assumed,true);
});

test('calibration identifies provisional swimming days without overriding exclusions',()=>{
 const sample=(text:string,activityComplete=true)=>{
  const d=estimate(swimRecord(text),{autoCoverage:false,mealComplete:true,activityComplete});
  const intake={...d.intake,complete:true,kcal:{low:1800,high:2000}};
  return evaluateExpenditureCalibration({today:'2026-10-16',activeProfile:profile,weights:new Map(),
   getDay:day=>({...d,date:day,intake})}).sampleDays!.at(-1)!;
 };
 const included=sample('仰泳一小时');
 assert.equal(included.excluded,undefined);
 assert.equal(included.note,'游泳按总时长暂估');
 assert.equal(sample('仰泳一小时，实际游动25分钟').note,undefined);
 assert.equal(sample('仰泳一小时，总热量250大卡').note,undefined);
 const excluded=sample('仰泳一小时',false);
 assert.ok(excluded.excluded);
 assert.equal(excluded.note,undefined);
});

test('swim effort, rest totals, continuous activity and multiple strokes are interpreted separately',()=>{
 const swim=(text:string)=>estimate(swimRecord(text)).workouts[0];
 assert.equal(swim('蛙泳60分钟，高强度').met!.low,10.3);
 assert.equal(swim('仰泳60分钟，非高强度').met!.low,4.8);
 assert.equal(swim('连续自由泳20分钟').minutes.high,20);
 assert.equal(swim('蝶泳，实际游动10分钟').met!.low,13.8);
 assert.deepEqual(swim('游泳总时长50分钟，蛙泳和仰泳').met,{low:4.8,high:6});
 assert.deepEqual(swim('游泳总时长50分钟，中途休息15分钟').minutes,{low:35,high:35});
 assert.equal(swim('游泳50分钟，每组休息2分钟').assumed,true);
 assert.deepEqual(swim('游泳总时长50分钟，实际游了30分钟').minutes,{low:30,high:30});
});

test('a distance alone, invalid timing, incomplete sessions and contradictory device data never produce calories',()=>{
 for(const text of ['游泳800米','蛙泳30分钟，取消了','计划游泳60分钟','游泳总时长30分钟，实际游动45分钟',
  '游泳总时长20分钟，累计休息20分钟','游泳30分钟，活动热量200 kcal，总热量180 kcal']){
  assert.equal(estimate(swimRecord(text)).workouts.length,0,text);
 }
 for(const patch of [{status:'pending' as const},{deleted:true}]){
  assert.equal(estimate({...swimRecord('游泳30分钟'),...patch}).workouts.length,0);
 }
});

test('old swimming enum failures recover once without a provider and preserve other pending results',t=>{
 const root=mkdtempSync(path.join(tmpdir(),'bodyjournal-swim-'));
 const store=new HealthStore(root,new FoodCatalog([]),path.join(root,'inbox'),false);
 t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const failed=(id:string,text:string,error:string)=>{
  const {record}=store.importEnvelope({version:1,id,kind:'training',text,occurredAt:stamp,timezone:zone});
  store.db.prepare('UPDATE records SET doc=? WHERE id=?').run(JSON.stringify({...record,analysis:null,status:'pending'}),id);
  store.markAnalysisFailure(id,record.revision,error);
  return store.record(id);
 };
 const schemaError='run.activity: Invalid option: expected one of "running"|"walking"|"incline"';
 const legacy=failed('legacy-swim','游泳八十分钟，强度一般，蛙泳',schemaError);
 const cancelled=failed('cancelled-swim','游泳90分钟，水温太低取消游泳',schemaError);
 const timeout=failed('timeout-swim','自由泳750米，总时长 45 分钟','合成连接超时');
 assert.equal(store.recoverSwimmingAnalyses(),1);
 assert.equal(store.recoverSwimmingAnalyses(),0);
 const recovered=store.record(legacy.id);
 assert.equal(recovered.status,'ready');
 assert.equal(recovered.text,legacy.text);
 assert.equal(recovered.occurredAt,legacy.occurredAt);
 assert.equal(recovered.revision,legacy.revision+1);
 assert.equal(recovered.analysisError,undefined);
 assert.equal(needsAnalysis(recovered),false);
 assert.equal(recovered.analysis?.run?.elapsedMinutes,80);
 assert.equal(computeStats([recovered],zone).runs[0].swimStroke,'breaststroke');
 assert.equal(store.record(cancelled.id).analysisError,schemaError);
 assert.equal(store.record(timeout.id).analysisError,timeout.analysisError);

 const reanalyzed=store.applyAnalysis(timeout.id,{
  summary:'合成泳池记录',questions:[],assumptions:[],
  run:{activity:'Swim',swimStroke:'freestyle',elapsedMinutes:45,km:.75,completion:'completed',paceSecondsPerKm:null,steps:500},
 },'chatgpt',timeout.revision);
 assert.equal(reanalyzed.analysis?.run?.activity,'swimming');
 assert.equal(reanalyzed.analysis?.run?.swimStroke,'freestyle');
 assert.equal(reanalyzed.analysis?.run?.steps,undefined);
 assert.equal(reanalyzed.status,'ready');
 const corrected=store.updateActivity({id:reanalyzed.id,revision:reanalyzed.revision,run:{swimStroke:'backstroke',activeKcal:210}});
 assert.equal(corrected.analysis?.run?.swimStroke,'backstroke');
 assert.equal(corrected.analysis?.run?.activeKcal,210);
 const file=path.join(root,'swim-roundtrip.bodyjournal');
 store.backup(file);
 store.restoreFile(file);
 assert.equal(store.record(legacy.id).analysis?.run?.elapsedMinutes,80);
 assert.equal(store.record(timeout.id).analysis?.run?.swimStroke,'backstroke');
});
