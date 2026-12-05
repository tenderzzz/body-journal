import type { FoodCatalog } from '../../electron/core/nutrition';
import { primaryDishName, stableDishId } from './dishes';
import {
  applyFoodPreset,
  FOOD_UNIT_NAMES,
  foodProductId,
  ingredientAmount,
  labelBasisOf,
  normalizeFoodName,
} from './food';
import { validMemory } from './stats';
import type { CommonDish, FoodPreset, HealthRecord, Ingredient, Macro, Memory, Range } from './types';

export const QUICK_MEAL_RATIOS = [0.5, 0.75, 1, 1.25, 1.5] as const;

export type QuickMealOption = {
  id: string;
  kind: 'dish' | 'food' | 'recent';
  name: string;
  brand?: string;
  aliases?: string[];
  latestAt: string;
  count: number;
  ingredients: Ingredient[];
  macros: Macro;
};

export type QuickMealItemDraft = {
  key: string;
  base: Ingredient;
  scale: number;
  pickScale?: number;
  included: boolean;
};

const roundQty = (n: number) => Math.min(10000, Math.max(0, Math.round(n * 100) / 100));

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
    userCorrected: true,
    portionSource: 'reported',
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
          : b.quantity;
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

export function scaleQuickIngredient(base: Ingredient, totalFactor: number): Ingredient {
  const f = Math.max(0, totalFactor);
  const clone = structuredClone(base);
  const grams = scaleRange(clone.grams, f);
  const amount = clone.amount
    ? { ...scaleRange(clone.amount, f), unit: clone.amount.unit }
    : undefined;
  const ratioNote =
    Math.abs(f - 1) >= 0.01 ? `（按常吃基准 ${Math.round(f * 100)}% 分量计入）` : '';
  return {
    ...clone,
    grams,
    ...(amount ? { amount } : {}),
    consumedFraction: undefined,
    excludedFromTotal: undefined,
    userCorrected: true,
    portionSource: 'reported',
    assumption: `${clone.assumption || '常吃快选录入'}${ratioNote}`.slice(0, 600),
  };
}

export function formatMultiplier(n: number): string {
  const r = Math.round(n * 100) / 100;
  return `${r}x`;
}

export function formatIngredientPortion(item: Ingredient): string {
  const amt = ingredientAmount(item);
  const num =
    Math.abs(amt.high - amt.low) < 0.05
      ? String(Math.round(amt.low * 10) / 10)
      : `${Math.round(amt.low * 10) / 10}–${Math.round(amt.high * 10) / 10}`;
  return `${num} ${FOOD_UNIT_NAMES[amt.unit]}`;
}

