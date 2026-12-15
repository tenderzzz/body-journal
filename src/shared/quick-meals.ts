import type { Recipe } from './meal-log';
import { organizeDishFoods } from './dish-foods';
import { validMemory } from './stats';
import type { FoodCatalog } from '../../electron/core/nutrition';
import {
  applyFoodPreset,
  FOOD_UNIT_NAMES,
  foodServingLabel,
  ingredientAmount,
  isDishTemplateIngredient,
  labelBasisOf,
} from './food';
import type { CommonDish, FoodPreset, HealthRecord, Ingredient, Macro, Memory, Range } from './types';

export const QUICK_MEAL_RATIOS = [0.5, 0.75, 1, 1.25, 1.5] as const;
export const QUICK_MEAL_ASSUMPTION = '常吃餐食的默认分量取自模板，可结合本餐备注和照片重新估算。';
const oldPhoneAssumption = '录入时直接选用常吃模板或标签并确认分量，独立保存本餐营养。';
const oldMacAssumption = '录入时直接确认常吃模板与分量，独立保存本餐营养。';

/** Older captures marked every template quantity as a manual correction. Only unlock an original capture. */
export function refineQuickMealRecord(record: HealthRecord): HealthRecord {
  const a = record.analysis;
  if (record.kind !== 'meal' || a?.engine !== 'local' || !a.ingredients?.length) return record;
  // Phone captures computed the analysis before assigning createdAt. Desktop creates the
  // record at revision 1 and applies the template at revision 2. Later manual edits stay locked.
  const originalPhone = Date.parse(a.at) <= Date.parse(record.createdAt) && a.assumptions.includes(oldPhoneAssumption);
  const originalMac = record.revision === 2 && a.assumptions.includes(oldMacAssumption);
  if (!originalPhone && !originalMac) return record;
  const estimates = new Set<string>();
  const ingredients = a.ingredients.map(item => {
    if (!isDishTemplateIngredient(item) || !item.userCorrected || item.consumedFraction ||
      item.assumption.includes('按常吃基准 ')) return item;
    estimates.add(item.name);
    return { ...item, userCorrected: false, portionSource: 'estimated' as const, portionEvidence: undefined };
  });
  if (!estimates.size) return record;
  const confirmed = new Set(ingredients.filter(item => item.userCorrected).map(item => item.name));
  return {
    ...record,
    analysis: { ...a, ingredients, assumptions: a.assumptions.map(s =>
      s === oldPhoneAssumption || s === oldMacAssumption ? QUICK_MEAL_ASSUMPTION : s) },
    userPortions: record.userPortions?.filter(p => !estimates.has(p.name) || confirmed.has(p.name)),
  };
}

export type QuickMealOption = {
  kind: 'dish' | 'food';
  serving?: string;
  id: string;
  name: string;
  brand?: string;
  aliases?: string[];
  latestAt: string;
  count: number;
  frozen?: boolean;
  last?: { items: Ingredient[]; macros:Macro; at:string };
  ingredients: Ingredient[];
  macros: Macro | null;
};

export type QuickMealItemDraft = {
  key: string;
  base: Ingredient;
  scale: number;
  pickScale?: number;
  included: boolean;
  exact?: boolean;
};

const roundQty = (n: number) => Math.round(n * 100) / 100;

export function quickQuantityScale(base: Ingredient, quantity: number, parentScale: number): number {
  const { low, high } = ingredientAmount(base);
  return quantity / (((low + high) / 2) * parentScale);
}

function scaleRange(r: Range, factor: number): Range {
  const low = roundQty(r.low * factor);
  const high = Math.max(low, roundQty(r.high * factor));
  return { low, high };
}

export function normalizeTemplateIngredient(raw: Ingredient): Ingredient {
  const item = structuredClone(raw);
  const frac = item.consumedFraction ?? { low: 1, high: 1 };
  const grams: Range = {
    low: roundQty(item.grams.low * frac.low),
    high: Math.max(roundQty(item.grams.low * frac.low), roundQty(item.grams.high * frac.high)),
  };
  const amt = item.amount
    ? {
        low: roundQty(item.amount.low * frac.low),
        high: Math.max(roundQty(item.amount.low * frac.low), roundQty(item.amount.high * frac.high)),
        unit: item.amount.unit,
      }
    : undefined;
  return {
    ...item,
    grams,
    ...(amt ? { amount: amt } : {}),
    consumedFraction: undefined,
    excludedFromTotal: undefined,
    userCorrected: false,
    portionSource: 'estimated',
    portionEvidence: undefined,
  };
}

