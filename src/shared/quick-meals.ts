import { organizeDishFoods } from './dish-foods';
import { validMemory } from './stats';
import type { FoodCatalog } from '../../electron/core/nutrition';
import {
  applyFoodPreset,
  FOOD_UNIT_NAMES,
  foodServingLabel,
  ingredientAmount,
  labelBasisOf,
} from './food';
import type { CommonDish, FoodPreset, HealthRecord, Ingredient, Macro, Memory, Range } from './types';

export const QUICK_MEAL_RATIOS = [0.5, 0.75, 1, 1.25, 1.5] as const;

export type QuickMealOption = {
  kind: 'dish' | 'food';
  serving?: string;
  id: string;
  name: string;
  brand?: string;
  aliases?: string[];
  latestAt: string;
  count: number;
  ingredients: Ingredient[];
  macros: Macro | null;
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
  const meals = activeDishes.map((dish): QuickMealOption => {
    const id = 'dish:' + dish.id;
    const latest = byId.get(dish.latestRecordId);
    // A synced template is usable offline. If its local revision is pending, use a ready member of the same dish.
    const recipe = latest && !ready(latest)
      ? dish.recordIds.map(key => byId.get(key)).filter((r): r is HealthRecord => !!r && ready(r))
          .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))[0]?.analysis?.ingredients
      : dish.template;
    const ingredients = (recipe ?? []).filter(item => !item.excludedFromTotal && item.consumedFraction?.high !== 0)
      .map(normalizeTemplateIngredient);
    const calc = ingredients.length ? catalog.calculate(ingredients) : null;
    return { kind: 'dish', id, name: dish.name, brand: dish.brand, aliases: dish.aliases, latestAt: dish.latestAt,
      count: new Set([...dish.recordIds, ...(uses.get(id) ?? [])]).size, ingredients,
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
    return {...option, serving:foodServingLabel(food), ingredients:[ingredient], macros:calc.unmatched.length ? null : calc.macros};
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
