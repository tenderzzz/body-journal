import { z } from 'zod';
import { setSchema } from '../../electron/core/validation';
import { baselineKey, inferSession, PART_NAMES, workSetCount } from './exercises';
import type { Analysis, HealthRecord, SetEntry, TrainingPart } from './types';

export type PriorSession = { id:string; at:string; part:TrainingPart; sets:SetEntry[] };
export type DraftSet = { prior:SetEntry; kg:string; reps:string; done:boolean; extra?:boolean };
export type WorkoutDraft = { session:PriorSession; rows:DraftSet[] };
export const completedWorkout = z.object({
  part:z.enum(['chest','back','shoulders','legs','mixed','unknown']),
  sets:z.array(setSchema.extend({confirmed:z.literal(true),sets:z.literal(1),
    basisSource:z.enum(['auto','reported','manual','unresolved']).optional()})).min(1).max(150),
}).refine(x=>x.sets.every(s=>s.loadBasis!=='unknown' && (s.loadBasis==='bodyweight'?s.kg===null:s.kg!==null)));
export type Workout = z.infer<typeof completedWorkout>;
export function priorSessions(records:HealthRecord[],before=Infinity) {
  const found = new Map<TrainingPart,PriorSession>();
  for (const r of records.filter(r=>r.kind==='training' && !r.deleted && r.status==='ready' &&
    !r.analysisPending && !r.analysisError && !!r.analysis?.sets?.length && Date.parse(r.occurredAt)<before)
    .sort((a,b)=>Date.parse(b.occurredAt)-Date.parse(a.occurredAt))) {
    const session = r.analysis!.training ?? inferSession(r.text,r.analysis!.sets);
    if (session.completion!=='completed' || found.has(session.part)) continue;
    const sets = r.analysis!.sets!.filter(s=>s.confirmed && s.loadBasis!=='unknown' && !s.classificationNeeded);
    if (sets.length) found.set(session.part,{id:r.id,at:r.occurredAt,part:session.part,sets});
  }
  return [...found.values()];
}
export function beginWorkout(session:PriorSession):WorkoutDraft {
  // Legacy entries can store one row per weight, with several rounds on each row.
  const sets:SetEntry[]=[];
  for(let i=0;i<session.sets.length&&sets.length<150;i++){
    const first=session.sets[i];
    if(first.setType==='drop'&&first.groupId&&!first.round){
      const stages=[first];
      for(let j=i+1;j<session.sets.length;j++){
        const next=session.sets[j];
        if(next.setType!=='drop'||next.round||exerciseKey(next)!==exerciseKey(first)||next.sets!==first.sets)break;
        stages.push(next);
      }
      if(stages.length>1&&stages.every((s,n)=>!s.dropStage||s.dropStage===n+1)){
        for(let round=1;round<=first.sets&&sets.length<150;round++)
          stages.forEach((s,n)=>sets.push({...s,sets:1,round,dropStage:n+1}));
        i+=stages.length-1;
        continue;
      }
    }
    sets.push(first);
  }
  return {session, rows:sets.flatMap(s=>Array.from({length:s.sets},()=>({
    prior:s, kg:s.kg===null?'':String(s.kg), reps:String(s.reps), done:false,
  }))).slice(0,150)};
}
export function roundComplete(rows:DraftSet[],index:number){
  const current=rows[index].prior;
  return current.setType!=='drop'||!current.round||rows.every((r,n)=>n===index||r.done||
    r.prior.round!==current.round||exerciseKey(r.prior)!==exerciseKey(current));
}
export function exerciseKey(s:SetEntry) {
  return [s.exerciseId??s.exercise,baselineKey(s),s.side,s.groupId].join('#');
}
export function canConfirm(r:DraftSet) {
  return (r.prior.loadBasis==='bodyweight' || (r.kg.trim()!=='' && Number.isFinite(+r.kg) && +r.kg>=0 && +r.kg<=1000)) &&
    Number.isInteger(+r.reps) && +r.reps>=1 && +r.reps<=200;
}
export function compareSet(row:DraftSet) {
  if(!row.done || row.extra || !canConfirm(row)) return row.done && row.extra?'新增组':'';
  const delta = (n:number,u:string)=>n?(n>0?'+':'')+Number(n.toFixed(2))+' '+u:'';
  const kg = row.prior.kg===null ? '' : delta(+row.kg-row.prior.kg,'kg');
  return [kg,delta(+row.reps-row.prior.reps,'次')].filter(Boolean).join(' · ') || '持平';
}
export function finishWorkout(draft: WorkoutDraft):Workout | undefined {
  const done=draft.rows.filter(r=>r.done);
  if(!done.length || !done.every(canConfirm))return;
  return completedWorkout.parse({part:draft.session.part,sets:done.map(r=>{
    const {pain,notes,effort,rir,...identity}=r.prior;
    return {...identity,sets:1,reps:+r.reps,kg:identity.loadBasis==='bodyweight'?null:+r.kg,confirmed:true};
  })});
}
function sessionName(part:TrainingPart) {
  return part==='mixed'?'混合训练':part==='unknown'?'力量训练':PART_NAMES[part]+'部训练';
}
export function workoutText(w:Workout,notes:string) {
  return ['已完成'+sessionName(w.part),...w.sets.map(s=>s.exercise+' '+
    (s.kg===null?'自重':(s.loadBasis==='per_hand'?'单手':'')+s.kg+' kg')+' × '+s.reps+' 次'+
    (s.setType==='warmup'?'（热身）':s.setType==='drop'?(s.round&&s.dropStage?'（递减第'+s.round+'轮第'+s.dropStage+'档）':'（递减）'):'')),notes.trim()].filter(Boolean).join('\n');
}
export function workoutAnalysis(w:Workout):Analysis {
  return {summary:sessionName(w.part)+' · '+workSetCount(w.sets)+' 个非热身组', questions:[],assumptions:[],
    sets:w.sets,training:{part:w.part,completion:'completed'},engine:'local',at:new Date().toISOString()};
}