export function foodPresetToIngredient(preset: FoodPreset): Ingredient {
  const b = labelBasisOf(preset);
  const gramsVal =
    b.unit === 'g'
      ? b.quantity
      : b.unit === 'ml' && preset.densityGramsPerMl
        ? roundQty(b.quantity * preset.densityGramsPerMl)
        : preset.servingGrams && preset.servingGrams > 0
          ? preset.servingGrams
          : 0;
  const displayName = preset.brand ? `${preset.brand} ${preset.name}` : preset.name;
  const base: Ingredient = {
    name: displayName.slice(0, 150),
    foodId: null,
    grams: { low: gramsVal, high: gramsVal },
    amount: { low: b.quantity, high: b.quantity, unit: b.unit },
    assumption: '按已保存常用食物份量直接录入',
    userCorrected: true,
    portionSource: 'reported',
  };
  return applyFoodPreset(base, preset);
}

export function scaleQuickIngredient(base: Ingredient, totalFactor: number, exact = false): Ingredient {
  const f = Math.max(0, totalFactor);
  const clone = structuredClone(base);
  let grams = scaleRange(clone.grams, f);
  let amount = clone.amount
    ? { ...scaleRange(clone.amount, f), unit: clone.amount.unit }
    : undefined;
  if (exact) {
    const original = ingredientAmount(base);
    const n = roundQty((original.low + original.high) / 2 * f);
    amount = { low: n, high: n, unit: original.unit };
    if (amount.unit === 'g') grams = { low:n, high:n };
    if (amount.unit === 'ml' && base.nutrition?.densityGramsPerMl) {
      const mass = roundQty(n * base.nutrition.densityGramsPerMl);
      grams = { low:mass, high:mass };
    }
  }
  const ratioNote =
    Math.abs(f - 1) >= 0.01 ? `（按常吃基准 ${Math.round(f * 100)}% 分量计入）` : '';
  const templateEstimate = isDishTemplateIngredient(clone) && !exact && f === 1;
  return {
    ...clone,
    grams,
    ...(amount ? { amount } : {}),
    consumedFraction: undefined,
    excludedFromTotal: undefined,
    userCorrected: !templateEstimate,
    portionSource: templateEstimate ? 'estimated' : 'reported',
    assumption: `${clone.assumption || '常吃快选录入'}${ratioNote}`.slice(0, 600),
  };
}

export function formatMultiplier(n: number): string {
  const r = Math.round(n * 100) / 100;
  return `${r}x`;
}

export function formatIngredientPortion(item: Ingredient): string {
  const amt = ingredientAmount(item);
  const low = roundQty(amt.low), high = roundQty(amt.high);
  const num = low === high ? String(low) : `${low}–${high}`;
  return `${num} ${FOOD_UNIT_NAMES[amt.unit]}`;
}

