import { inspectMeal,mealNotes } from './meal-quality';
import { priceWeight } from './meal-price';
import { z } from 'zod';
import { ingredientSchema, rangeSchema, timeSchema } from '../../electron/core/validation';
import type { FoodCatalog } from '../../electron/core/nutrition';
import { ingredientAmount, normalizeFoodName } from './food';
import type { Analysis, HealthRecord, Ingredient } from './types';

// Kept on the journal record, outside the model's writable analysis. The same
// revision, archive encryption and conflict rules cover all three collections.
const unit = z.enum(['g','ml','serving']);
const positive = z.number().positive().max(10000);
const ingredientKey = z.string().min(1).max(400);
export const recipeSchema = z.object({
  source: z.string().startsWith('dish:').max(180),
  at: timeSchema, explicit: z.boolean(),
  items: z.array(ingredientSchema).min(1).max(40),
});
export const recipesSchema = z.array(recipeSchema).max(40)
  .refine(rs => rs.reduce((n,r) => n+r.items.length,0) <= 80 && new Set(rs.map(r=>r.source)).size===rs.length);
const estimate = z.object({
  key: ingredientKey, name: z.string().min(1).max(150), unit,
  range: rangeSchema, model: z.string().min(1).max(190),
  photo: z.boolean().nullable(), at: timeSchema,
});
const check = z.object({
  key: ingredientKey, actual: positive, source: z.enum(['weighed','label','recipe']),
  estimates: z.array(estimate).min(1).max(12),
});
export const mealLogSchema = z.object({
  recipes: recipesSchema.optional(),
  predictions: z.array(estimate).max(480).optional(),
  checks: z.array(check).max(40).optional(),
});
export type MealLog = z.infer<typeof mealLogSchema>;
export type Recipe = z.infer<typeof recipeSchema>;
export type Estimate = z.infer<typeof estimate>;
export type Check = z.infer<typeof check>;
export const adjustmentSchema = z.object({
  index:z.number().int().min(0).max(39),
  amount:positive.optional(),
  reference:z.enum(['weighed','label','recipe']).optional(),
  remove:ingredientKey.optional(),
}).strict();
export type Adjustment = z.infer<typeof adjustmentSchema>;

export function itemKey(items: Ingredient[], index: number) {
  const identity = (i:Ingredient) => JSON.stringify([normalizeFoodName(i.name), i.foodState ?? 'unknown', ingredientAmount(i).unit]);
  const key = identity(items[index]);
  return key + '#' + items.slice(0,index).filter(i=>identity(i)===key).length;
}

// A photo attached to a record is not necessarily sent to the model. Leave
// pre-upgrade photo usage unknown when no exact inference metadata exists.
export function predictionsOf(a: Analysis | null, photo: boolean | null): Estimate[] {
  if (!a || a.engine==='local' || a.copiedFrom || a.copyFromRecordId) return [];
  const items = a.ingredients ?? [];
  return items.flatMap((i,index) => {
    const {low,high,unit} = ingredientAmount(i);
    if (i.excludedFromTotal || i.userCorrected || i.portionSource==='measured' ||
        i.portionSource==='reported' || high<=0) return [];
    return [{ key:itemKey(items,index), name:i.name, unit, range:{low,high},
      model: [a.engine,a.modelRun?.model].filter(Boolean).join(' · '), photo, at:a.at }];
  });
}
export function previousPredictions(r: HealthRecord) {
  return r.mealLog?.predictions ?? predictionsOf(r.analysis, r.attachments.length ? null : false);
}
export function withPredictions(r: HealthRecord, next: Analysis, photo: boolean, recipes?:Recipe[]): MealLog | undefined {
  if (r.kind!=='meal') return;
  const prior = previousPredictions(r);
  const fresh = predictionsOf(next,photo);
  const predictions = [...prior,...fresh].slice(-480);
  if (!predictions.length && !recipes?.length && !r.mealLog) return;
  return mealLogSchema.parse({...r.mealLog, ...(recipes?.length ? {recipes}:{}), predictions});
}
export function exactAmount(i:Ingredient, amount:number): Ingredient {
  const base = ingredientAmount(i);
  const grams = base.unit==='g' ? {low:amount,high:amount} :
    base.unit==='ml' && i.nutrition?.densityGramsPerMl ?
      {low:amount*i.nutrition.densityGramsPerMl,high:amount*i.nutrition.densityGramsPerMl} :
      base.low===base.high && base.high>0 ?
        {low:i.grams.low*amount/base.high, high:i.grams.high*amount/base.high} :
        {low:0,high:0};
  if (grams.high>10000) throw Error('折算重量超过 10000 克，请核对用量。');
  return {...i, grams, amount:{unit:base.unit,low:amount,high:amount}, userCorrected:true,
    portionSource:'reported',portionEvidence:'手动核对用量'};
}

export function adjustMeal(r: HealthRecord, input: Adjustment, catalog:FoodCatalog): HealthRecord {
  const change = adjustmentSchema.parse(input);
  const a = r.analysis;
  if (r.deleted || r.kind!=='meal' || !a?.ingredients || r.analysisPending) throw Error('请在分析完成后调整。');
  const checks = r.mealLog?.checks ?? [];
  if (change.remove) return {...r,mealLog:{...r.mealLog,checks:checks.filter(c=>c.key!==change.remove)}};
  const item = a.ingredients[change.index];
  if (!item || item.excludedFromTotal || !change.amount) throw Error('请核对食材和用量。');
  const predictions = previousPredictions(r);
  const key = itemKey(a.ingredients,change.index);
  const matched = predictions.filter(p=>p.key===key).slice(-12);
  const log: MealLog = {...r.mealLog, predictions};
  if (change.reference) {
    if (!matched.length) throw Error('没有可对照的原始模型估算。');
    const sample = {key, actual:change.amount, source:change.reference, estimates:matched};
    log.checks = [...checks.filter(c=>c.key!==key), sample];
  }
  const ingredients = a.ingredients.map((i,n)=>n===change.index ? exactAmount(i,change.amount!) : i);
  const result = catalog.calculate(ingredients);
  if (!result.macros || result.unmatched.length) throw Error('有食材的计量单位或营养数据待核对，请先补齐。');
  const price=priceWeight(r.text);
  const mealChecks=mealNotes([...inspectMeal(ingredients,result.macros),...(price?[price.note]:[])]);
  return {...r, mealLog:mealLogSchema.parse(log),analysis:{...a,...result,ingredients,mealChecks,engine:'local',
    at:new Date().toISOString(),modelRun:undefined}};
}
