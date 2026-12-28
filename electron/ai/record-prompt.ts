import { strengthPlan, type StrengthPlan } from '../../src/shared/strength-journal';
import { canonical,shoulderText } from '../../src/shared/strength-rules';
import type { HealthRecord, FoodPreset, CommonDish, Memory } from '../../src/shared/types';
import type { FoodCatalog } from '../core/nutrition';
import { matchDish, dishNameSimilarity } from '../../src/shared/dishes';
import { journalDay } from '../../src/shared/dates';
import { mealSlot } from '../../src/shared/meals';
import { refineQuickMealRecord } from '../../src/shared/quick-meals';
import {priceWeight} from '../../src/shared/meal-price';
import { isDishTemplateIngredient,presetSource } from '../../src/shared/food';
export type PromptData = {
  record: (id: string) => HealthRecord;
  records: () => HealthRecord[];
  foodPresets: (at: Date) => FoodPreset[];
  commonDishes: (at: Date) => CommonDish[];
  catalog: FoodCatalog;
  timezone: string;
  strengthPlan?: (r:HealthRecord)=>StrengthPlan;
  memoryContext: (purpose: 'meal' | 'training', query: string, at: Date) => { items: Memory[] };
};
export function recordPrompt(data: PromptData, id: string) {
  const r = refineQuickMealRecord(data.record(id)),
    previousAnalysis =
      r.kind === 'meal'
        ? r.analysis?.ingredients?.length
          ? r.analysis
          : (r.followups?.at(-1)?.previousAnalysis ?? r.analysis)
        : (r.followups?.at(-1)?.previousAnalysis ?? r.analysis);
  const training=r.kind==='training';
  const personalFoods = training?undefined:data
    .foodPresets(new Date(r.occurredAt))
    .sort((a, b) => Number(r.text.includes(b.name)) - Number(r.text.includes(a.name)))
    .slice(0, 12).map(p=>({...p,nutritionSource:presetSource(p)}));
  const dishes = r.kind === 'meal' ? data.commonDishes(new Date(r.occurredAt)).filter((d) => d.active) : [];
  const commonDish = matchDish(r, dishes);
  const matchedDish = dishes.find((d) => d.id === commonDish?.id);
  const commonDishCandidates = dishes
    .filter((d) => d.id !== commonDish?.id)
    .sort((a, b) => dishNameSimilarity(r.text, b.name) - dishNameSimilarity(r.text, a.name))
    .slice(0, 8)
    .map((d) => ({
      id: d.id,
      name: d.name,
      brand: d.brand,
      aliases: d.aliases,
      sourceRecordId: d.latestRecordId,
      ingredients: d.template,
    }));
  const foods = training?undefined:data.catalog
    .promptCatalog(r.text)
    .map((f) => ({ id: f.id, name: f.zh ?? f.description, description: f.description }));
  const plan=training?data.strengthPlan?.(r):undefined;
  const query=plan?[r.text,...r.text.split('\n').map(l=>canonical(l.trim().split(/[\s\d]/)[0],plan.rules,shoulderText(r.text)))].join('\n'):r.text;
  const selection = data.memoryContext(
    r.kind === 'training' ? 'training' : 'meal',
    query,
    new Date(r.occurredAt),
  );
  const resolved=training?plan??strengthPlan(r,data.records(),selection.items):undefined;
  const personalMemories = selection.items
    .filter(m=>!training||m.kind!=='food'&&m.autoCategory!=='meal'&&!(m.autoCategory==='training'&&m.sourceIds.includes(r.id)))
    .filter((m) => !commonDish || m.autoCategory !== 'meal' || m.subject !== commonDish.id)
    .slice(0, 40)
    .map(
      ({
        id,
        revision,
        kind,
        text,
        subject,
        versionStartsAt,
        startsAt,
        expiresAt,
        evidence,
        confirmed,
        mealTemplate,
        topicKey,
        food,
      }) => ({
        id,
        revision,
        kind,
        text,
        subject,
        versionStartsAt,
        startsAt,
        expiresAt,
        evidence,
        confirmed,
        mealTemplate,
        topicKey,
        food: food ? { name: food.name, brand: food.brand } : undefined,
      }),
    );
  const mealHistory =
    r.kind === 'meal' && /一样|照旧|同上|同款|相同/.test(r.text)
      ? data
          .records()
          .filter(
            (x) =>
              !x.deleted &&
              x.kind === 'meal' &&
              x.id !== r.id &&
              Date.parse(x.occurredAt) <= Date.parse(r.occurredAt) &&
              Date.parse(x.occurredAt) >= Date.parse(r.occurredAt) - 90 * 86400000 &&
              x.analysis?.ingredients?.length,
          )
          .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
          .slice(0, 40)
          .map((x) => ({
            id: x.id,
            occurredAt: x.occurredAt,
            day: journalDay(x.occurredAt, data.timezone),
            slot: mealSlot(x.occurredAt, x.timezone),
            text: x.text.slice(0, 240),
            ingredients: x.analysis!.ingredients!.map((i) => ({
              name: i.name,
              grams: i.grams,
              amount: i.amount,
              consumedFraction: i.consumedFraction,
              portionSource: i.portionSource,
              foodState: i.foodState,
              productId: i.productId,
            })),
            macros: x.analysis!.macros
              ? { kcal: x.analysis!.macros.kcal, protein: x.analysis!.macros.protein }
              : undefined,
          }))
      : [];
  const prompt = JSON.stringify({
    personalMemories,
    personalFoods,
    mealHistory:training?undefined:mealHistory,
    trainingHistory:resolved?.history,
    trainingRules:resolved?{dumbbell:resolved.rules.dumbbell,dropRounds:resolved.rules.dropRounds,setsFirst:resolved.rules.setsFirst,
      singleNumberIsReps:resolved.rules.singleNumberIsReps,lateral:resolved.rules.lateral,press:resolved.rules.press}:undefined,
    parsedStrength:resolved?{sets:resolved.local?.sets,questions:resolved.local?.questions}:undefined,
    commonDish: matchedDish
      ? {
          id: matchedDish.id,
          name: matchedDish.name,
          brand: matchedDish.brand,
          sourceRecordId: matchedDish.latestRecordId,
          occurredAt: matchedDish.latestAt,
          ...(!previousAnalysis?.ingredients?.length ? { ingredients: matchedDish.template } : {}),
        }
      : undefined,
    commonDishCandidates:training?undefined:commonDishCandidates,
    now: new Date().toISOString(),
    record: {
      id: r.id,
      kind: r.kind,
      occurredAt: r.occurredAt,
      timeSource: r.timeSource,
      dateResolution: r.dateResolution,
      text: r.text,
      attachments: r.attachments.map((a) => ({ sha256: a.sha256, name: a.name })),
      body: r.body,
      previousIngredients: previousAnalysis?.ingredients,
      priceWeight:r.kind==='meal'?priceWeight(r.text):undefined,
      quickMealGuidance: previousAnalysis?.ingredients?.some(isDishTemplateIngredient)
        ? '用常吃模板作起点，结合本餐备注与所选照片增减食材、修正分量和用油。若有总价和单价，先确定计价范围，再估算对应重量。保留人工修正和个人标签，未变的食材沿用原依据。'
        : undefined,
      followups: r.followups?.map(({ answer, questions, at }) => ({ answer, questions, at })),
      previousAnalysis: previousAnalysis
        ? {
            summary: previousAnalysis.summary,
            questions: previousAnalysis.questions,
            assumptions: previousAnalysis.assumptions,
            training: previousAnalysis.training,
            sets: previousAnalysis.sets,
            run: previousAnalysis.run,
          }
        : undefined,
    },
    foodCatalog: foods,
  });
  return { r, prompt };
}
