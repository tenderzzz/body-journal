import {memoryChangeSchema} from '../core/validation';
import {isWaterBasedDrink} from '../../src/shared/food';
type ObjectValue=Record<string,unknown>;
function isZeroMacro(m:unknown):boolean {
 if(!object(m))return false;
 return ['kcal','protein','carbs','fat'].every(k=>object(m[k])&&Number((m[k] as ObjectValue).low)===0&&Number((m[k] as ObjectValue).high)===0);
}
const object=(value:unknown):value is ObjectValue=>!!value&&typeof value==='object'&&!Array.isArray(value);
function optionalNulls(value:unknown,fields:string[]):unknown {
 if(!object(value))return value;
 const next={...value};for(const field of fields)if(next[field]===null)delete next[field];return next;
}
const runFields=['activity','swimStroke','stepsIncluded','inclinePercent','inclineSource','startedAt','km','minutes','paceSecondsPerKm','avgHeartRate','effort','completion','elapsedMinutes','activeKcal','totalKcal','reportedKcal','calorieLabel','steps','cadence','sourceApp','sourceId','terrain'];
const setFields=['exerciseId','originalExercise','equipment','equipmentId','position','side','round','dropStage','setType','groupId','notes','rir','pain','classificationNeeded','exerciseManuallyClassified','effort'];
function memoryCandidates(value:unknown,limit:number,allowed:string[]){
 const warnings:string[]=[];
 // Wrong container types and excessive counts still go through strict validation.
 if(!Array.isArray(value)||value.length>limit)return {value,warnings};
 const accepted:unknown[]=[];
 for(const [index,item] of value.entries()){
  const operation=object(item)&&typeof item.operation==='string'?item.operation.trim().toLowerCase():undefined;
  if(!operation||!allowed.includes(operation)){
   warnings.push(`第${index+1}项附带记忆更新的操作类型无法识别，已跳过，未修改对应记忆或目标。`);continue;
  }
  const candidate={...optionalNulls(item,['subject','text','kind','food','targetId','split']) as ObjectValue,operation};
  const parsed=memoryChangeSchema.safeParse(candidate);
  if(!parsed.success){warnings.push(`第${index+1}项附带记忆的格式无效，已跳过。`);continue;}
  accepted.push(parsed.data);
 }
 return {value:accepted,warnings};
}
/** Model-only compatibility. Manual edits and backup validation stay strict. */
export function normalizeModelOutput(value:unknown,purpose:'analysis'|'chat'):{value:unknown;memoryWarnings:string[]}{
 if(!object(value))return {value,memoryWarnings:[]};
 const next=optionalNulls(value,purpose==='analysis'
  ?['questions','assumptions','copyFromRecordId','copiedFrom','training','run','sets','dailyActivity','ingredients','memories','memoryChanges','excludedIngredientIdentities']
  :['memoryChanges']) as ObjectValue;
 if(next.episodeCandidates!==undefined){next.episodeCandidates=Array.isArray(next.episodeCandidates)?next.episodeCandidates.filter(item=>object(item)&&typeof item.quote==='string'&&item.quote.length>0&&item.quote.length<=2000).slice(0,3):[];}
 delete next.memoryWarnings; // Warnings are local receipts, never claims supplied by the model.
 if(purpose==='analysis'){
  delete next.mealChecks;
  delete next.copiedFrom;
  next.training=optionalNulls(next.training,['durationMinutes','pain','recovery']);
  next.run=optionalNulls(next.run,runFields);
  if(object(next.run)&&typeof next.run.activity==='string'&&/^(?:swim(?:ming)?|游泳)$/i.test(next.run.activity.trim()))next.run.activity='swimming';
  next.dailyActivity=optionalNulls(next.dailyActivity,['steps','walkingKm','asOf','sourceApp']);
  if(Array.isArray(next.sets))next.sets=next.sets.map(item=>optionalNulls(item,setFields));
  if(Array.isArray(next.ingredients))next.ingredients=next.ingredients.map(item=>{
   const i=optionalNulls(item,['nutrition','productId','amount','consumedFraction','portionSource','portionEvidence','userCorrected','foodState','catalogQuery','compositionGroup','role','includesAddedFat','excludedFromTotal']);
   if(object(i)){
    if(i.servingKind==null)delete i.servingKind;
    if(i.priceScope==null)delete i.priceScope;
    // A custom estimate or personal label need not refer to a catalogue row.
    // Preserve supplied ids (including invalid ones for strict validation).
    if(i.foodId===undefined)i.foodId=null;
    i.nutrition=optionalNulls(i.nutrition,['per100g','labelBasis','perBasis','densityGramsPerMl','provenance','labelEvidence','labelAttachmentSha256','productId']);
    if(object(i.nutrition))delete i.nutrition.reference;
    if(object(i.amount)&&object(i.nutrition)&&!i.nutrition.densityGramsPerMl){
     const name=typeof i.name==='string'?i.name:'',query=typeof i.catalogQuery==='string'?i.catalogQuery:'';
     const n=i.nutrition as ObjectValue,amt=i.amount as ObjectValue;
     if(amt.unit==='ml'){
      const massMacro=!n.perBasis&&object(n.per100g)?n.per100g:object(n.labelBasis)&&(n.labelBasis as ObjectValue).unit==='g'&&object(n.perBasis)?n.perBasis:undefined;
      const basisQty=object(n.labelBasis)&&typeof (n.labelBasis as ObjectValue).quantity==='number'?Number((n.labelBasis as ObjectValue).quantity):100;
      if(massMacro&&(isZeroMacro(massMacro)||(n.source==='estimate'||!n.labelEvidence)&&isWaterBasedDrink(name,query))){
       const basisText=typeof n.basis==='string'?n.basis:'饮品估算';
       const nextNut:ObjectValue={...n,source:'estimate',basis:basisText.includes('ml')?basisText:`${basisText}（水基饮品按每${basisQty}ml估算）`,labelBasis:{quantity:basisQty,unit:'ml'},perBasis:massMacro};
       delete nextNut.per100g;
       i.nutrition=nextNut;
      }
     }
    }
   }return i;
  });
  if(Array.isArray(next.memories))next.memories=next.memories.map(item=>optionalNulls(item,['expiresAt']));
 }
 const memory=memoryCandidates(next.memoryChanges,purpose==='analysis'?3:5,purpose==='analysis'?['upsert']:['upsert','deactivate','set_goal']);if(memory.value!==undefined)next.memoryChanges=memory.value;
 return {value:next,memoryWarnings:memory.warnings};
}