export function buildQuickMealOptions(params: {
  dishes: CommonDish[];
  memories: Memory[];
  records?: HealthRecord[];
  catalog: FoodCatalog;
}): QuickMealOption[] {
  const { dishes, memories, records = [], catalog } = params;
  const recById = new Map(records.map((r) => [r.id, r]));
  const options: QuickMealOption[] = [];
  const namedOptions = new Map<string, QuickMealOption[]>();
  const counts = new Map<QuickMealOption, Set<string>>();
  function register(option: QuickMealOption, recordIds: Iterable<string>) {
    const ids = new Set([...recordIds, ...(uses.get(option.id) ?? [])]);
    for (const id of ids) {
      const at = recById.get(id)?.occurredAt;
      if (at && Date.parse(at) > Date.parse(option.latestAt)) option.latestAt = at;
    }
    option.count = ids.size;
    counts.set(option, ids);
    const key = normalizeFoodName((option.brand ?? '') + option.name);
    const matches = namedOptions.get(key) ?? [];
    matches.push(option);
    namedOptions.set(key, matches);
    options.push(option);
  }
  const coveredRecordIds = new Set<string>();
  const ready = (r: HealthRecord) => r.kind === 'meal' && !r.deleted && r.status === 'ready' &&
    !r.analysisPending && !r.analysisError && !r.analysis?.questions?.length && !r.analysis?.unmatched?.length &&
    !!r.analysis?.macros && !!r.analysis.ingredients?.length;

  const uses = new Map<string, Set<string>>();
  const readyMeals = records.filter(ready);
  for (const r of readyMeals) {
    for (const i of r.analysis!.ingredients!) {
      if (i.excludedFromTotal || i.consumedFraction?.high === 0) continue;
      for (const key of [i.quickMealSourceId, i.productId && 'product:' + i.productId]) {
        if (!key) continue;
        const ids = uses.get(key) ?? new Set<string>();
        ids.add(r.id);
        uses.set(key, ids);
      }
    }
  }
  for (const d of dishes) {
    for (const id of d.recordIds) coveredRecordIds.add(id);
    if (!d.active || !d.template.length) continue;
    const last = recById.get(d.latestRecordId);
    // A later meal awaiting clarification must not hide the previous usable recipe.
    const fallback = last && !ready(last)
      ? d.recordIds.map(id => recById.get(id)).filter((r): r is HealthRecord => !!r && ready(r))
          .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))[0]
      : undefined;
    if (last && !ready(last) && !fallback) continue;
    const items = (fallback?.analysis?.ingredients ?? d.template)
      .filter(i => !i.excludedFromTotal && i.consumedFraction?.high !== 0).map(normalizeTemplateIngredient);
    if (!items.length) continue;
    const calc = catalog.calculate(items);
    if (!calc.macros || calc.unmatched.length > 0) continue;
    register({
      id: `dish:${d.id}`,
      kind: 'dish',
      name: d.name,
      brand: d.brand,
      aliases: d.aliases,
      latestAt: fallback?.occurredAt ?? d.latestAt,
      count: 0,
      ingredients: items,
      macros: calc.macros,
    }, d.recordIds);
  }

  // Count distinct meals, even when a product occurs more than once in one recipe.
  for (const m of memories) {
    if (m.kind !== 'food' || !m.food || !validMemory(m)) continue;
    const displayName = [m.food.name, m.food.flavor, m.food.specification].filter(Boolean).join(' ');
    let ing: Ingredient;
    try {
      ing = foodPresetToIngredient(m.food);
    } catch {
      continue;
    }
    const calc = catalog.calculate([ing]);
    if (!calc.macros || calc.unmatched.length > 0) continue;
    const productMeals = uses.get('product:' + foodProductId(m.food));
    const sources = m.sourceIds.filter(id => !recById.has(id) || recById.get(id)?.kind === 'meal');
    register({
      id: `food:${m.id}`,
      kind: 'food',
      name: displayName,
      aliases: m.food.aliases,
      brand: m.food.brand,
      latestAt: m.updatedAt ?? m.startsAt,
      count: 0,
      ingredients: [ing],
      macros: calc.macros,
    }, [...sources, ...(productMeals ?? [])]);
  }

  const sortedMeals = readyMeals
    .filter(r => !coveredRecordIds.has(r.id))
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
  const recentByName = new Map<string, QuickMealOption>();
  for (const r of sortedMeals) {
    const ingredients = r.analysis!.ingredients!.filter(i => !i.excludedFromTotal && i.consumedFraction?.high !== 0);
    const title = primaryDishName(r.text) || r.text.trim().split(/[\r\n，,；;]/)[0]?.trim() || ingredients.map(i => i.name).join('、');
    const norm = normalizeFoodName(title);
    if (!norm) continue;
    const matches = namedOptions.get(norm);
    if (matches?.length === 1) {
      const option = matches[0], ids = counts.get(option)!;
      ids.add(r.id);
      option.count = ids.size;
      if (Date.parse(r.occurredAt) > Date.parse(option.latestAt)) option.latestAt = r.occurredAt;
      continue;
    }
    const previous = recentByName.get(norm);
    if (previous) {
      const ids = counts.get(previous)!;
      ids.add(r.id);
      previous.count = ids.size;
      continue;
    }
    const items = ingredients.map(normalizeTemplateIngredient);
    if (!items.length) continue;
    const calc = catalog.calculate(items);
    if (!calc.macros || calc.unmatched.length > 0) continue;
    const option: QuickMealOption = {
      id: `recent:${stableDishId(title)}`,
      kind: 'recent',
      name: title,
      latestAt: r.occurredAt,
      count: 1,
      ingredients: items,
      macros: calc.macros,
    };
    const ids = new Set([r.id, ...(uses.get(option.id) ?? [])]);
    counts.set(option, ids);
    option.count = ids.size;
    recentByName.set(norm, option);
  }

  return options.concat([...recentByName.values()]).sort((a, b) =>
    b.count - a.count || Date.parse(b.latestAt) - Date.parse(a.latestAt) || a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id));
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
} {
  const { selectedNames, mealScale, items, customText, catalog } = params;
  const activeItems = items.filter((item) => item.included && item.scale > 0);
  const ingredients = activeItems.map((item) =>
    scaleQuickIngredient(item.base, mealScale * (item.pickScale ?? 1) * item.scale),
  );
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
    } else if (Math.abs(item.scale - 1) >= 0.01) {
      tweaks.push(`${item.base.name} ${formatMultiplier(item.scale)}`);
    }
  }

  const autoText = baseTitle
    ? tweaks.length > 0
      ? `${baseTitle}（${tweaks.join('，')}）`
      : baseTitle
    : activeItems.map((i) => `${i.base.name} ${formatIngredientPortion(scaleQuickIngredient(i.base, mealScale * (i.pickScale ?? 1) * i.scale))}`).join('，');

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
  id: string;
  name: string;
  scale: number;
  items: QuickMealItemDraft[];
};

export function pickQuickMeal(id: string, name: string, ingredients: Ingredient[]): QuickMealPick {
  return { id, name, scale: 1, items: ingredients.map((base, index) => ({ key: String(index), base, included: true, scale: 1 })) };
}

export function materializePicks(picks: QuickMealPick[], mealScale: number, catalog: FoodCatalog) {
  const names = picks.map(p => p.scale === 1 ? p.name : p.name + ' × ' + p.scale);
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
  return materializeQuickMeal({ selectedNames: names, items, mealScale, catalog, customText: '' });
}
