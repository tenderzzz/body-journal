import type { Analysis, HealthRecord, ModelRun, FoodPreset, ExerciseRules, Macro } from '../../src/shared/types';
import { normalizeAnalysis, type ExerciseAlias } from '../../src/shared/exercises';
import { prepareMealIngredients, ingredientIdentity, ingredientScale, ingredientAmount, isWaterBasedDrink, defaultDrinkServingMl } from '../../src/shared/food';
import { mealLabel, mealSlot } from '../../src/shared/meals';
import { analysisSchema, MAX_MEAL_INGREDIENTS, runSchema, dailyActivitySchema } from './validation';
import { localAnalysisSchema } from '../../src/shared/record-detail';
import { normalizeModelOutput } from '../ai/model-output';
import { reconcileStrength, type StrengthPlan } from '../../src/shared/strength-journal';
import { parseTraining } from '../../src/shared/parser';
import { applyBrand,type BrandLookup } from '../../src/shared/brand-nutrition';
import { matchPriceWeight } from '../../src/shared/meal-price';
import { inspectMeal, mealNotes } from '../../src/shared/meal-quality';
import { FoodCatalog } from './nutrition';
export type AnalysisContext = {
  catalog: FoodCatalog;
  record(id: string): HealthRecord;
  records?(): HealthRecord[];
  foodPresets(at: Date): FoodPreset[];
  exerciseAliases(): ExerciseAlias[];
  exerciseRules(): ExerciseRules;
  strengthPlan?(source:HealthRecord): StrengthPlan;
};
// Model output cannot replace user corrections, including fields explicitly cleared.
export function withActivityOverrides<
  T extends Pick<Analysis, 'run' | 'training' | 'dailyActivity' | 'activityOverrides'>,
>(analysis: T, overrides: Analysis['activityOverrides']): T {
  const next = { ...analysis, activityOverrides: overrides };
  for (const group of ['run', 'training', 'dailyActivity'] as const) {
    if (overrides?.[group]) Object.assign(next, { [group]: { ...next[group], ...overrides[group] } });
  }
  for (const field of overrides?.cleared ?? []) {
    const [group, key] = field.split('.');
    if (['run', 'training', 'dailyActivity'].includes(group) && key) {
      const object = next[group as 'run'] as Record<string, unknown> | undefined;
      if (object) delete object[key];
    }
  }
  return next;
}

/** Apply only edited fields. Both clients persist explicit clears across reanalysis. */
export function editActivityAnalysis(initial: Analysis, patch: {
  run?: Record<string, unknown>;
  dailyActivity?: Record<string, unknown>;
  trainingMinutes?: number | null;
}): Analysis {
  const overrides = structuredClone(initial.activityOverrides ?? {});
  const cleared = new Set(overrides.cleared ?? []);
  for (const group of ['run', 'dailyActivity'] as const) {
    const changes = patch[group];
    if (!changes) continue;
    const schema = group === 'run' ? runSchema : dailyActivitySchema;
    const nonNull = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== null));
    const saved = { ...overrides[group] } as Record<string, unknown>;
    for (const [key, value] of Object.entries(changes)) {
      if (!Object.hasOwn(schema.shape, key)) throw Error('活动字段无效');
      if (value === null) {
        delete saved[key];
        cleared.add(`${group}.${key}`);
      } else cleared.delete(`${group}.${key}`);
    }
    if (group === 'run' && typeof nonNull.inclinePercent === 'number') nonNull.inclineSource = 'reported';
    Object.assign(saved, schema.partial().strict().parse(nonNull));
    Object.assign(overrides, { [group]: saved });
  }
  if (patch.trainingMinutes !== undefined) {
    if (patch.trainingMinutes === null) {
      overrides.training = {};
      cleared.add('training.durationMinutes');
    } else {
      overrides.training = { durationMinutes: patch.trainingMinutes };
      cleared.delete('training.durationMinutes');
    }
  }
  overrides.cleared = [...cleared];
  const next = withActivityOverrides({ ...initial, run: initial.run && { ...initial.run },
    dailyActivity: initial.dailyActivity && { ...initial.dailyActivity },
    training: initial.training && { ...initial.training } }, overrides);
  const run = next.run;
  if (run?.activity === 'swimming') {
    if (run.minutes && run.minutes > (run.elapsedMinutes ?? 1440))
      throw Error('实际游动时长不能超过总时长或一天。');
    if (run.activeKcal !== undefined && run.totalKcal !== undefined && run.activeKcal > run.totalKcal)
      throw Error('活动热量不能超过总热量。');
  }
  analysisSchema.parse(next);
  return next;
}