export function buildQuickMealOptions(params: {
  dishes: CommonDish[];
  memories?: Memory[];
  records?: HealthRecord[];
  catalog: FoodCatalog;
}): QuickMealOption[] {
  const { dishes, memories = [], records = [], catalog } = params;
  const activeDishes = dishes.filter(dish => dish.active);
  const byId = new Map(records.map(record => [record.id, record]));
  const uses = new Map<string, Set<string>>();
  function ready(record: HealthRecord) {
    return record.kind === 'meal' && !record.deleted && record.status === 'ready' &&
      !record.analysisPending && !record.analysisError && !record.analysis?.questions?.length &&
      !record.analysis?.unmatched?.length && !!record.analysis?.macros && !!record.analysis.ingredients?.length;
  }
  for (const record of records.filter(ready)) {
    for (const item of record.analysis!.ingredients!) {
      const source = item.quickMealSourceId;
      if (!source || item.excludedFromTotal || item.consumedFraction?.high === 0) continue;
      const ids = uses.get(source) ?? new Set<string>();
      ids.add(record.id);
      uses.set(source, ids);
    }
  }
  // The last meal is chronological. Explicit changes are ordered by when the
  // user set the default, including when logging a meal for an earlier day.
  const anchors = new Map<string,Recipe>();
  for (const r of records) {
    if (r.deleted || r.kind!=='meal') continue;
    for (const recipe of r.mealLog?.recipes ?? []) {
      const prev = anchors.get(recipe.source);
      if (!prev || (recipe.explicit !== prev.explicit ? recipe.explicit :
          recipe.explicit ? recipe.at > prev.at : recipe.at < prev.at))
        anchors.set(recipe.source,recipe);
    }
  }
  const members = (ids:Iterable<string>) => Array.from(ids,key=>byId.get(key))
    .filter((r):r is HealthRecord => !!r && ready(r))
    .sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt) || a.id.localeCompare(b.id));
  function serving(r:HealthRecord, id:string) {
    const all = r.analysis!.ingredients!;
    // Never pull a second selected dish or drink into this recipe.
    const tagged = all.some(i=>i.quickMealSourceId===id);
    return all.filter(i=>(!tagged || i.quickMealSourceId===id) && !i.excludedFromTotal && i.consumedFraction?.high!==0)
      .map(normalizeTemplateIngredient);
  }
  function lastServing(r:HealthRecord|undefined,id:string) {
    if (!r) return;
    const items = serving(r,id);
    const {macros,unmatched}=catalog.calculate(items);
    if(macros && !unmatched.length) return {items,macros,at:r.occurredAt};
  }
  const meals = activeDishes.map((dish): QuickMealOption => {
    const id = 'dish:' + dish.id;
    const history = members(new Set([...dish.recordIds,...(uses.get(id) ?? [])]));
    const anchor = anchors.get(id);
    const first = history.find(r=>!r.analysis?.ingredients?.some(i=>i.quickMealSourceId)) ?? history[0];
    const latest = byId.get(dish.latestRecordId);
    const recipe = anchor?.items ?? (first ? serving(first,id) : latest && !ready(latest) ? [] : dish.template);
    const ingredients = recipe.filter(item=>!item.excludedFromTotal && item.consumedFraction?.high!==0)
      .map(normalizeTemplateIngredient);
    const last = lastServing(history.at(-1),id);
    const calc = ingredients.length ? catalog.calculate(ingredients) : null;
    return { kind: 'dish', id, name: dish.name, brand: dish.brand, aliases: dish.aliases, latestAt: dish.latestAt,
      frozen:!!anchor, last, count: new Set([...dish.recordIds, ...(uses.get(id) ?? [])]).size, ingredients,
      macros: calc && !calc.unmatched.length ? calc.macros : null };
  }).sort((a, b) => b.count - a.count || Date.parse(b.latestAt) - Date.parse(a.latestAt) ||
    a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id));
  const { standalone } = organizeDishFoods(activeDishes, memories.filter(m => validMemory(m)));
  const foods = standalone.map((memory): QuickMealOption => {
    const food = memory.food!;
    const id = 'food:' + memory.id;
    const name = [food.name, food.flavor, food.specification].filter(Boolean).join(' ');
    const option: QuickMealOption = {kind:'food', id, name, brand:food.brand, aliases:food.aliases,
      count:uses.get(id)?.size ?? 0, latestAt:memory.updatedAt ?? memory.startsAt, ingredients:[], macros:null};
    if (!food.labelBasis && !(food.servingGrams && food.servingGrams > 0)) return option;
    const ingredient = foodPresetToIngredient(food);
    const calc = catalog.calculate([ingredient]);
    return {...option, last:lastServing(members(uses.get(id) ?? []).at(-1),id), serving:foodServingLabel(food), ingredients:[ingredient], macros:calc.unmatched.length ? null : calc.macros};
  }).sort((a,b) => b.count-a.count || a.name.localeCompare(b.name,'zh-CN') || a.id.localeCompare(b.id));
  return [...meals, ...foods];
}

