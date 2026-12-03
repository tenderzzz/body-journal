import type { FoodCatalog } from '../../electron/core/nutrition';
import { primaryDishName } from './dishes';
import {
  applyFoodPreset,
  FOOD_UNIT_NAMES,
  ingredientAmount,
  labelBasisOf,
  normalizeFoodName,
} from './food';
import { validMemory } from './stats';
import type { CommonDish, FoodPreset, HealthRecord, Ingredient, Macro, Memory, Range } from './types';

export const QUICK_MEAL_RATIOS = [
  { value: 0.5, label: '半份 (0.5x)' },
  { value: 0.75, label: '七五折 (0.75x)' },
  { value: 1, label: '整份 (1x)' },
  { value: 1.25, label: '加量 (1.25x)' },
  { value: 1.5, label: '1.5x' },
] as const;

export const ITEM_RATIO_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export type QuickMealOption = {
  id: string;
  kind: 'dish' | 'food' | 'recent';
  name: string;
  brand?: string;
  latestAt: string;
  count: number;
  ingredients: Ingredient[];
  macros: Macro;
};

export type QuickMealItemDraft = {
  key: string;
  base: Ingredient;
  scale: number;
  included: boolean;
};

const roundQty = (n: number) => Math.min(10000, Math.max(0.1, Math.round(n * 100) / 100));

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
  const f = Math.min(10, Math.max(0.05, totalFactor));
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
  const seenNames = new Set<string>();
  const coveredRecordIds = new Set<string>();

  for (const d of dishes) {
    if (!d.active || !d.template.length) continue;
    for (const id of d.recordIds) coveredRecordIds.add(id);
    const latestRec = recById.get(d.latestRecordId);
    if (
      latestRec &&
      (latestRec.deleted ||
        latestRec.status !== 'ready' ||
        latestRec.analysisPending ||
        latestRec.analysisError ||
        (latestRec.analysis?.questions?.length ?? 0) > 0)
    ) {
      continue;
    }
    const items = d.template.filter((i) => !i.excludedFromTotal).map(normalizeTemplateIngredient);
    if (!items.length) continue;
    const calc = catalog.calculate(items);
    if (!calc.macros || calc.unmatched.length > 0) continue;
    const norm = normalizeFoodName(`${d.brand ?? ''}${d.name}`);
    seenNames.add(norm);
    seenNames.add(normalizeFoodName(d.name));
    options.push({
      id: `dish:${d.id}`,
      kind: 'dish',
      name: d.name,
      brand: d.brand,
      latestAt: d.latestAt,
      count: d.recordIds.length,
      ingredients: items,
      macros: calc.macros,
    });
  }

  for (const m of memories) {
    if (m.kind !== 'food' || !m.food || !validMemory(m)) continue;
    const norm = normalizeFoodName(`${m.food.brand ?? ''}${m.food.name}`);
    if (seenNames.has(norm) || seenNames.has(normalizeFoodName(m.food.name))) continue;
    let ing: Ingredient;
    try {
      ing = foodPresetToIngredient(m.food);
    } catch {
      continue;
    }
    const calc = catalog.calculate([ing]);
    if (!calc.macros || calc.unmatched.length > 0) continue;
    seenNames.add(norm);
    seenNames.add(normalizeFoodName(m.food.name));
    options.push({
      id: `food:${m.id}`,
      kind: 'food',
      name: m.food.name,
      brand: m.food.brand,
      latestAt: m.updatedAt ?? m.startsAt,
      count: Math.max(1, m.sourceIds.length),
      ingredients: [ing],
      macros: calc.macros,
    });
  }

  const sortedMeals = records
    .filter(
      (r) =>
        r.kind === 'meal' &&
        !r.deleted &&
        !r.timeSource &&
        !coveredRecordIds.has(r.id) &&
        r.status === 'ready' &&
        !r.analysisPending &&
        !r.analysisError &&
        (r.analysis?.questions?.length ?? 0) === 0 &&
        (r.analysis?.unmatched?.length ?? 0) === 0 &&
        !!r.analysis?.macros &&
        (r.analysis?.ingredients?.length ?? 0) > 0,
    )
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));

  let recentAdded = 0;
  for (const r of sortedMeals) {
    if (recentAdded >= 6) break;
    const title = primaryDishName(r.text) || r.text.trim().split(/[\r\n，,；;]/)[0]?.trim() || '';
    if (!title || title.length > 60) continue;
    const norm = normalizeFoodName(title);
    if (!norm || seenNames.has(norm)) continue;
    const items = (r.analysis?.ingredients ?? [])
      .filter((i) => !i.excludedFromTotal)
      .map(normalizeTemplateIngredient);
    if (!items.length) continue;
    const calc = catalog.calculate(items);
    if (!calc.macros || calc.unmatched.length > 0) continue;
    seenNames.add(norm);
    recentAdded++;
    options.push({
      id: `recent:${r.id}`,
      kind: 'recent',
      name: title,
      latestAt: r.occurredAt,
      count: 1,
      ingredients: items,
      macros: calc.macros,
    });
  }

  return options.sort((a, b) => {
    const kindWeight = (k: QuickMealOption['kind']) => (k === 'dish' ? 2 : k === 'food' ? 1 : 0);
    if (kindWeight(a.kind) !== kindWeight(b.kind)) return kindWeight(b.kind) - kindWeight(a.kind);
    if (b.count !== a.count && a.kind === 'dish') return b.count - a.count;
    return Date.parse(b.latestAt) - Date.parse(a.latestAt);
  });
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
    scaleQuickIngredient(item.base, mealScale * item.scale),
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
    : activeItems.map((i) => `${i.base.name} ${formatIngredientPortion(scaleQuickIngredient(i.base, mealScale * i.scale))}`).join('，');

  const generatedText = customText.trim() ? customText : autoText;
  const summary = tweaks.length
    ? `常吃快选（${tweaks.join('，')}）`
    : '按常吃模板快速录入';

  return {
    ingredients,
    macros: calc.unmatched.length === 0 ? calc.macros : null,
    generatedText,
    summary,
  };
}