export function parseAnalysisOutput(old: HealthRecord, value: unknown, engine: Analysis['engine']) {
  // Earlier meal prompts requested only the source id for an identical meal.
  // Supply the display text locally for that response; ordinary analyses still
  // require their summary, and source/ingredient validation below stays intact.
  const normalized =
    engine === 'local'
      ? { value, memoryWarnings: [] as string[] }
      : normalizeModelOutput(value, 'analysis');
  value = normalized.value;
  const result =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const copyResult =
    old.kind === 'meal' && result?.summary === undefined && typeof result?.copyFromRecordId === 'string';
  const schema = engine === 'local' ? localAnalysisSchema : analysisSchema;
  let a = withActivityOverrides(
    schema.parse(copyResult ? { ...result, summary: '按历史同款餐食复用' } : value),
    old.analysis?.activityOverrides,
  );
  if (engine !== 'local') {
    a = { ...a, memoryWarnings: normalized.memoryWarnings };
    const source = [old.text, ...(old.followups ?? []).map((f) => f.answer)].join('\n');
    const local = (a.sets && !old.attachments.length) || a.run?.activity === 'swimming'
      ? parseTraining(source) : null;
    if (a.run?.activity === 'swimming' && local?.run?.activity === 'swimming') {
      // Retain explicit stroke and effort when the model omitted them. Manual clears still win.
      for (const field of ['swimStroke', 'effort'] as const) {
        if (!a.run[field] && local.run[field] && !old.analysis?.activityOverrides?.cleared?.includes('run.' + field))
          Object.assign(a.run, { [field]: local.run[field] });
      }
    }
    if (a.sets) {
      const sourceSets = old.attachments.length ? [] : (local?.sets ?? []);
      a.sets = a.sets.map((set) => {
        const named = sourceSets.filter(
          (s) =>
            s.exercise === set.exercise ||
            s.originalExercise === set.exercise ||
            (s.originalExercise === set.originalExercise && !!set.originalExercise),
        );
        const missingWeight =
          named.length > 0 &&
          named.every((s) => s.kg === null) &&
          !/(?:kg|公斤|千克|磅|lb|斤)/i.test(source);
        return {
          ...set,
          ...(set.loadBasis === 'unknown' ? { basisSource: 'unresolved', confirmed: false } : {}),
          ...(missingWeight && set.kg !== null ? { kg: null, confirmed: false } : {}),
        };
      });
    }
  }
  return { a, normalized };
}
export function finishRecordAnalysis(
  context: AnalysisContext,
  old: HealthRecord,
  a: ReturnType<typeof parseAnalysisOutput>['a'],
  engine: Analysis['engine'],
  manualMeal = false,
  modelRun?: ModelRun,
  brands?: BrandLookup,
) {
  const notes:string[]=[];
  if(engine!=='local'&&old.kind==='training'&&context.strengthPlan){
    const plan=context.strengthPlan(old);
    if(plan.local?.sets?.length||a.sets?.length||/递减/.test(old.text)){
      const result=reconcileStrength(old,{...a,engine,at:new Date().toISOString()},plan);
      a=withActivityOverrides({...a,sets:result.sets,questions:result.questions,summary:result.summary,
        training:result.training,run:result.run,assumptions:result.assumptions},old.analysis?.activityOverrides);
    }
  }
  // 明确说“和某天哪一餐一样”时，食材与分量整份复制，本地重新计算营养；模型的临时估算不采用。
  const changedPortion =
    engine !== 'local' &&
    a.copyFromRecordId &&
    /(?:但|改成|改为|这次).{0,20}(?:半|少|多|换|去掉|不加|没吃)/.test(old.text);
  const halfName = old.text.match(
    /(?:^|[，,、。；;\s])([^，,、。；;\s]{1,24}?)(?:改成|改为|吃了|只吃)?半份(?:$|[，,、。；;\s])/u,
  )?.[1];
  if (changedPortion && !halfName) {
    a = {
      ...a,
      copyFromRecordId: undefined,
      ...(!a.ingredients?.length ? { questions: ['和上次相比，哪些食材或分量有变化？'] } : {}),
    };
  }
  const mealClarification =
    old.kind === 'meal' &&
    engine !== 'local' &&
    !a.ingredients?.length &&
    !a.copyFromRecordId &&
    /照旧|一样|同上|同款|相同/.test(old.text)
      ? a.questions[0]
      : undefined;
  if (mealClarification && old.analysis?.ingredients?.length)
    a = { ...a, ingredients: old.analysis.ingredients };
  if (a.copyFromRecordId) {
    let source;
    try {
      source = context.record(a.copyFromRecordId);
    } catch {
      throw new Error('引用的那餐记录不存在，请换一条或直接描述这餐。');
    }
    if (Date.parse(source.occurredAt) > Date.parse(old.occurredAt))
      throw new Error('不能使用发生日期之后的餐食作历史依据');
    if (source.id === old.id) throw new Error('不能把这条记录设为复制自身');
    if (source.kind !== 'meal' || source.deleted || !source.analysis?.ingredients?.length)
      throw new Error('引用的那餐没有可复制的食材记录，请换一条或直接描述这餐。');
    const label = mealLabel(source.occurredAt, source.timezone);
    const matching = halfName
      ? source.analysis.ingredients.filter((i) => i.name.includes(halfName) || halfName.includes(i.name))
      : [];
    if (halfName && matching.length !== 1) throw Error('请指出历史餐食中哪一项改为半份，然后重试。');
    a = {
      ...a,
      copyFromRecordId: undefined,
      ingredients: source.analysis.ingredients.map((i) => ({
        ...i,
        ...(matching.includes(i)
          ? {
              consumedFraction: { low: 0.5, high: 0.5 },
              userCorrected: true,
              portionSource: 'reported' as const,
            }
          : {}),
        assumption: `${i.assumption}；复制自 ${label}`,
      })),
      summary: `${a.summary}（按 ${label} 的同款记录复制）`,
      assumptions: [...a.assumptions, `食材与分量取自 ${label} 的同款记录；如需改动可在记录详情调整。`],
      copiedFrom: {
        recordId: source.id,
        occurredAt: source.occurredAt,
        slot: mealSlot(source.occurredAt, source.timezone),
        label,
      },
    };
  }
  // Validate the reply before preserved portions can turn an empty result into a partial meal.
  if (old.kind === 'meal' && engine !== 'local' && !mealClarification && !a.ingredients?.length) {
    throw Error('模型未返回可计算的食材。已保留原记录和上次分析，请重试或手动核对。');
  }
  // 常用食物（蛋白粉等）的标签营养由本地强制覆盖，避免模型每次重新估计。
  if (a.ingredients) {
    const exclusions = new Set(old.analysis?.excludedIngredientIdentities ?? []);
    if (manualMeal) {
      const incoming = new Set(a.ingredients.map(ingredientIdentity));
      for (const i of old.analysis?.ingredients ?? [])
        if (!incoming.has(ingredientIdentity(i))) exclusions.add(ingredientIdentity(i));
      for (const id of incoming) exclusions.delete(id);
    }
    a = {
      ...a,
      excludedIngredientIdentities: [...exclusions],
      ingredients: prepareMealIngredients(
        context.catalog.resolveIngredients(a.ingredients),
        context.foodPresets(new Date(old.occurredAt)),
        {
          previous: old.analysis?.ingredients,
          manual: manualMeal,
          text: old.text,
          attachHashes: old.attachments.map((a) => a.sha256),
          trustedCopy: !!a.copiedFrom || !!mealClarification,
        },
      ).filter((i) => !exclusions.has(ingredientIdentity(i))),
    };
    if (a.ingredients && a.ingredients.length > MAX_MEAL_INGREDIENTS) {
      throw Error(`合并已确认的分量后共有 ${a.ingredients.length} 项食材，超过每餐 ${MAX_MEAL_INGREDIENTS} 项的上限。原记录已保留，请合并重复食材或分开记录。`);
    }
    if (engine !== 'local' && a.ingredients) {
      const allMlInText = [...old.text.matchAll(/(\d+(?:\.\d+)?)\s*(?:ml|毫升)/gi)];
      const drinkCount = a.ingredients.filter((x) =>
        isWaterBasedDrink(x.name, x.catalogQuery ?? ''),
      ).length;
      const isZeroMacro = (m?: Macro) =>
        !!m &&
        (['kcal', 'protein', 'carbs', 'fat'] as const).every((k) => m[k].low === 0 && m[k].high === 0);
      a = {
        ...a,
        ingredients: a.ingredients.map((item) => {
          if (item.excludedFromTotal || ingredientScale(item)) return item;
          const catFood = item.foodId !== null ? context.catalog.get(item.foodId) : undefined;
          const fullCat =
            catFood &&
            catFood.kcal !== null &&
            catFood.protein !== null &&
            catFood.carbs !== null &&
            catFood.fat !== null
              ? catFood
              : undefined;
          const r = (v: number) => ({ low: v, high: v });
          const catMacro: Macro | undefined = fullCat
            ? {
                kcal: r(fullCat.kcal!),
                protein: r(fullCat.protein!),
                carbs: r(fullCat.carbs!),
                fat: r(fullCat.fat!),
              }
            : undefined;
          const n = item.nutrition;
          const isDrink = isWaterBasedDrink(
            item.name,
            `${item.catalogQuery ?? ''} ${fullCat?.description ?? ''}`,
          );
          const anyMacro = n?.perBasis ?? n?.per100g ?? catMacro;
          const isZero = isZeroMacro(anyMacro);
          if (!isDrink && !isZero) return item;
          const amt = ingredientAmount(item);
          const escaped = item.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const nearMl = old.text.match(
            new RegExp(`${escaped}[^\\n，,；;]{0,12}?(\\d+(?:\\.\\d+)?)\\s*(?:ml|毫升)`, 'i'),
          );
          const textMl = nearMl
            ? Number(nearMl[1])
            : allMlInText.length === 1 && drinkCount === 1
              ? Number(allMlInText[0][1])
              : 0;
          if ((amt.unit === 'ml' || amt.unit === 'g') && n?.labelBasis?.unit === 'serving' && n.perBasis && isDrink) {
            const perServingMl = defaultDrinkServingMl(`${item.name} ${n.basis ?? ''}`);
            const totalMl = Math.round(perServingMl * n.labelBasis.quantity * 100) / 100;
            return {
              ...item,
              foodId: null,
              nutrition: {
                ...n,
                source: 'estimate' as const,
                basis: `${n.basis ?? '饮品估算'}（按每份约${perServingMl}ml换算）`,
                labelBasis: { quantity: totalMl, unit: 'ml' as const },
                ...(amt.unit === 'g' ? { densityGramsPerMl: 1 } : {}),
              },
            };
          }
          if (amt.unit === 'ml') {
            const massMacro =
              !n?.perBasis && n?.per100g
                ? n.per100g
                : n?.labelBasis?.unit === 'g' && n.perBasis
                  ? n.perBasis
                  : catMacro;
            const basisQty = n?.labelBasis?.unit === 'g' ? n.labelBasis.quantity : 100;
            if (massMacro) {
              const basisNote = n?.basis
                ? `${n.basis}${n.basis.includes('ml') ? '' : `（水基饮品按每${basisQty}ml估算）`}`
                : fullCat
                  ? `参考食材库“${fullCat.zh ?? fullCat.description}”（水基饮品按每100ml估算）`
                  : '饮品估算（按每100ml估算）';
              return {
                ...item,
                foodId: null,
                nutrition: {
                  ...n,
                  source: n?.provenance === 'preset' ? n.source : ('estimate' as const),
                  basis: basisNote,
                  labelBasis: { quantity: basisQty, unit: 'ml' as const },
                  perBasis: massMacro,
                  per100g: undefined,
                },
              };
            }
          }
          if (amt.unit === 'g' && n?.labelBasis?.unit === 'ml' && n.perBasis) {
            if (!item.amount && item.grams.low > 0 && textMl > 0) {
              return { ...item, amount: { ...item.grams, unit: 'ml' as const } };
            }
            return {
              ...item,
              nutrition: {
                ...n,
                ...(n.provenance !== 'preset' ? { source: 'estimate' as const } : {}),
                densityGramsPerMl: 1,
              },
            };
          }
          if (amt.unit === 'serving') {
            const hasGramTotal = item.grams.low > 0 && item.grams.high >= item.grams.low;
            const resolvedMlRange =
              n?.labelBasis?.unit === 'ml' && hasGramTotal
                ? { low: item.grams.low, high: item.grams.high }
                : textMl > 0
                  ? {
                      low: Math.round(amt.low * textMl * 100) / 100,
                      high: Math.round(amt.high * textMl * 100) / 100,
                    }
                  : n?.labelBasis?.unit === 'ml' && n.labelBasis.quantity !== 100
                    ? {
                        low: Math.round(amt.low * n.labelBasis.quantity * 100) / 100,
                        high: Math.round(amt.high * n.labelBasis.quantity * 100) / 100,
                      }
                    : undefined;
            if (resolvedMlRange && n?.labelBasis?.unit === 'ml' && n.perBasis) {
              return {
                ...item,
                amount: { ...resolvedMlRange, unit: 'ml' as const },
              };
            }
            const baseMacro = n?.per100g ?? catMacro;
            if (resolvedMlRange && baseMacro) {
              return {
                ...item,
                foodId: null,
                amount: { ...resolvedMlRange, unit: 'ml' as const },
                nutrition: {
                  source: 'estimate' as const,
                  basis: `${n?.basis ?? '饮品估算'}（水基饮品按每100ml估算）`,
                  labelBasis: { quantity: 100, unit: 'ml' as const },
                  perBasis: baseMacro,
                },
              };
            }
          }
          if (isZero && anyMacro) {
            return {
              ...item,
              foodId: null,
              nutrition: {
                source: 'estimate' as const,
                basis: n?.basis ?? '零热量饮品估算',
                labelBasis: { quantity: amt.unit === 'serving' ? 1 : 100, unit: amt.unit },
                perBasis: anyMacro,
              },
            };
          }
          return item;
        }),
      };
    }
    if(old.kind==='meal' && a.ingredients && !mealClarification && !a.copiedFrom){
      const enriched=a.ingredients.map(i=>applyBrand(i,brands));
      const price=matchPriceWeight(old.text,enriched,engine!=='local'&&!manualMeal);
      notes.push(...price.notes,...(brands?.notes??[]));
      if(brands && enriched.some(i=>brands.matches.has(i.name)&&!i.nutrition?.reference&&!i.userCorrected))
        notes.push('品牌资料与本次计量单位或已核对的依据不匹配，未覆盖原数据。');
      a={...a,ingredients:price.items};
    }
    const sourceNotes = a
      .ingredients!.filter((i) => i.nutrition?.provenance === 'preset')
      .map(
        (i) =>
          `营养按常用食物“${i.name}”的${i.nutrition?.source === 'label' ? '标签数据' : '已保存的估算数据'}计算。`,
      );
    a = {
      ...a,
      assumptions: [
        ...new Set([
          ...a.assumptions.filter(
            (note) => !/^营养按常用食物“.*”的(?:标签数据|已保存的估算数据)计算。$/.test(note),
          ),
          ...sourceNotes,
        ]),
      ].slice(0, 20),
    };
    if (old.kind === 'meal')
      a = { ...a, questions: context.catalog.mealQuestions(a.ingredients!, a.questions) };
  }
  const calc: Partial<ReturnType<FoodCatalog['calculate']>> = a.ingredients
    ? context.catalog.calculate(a.ingredients)
    : {};
  if (
    old.kind === 'meal' &&
    engine !== 'local' &&
    !mealClarification &&
    (!a.ingredients?.length || ('unmatched' in calc && calc.unmatched?.length))
  ) {
    const detail = calc.unmatched?.slice(0, 6).join('、') || '模型未返回可计算的食材';
    throw new Error(`食材暂时不能合计：${detail}。原记录已保留，请核对计量单位或营养估算依据。`);
  }
  if (old.kind==='meal' && a.ingredients) {
    const warnings=inspectMeal(a.ingredients,calc.macros,old,context.records?()=>context.records!():undefined);
    a={...a,mealChecks:mealNotes([...warnings,...notes])};
  }
  if (mealClarification) a = { ...a, questions: [mealClarification] };
  const analysis: Analysis = normalizeAnalysis(
    {
      ...a,
      ...calc,
      engine,
      ...(engine !== 'local' && modelRun ? { modelRun } : {}),
      at: new Date().toISOString(),
    },
    old.text,
    context.exerciseAliases(),
    context.exerciseRules(),
  );
  // Copying, merging and local normalization can change already validated model fields.
  localAnalysisSchema.parse(analysis);
  const status: HealthRecord['status'] = mealClarification
    ? 'needs_info'
    : old.kind === 'meal' && (!a.ingredients?.length || ('unmatched' in calc && calc.unmatched?.length))
      ? 'pending'
      : a.questions.length
        ? 'needs_info'
        : 'ready';
  return { analysis, status };
}