export function materializeQuickMeal(params: {
  selectedNames: string[];
  mealScale: number;
  items: QuickMealItemDraft[];
  customText: string;
  catalog: FoodCatalog;
}): {
  ingredients: Ingredient[];
  macros: Macro | null;
  generatedText: string;
  summary: string;
  issue?: string;
} {
  const { selectedNames, mealScale, items, customText, catalog } = params;
  const activeItems = items.filter(item => item.included);
  const scales = [mealScale, ...activeItems.flatMap(item => [item.pickScale ?? 1, item.scale])];
  if (scales.some(n => !Number.isFinite(n) || n <= 0)) {
    return {ingredients:[], macros:null, generatedText:'', summary:'', issue:'请填写大于 0 的有效份量。'};
  }
  const ingredients = activeItems.map((item) =>
    scaleQuickIngredient(item.base, mealScale * (item.pickScale ?? 1) * item.scale, item.exact),
  );
  for (const item of ingredients) {
    const amount = ingredientAmount(item);
    if (!Number.isFinite(amount.high) || !Number.isFinite(item.grams.high) || amount.high > 10000 || item.grams.high > 10000)
      return { ingredients:[], macros:null, generatedText:'', summary:'', issue:`“${item.name}”的用量超出单项记录上限 10000，请核对数量和单位。` };
    if (amount.high <= 0)
      return { ingredients:[], macros:null, generatedText:'', summary:'', issue:`“${item.name}”的用量不足 0.01 ${FOOD_UNIT_NAMES[amount.unit]}，请核对或移除。` };
  }
  const calc = ingredients.length ? catalog.calculate(ingredients) : { macros: null, unmatched: [] };
  const baseTitle = selectedNames.length
    ? selectedNames.join(' + ')
    : activeItems.map((i) => i.base.name).join('、');

  const tweaks: string[] = [];
  if (Math.abs(mealScale - 1) >= 0.01) {
    tweaks.push(`整餐 ${formatMultiplier(mealScale)}`);
  }
  for (const item of items) {
    if (!item.included) {
      tweaks.push(`不含${item.base.name}`);
    } else if (item.exact) {
      const applied = ingredients[activeItems.indexOf(item)];
      tweaks.push(`${item.base.name} ${formatIngredientPortion(applied)}`);
    } else if (Math.abs(item.scale - 1) >= 0.01) {
      tweaks.push(`${item.base.name} ${formatMultiplier(item.scale)}`);
    }
  }

  const autoText = baseTitle
    ? tweaks.length > 0
      ? `${baseTitle}（${tweaks.join('，')}）`
      : baseTitle
    : ingredients.map(i => `${i.name} ${formatIngredientPortion(i)}`).join('，');

  const generatedText = customText.trim() ? customText : autoText;
  const summary = tweaks.length
    ? `常吃快选（${tweaks.join('，')}）`
    : '按常吃模板快速录入';

  return {
    ingredients,
    macros: calc.unmatched.length === 0 ? calc.macros : null,
    generatedText,
    summary: summary.slice(0, 500),
  };
}


export type QuickMealPick = {
  variant?: 'usual'|'last';
  promote?: boolean;
  id: string;
  name: string;
  scale: number;
  items: QuickMealItemDraft[];
};

export function pickQuickMeal(id: string, name: string, ingredients: Ingredient[]): QuickMealPick {
  return { id, name, scale: 1, items: ingredients.map((base, index) => ({ key: String(index), base, included: true, scale: 1 })) };
}

export function recipesForSave(options:QuickMealOption[],picks:QuickMealPick[],items:Ingredient[],at=new Date().toISOString()):Recipe[] {
  return picks.flatMap(pick=>{
    const option=options.find(o=>o.id===pick.id);
    if (option?.kind!=='dish' || (option.frozen && !pick.promote)) return [];
    const selected=items.filter(i=>i.quickMealSourceId===pick.id);
    if(!selected.length) return [];
    return [{source:pick.id,at,explicit:!!pick.promote,
      items:(pick.promote ? selected : option.ingredients).map(normalizeTemplateIngredient)}];
  });
}

export function materializePicks(picks: QuickMealPick[], mealScale: number, catalog: FoodCatalog) {
  const names = picks.map(p => p.scale === 1 || (p.items.length === 1 && p.items[0].exact) ? p.name : p.name + ' × ' + Number(p.scale.toFixed(4)));
  const items = picks.flatMap((pick, index) => {
    // Group IDs in recipes are local to their original record. Qualify them before combining meals.
    const groups = new Map<string, string>();
    return pick.items.map(item => {
      let base = { ...item.base, quickMealSourceId: /^(?:dish|food|recent):/.test(pick.id) ? pick.id : undefined };
      if (picks.length > 1 && base.compositionGroup) {
        const group = groups.get(base.compositionGroup) ?? 'pick-' + index + '-' + groups.size;
        groups.set(base.compositionGroup, group);
        base = { ...base, compositionGroup: group };
      }
      return { ...item, base, pickScale: pick.scale };
    });
  });
  const meal = materializeQuickMeal({ selectedNames: names, items, mealScale, catalog, customText: '' });
  const repeated = picks.filter(p=>p.variant==='last').map(p=>p.name);
  if (repeated.length) meal.summary=('照上次 · '+repeated.join('、')+'。'+(meal.summary==='按常吃模板快速录入'?'沿用上次实际食材和用量。':meal.summary)).slice(0,500);
  return meal;
}
