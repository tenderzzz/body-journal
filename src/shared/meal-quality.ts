import {
  countUsesMass,
  ingredientAmount,
  ingredientScale,
  isEstimatedNutrition,
  normalizeFoodName,
  nutritionDisplay,
} from './food';
import type { HealthRecord, Ingredient, Macro, Range } from './types';

const mid = (r: Range) => (r.low + r.high) / 2;
function energyConflict(v: Macro) {
  const energy = (direction: 'low' | 'high') =>
    4 * (v.protein[direction] + v.carbs[direction]) + 9 * v.fat[direction];
  const slack = Math.max(20, mid(v.kcal) * 0.3);
  return energy('low') > v.kcal.high + slack || energy('high') < v.kcal.low - slack;
}
function amountInGrams(i: Ingredient) {
  const a = ingredientAmount(i);
  return a.unit === 'g' ? a : countUsesMass(i) ? i.grams : undefined;
}
function density(i: Ingredient) {
  const m = amountInGrams(i),
    v = nutritionDisplay(i)?.values,
    b = i.nutrition?.labelBasis;
  if (!v || !m || (b && b.unit !== 'g')) return;
  return mid(v.kcal) / (b?.quantity ?? 100);
}

// Warnings never change a calculation. Run these on old records at display time too.
export function inspectMeal(
  items: Ingredient[],
  macros?: Macro | null,
  record?: HealthRecord,
  history?: () => HealthRecord[],
) {
  const issues = new Set<string>();
  const seen = new Set<string>();
  const active = items.filter((i) => !i.excludedFromTotal);
  for (const i of active) {
    const { name, nutrition: n } = i;
    const key = normalizeFoodName(name);
    if (seen.has(key)) issues.add(name + ' 出现多次，请确认是否分别食用。');
    seen.add(key);
    const m = amountInGrams(i),
      v = nutritionDisplay(i)?.values;
    if (!ingredientScale(i)) issues.add(name + ' 缺少对应单位的换算依据。');
    if (n?.source === 'label' && isEstimatedNutrition(n))
      issues.add(name + ' 的旧依据含估算，不能当作已核对的标签。');
    if (countUsesMass(i) && !i.servingKind && n?.provenance === 'preset') {
      const labelMass = (n.labelBasis?.quantity ?? 100) * mid(ingredientAmount(i));
      if (labelMass < i.grams.low - 0.1 || labelMass > i.grams.high + 0.1)
        issues.add(name + ' 的旧份数与总克重不符，原合计未改动，建议重新分析。');
    }
    if (v) {
      const b = n?.labelBasis ?? { quantity: 100, unit: 'g' };
      if (
        b.unit === 'g' &&
        (v.kcal.low > b.quantity * 9.2 || v.protein.low + v.fat.low + v.carbs.low > b.quantity * 1.08)
      )
        issues.add(name + ' 的营养密度异常，请核对每份和每 100 克两列。');
      else if (energyConflict(v)) issues.add(name + ' 的热量与三项营养素不符，请核对千焦、千卡和小数点。');
    }
    if (m && m.high >= 2000) issues.add(name + ' 单项重量达到 2 kg，请核对计量单位。');
    if (
      i.role === 'added_fat' &&
      active.some(
        (x) =>
          x.includesAddedFat && x !== i && (!x.compositionGroup || x.compositionGroup === i.compositionGroup),
      )
    )
      issues.add('主菜可能已含用油，请核对是否重复计入 ' + name + '。');
  }
  if (macros && energyConflict(macros)) issues.add('整餐热量与蛋白质、碳水、脂肪的折算值差异较大。');
  if (record && history && active.some((i) => density(i) !== undefined)) {
    const end = Date.parse(record.occurredAt);
    const recent = history()
      .filter(
        (r) =>
          r.id !== record.id &&
          r.kind === 'meal' &&
          !r.deleted &&
          !r.analysisPending &&
          Date.parse(r.occurredAt) < end &&
          Date.parse(r.occurredAt) >= end - 30 * 86400000,
      )
      .flatMap((r) => r.analysis?.ingredients ?? []);
    for (const i of active) {
      const d = density(i);
      if (d === undefined || i.userCorrected) continue;
      const values = recent
        .filter(
          (x) =>
            !x.excludedFromTotal &&
            normalizeFoodName(x.name) === normalizeFoodName(i.name) &&
            x.foodState === i.foodState &&
            x.productId === i.productId,
        )
        .map(density)
        .filter((v): v is number => v !== undefined && v > 0)
        .sort((a, b) => a - b);
      const median = values[Math.floor(values.length / 2)];
      if (values.length >= 3 && Math.abs(d - median) > 0.5 && (d > median * 1.8 || d < median * 0.55))
        issues.add(i.name + ' 的单位热量与近 30 天同名食物差异较大，请核对做法和规格。');
    }
  }
  return [...issues].slice(0, 8);
}
export function mealNotes(notes: string[]) {
  return [...new Set(notes)].slice(0, 12).map((s) => s.slice(0, 600));
}
