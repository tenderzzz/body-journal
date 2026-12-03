import { useEffect, useMemo, useState } from 'react';
import type { FoodCatalog } from '../../electron/core/nutrition';
import { journalDay } from '../shared/dates';
import { groupDishRecords, primaryDishName } from '../shared/dishes';
import {
  buildQuickMealOptions,
  formatIngredientPortion,
  formatMultiplier,
  materializeQuickMeal,
  QUICK_MEAL_RATIOS,
  scaleQuickIngredient,
  type QuickMealItemDraft,
  type QuickMealOption,
} from '../shared/quick-meals';
import type { CommonDish, Ingredient } from '../shared/types';
import { healthRecord, loadCatalog } from './analysis';
import type { PhoneJournalModel } from './journal';

export type PhoneQuickMealDraft = {
  ingredients: Ingredient[];
  generatedText: string;
  summary: string;
};

function fmtRange(r: { low: number; high: number }, digits = 0): string {
  const f = (v: number) => (digits ? (Math.round(v * 10) / 10).toString() : String(Math.round(v)));
  return Math.abs(r.high - r.low) < 0.05 ? f(r.low) : `${f(r.low)}–${f(r.high)}`;
}

export function QuickMealBar({
  model,
  customText,
  extraIngredients = [],
  onClearExtra,
  onChange,
}: {
  model: PhoneJournalModel;
  customText: string;
  extraIngredients?: Ingredient[];
  onClearExtra?: () => void;
  onChange: (draft: PhoneQuickMealDraft | null) => void;
}) {
  const [catalog, setCatalog] = useState<FoodCatalog | null>(null);
  const [options, setOptions] = useState<QuickMealOption[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mealScale, setMealScale] = useState(1);
  const [items, setItems] = useState<QuickMealItemDraft[]>([]);
  const [query, setQuery] = useState('');
  const [showSearch, setShowSearch] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([loadCatalog(), model.library(), model.mergedFoodMemories(), model.rows()])
      .then(([cat, lib, foodMemories, rows]) => {
        if (!live) return;
        setCatalog(cat);
        const mealRecords = rows
          .map((r) => healthRecord(r.record))
          .filter((r) => r.kind === 'meal' && !r.deleted);
        const derivedDishes: CommonDish[] = groupDishRecords(mealRecords, lib?.definitions ?? []).flatMap(
          (group) => {
            const days = new Set(group.records.map((r) => journalDay(r.occurredAt, r.timezone))).size;
            if (!group.definition && days < 2) return [];
            const latest = group.records.findLast(
              (r) =>
                r.analysis?.ingredients?.length && r.analysis.macros && !r.analysis.unmatched?.length,
            );
            if (!latest) return [];
            return [
              {
                id: group.id,
                name: group.name,
                ...(group.definition?.brand ? { brand: group.definition.brand } : {}),
                aliases: [
                  ...new Set([
                    ...(group.definition?.aliases ?? []),
                    ...group.records.map((r) => primaryDishName(r.text)).filter((v): v is string => !!v),
                  ]),
                ],
                recordIds: group.records.map((r) => r.id),
                days,
                latestAt: latest.occurredAt,
                latestRecordId: latest.id,
                template: structuredClone(latest.analysis!.ingredients!),
                macros: structuredClone(latest.analysis!.macros!),
                active: group.definition?.active !== false,
                auto: !group.definition,
              },
            ];
          },
        );
        const dishMap = new Map<string, CommonDish>();
        for (const d of lib?.dishes ?? []) dishMap.set(d.id, d);
        for (const d of derivedDishes) {
          const prev = dishMap.get(d.id);
          if (!prev || Date.parse(d.latestAt) >= Date.parse(prev.latestAt)) dishMap.set(d.id, d);
        }
        setOptions(
          buildQuickMealOptions({
            dishes: [...dishMap.values()],
            memories: foodMemories,
            records: mealRecords,
            catalog: cat,
          }),
        );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [model]);

  const combinedItems = useMemo(() => {
    const scannedDrafts: QuickMealItemDraft[] = extraIngredients.map((ing, i) => ({
      key: `scanned:${i}:${ing.name}`,
      base: ing,
      scale: 1,
      included: true,
    }));
    return [...items, ...scannedDrafts];
  }, [items, extraIngredients]);

  const selectedNames = useMemo(() => {
    const fromChips = selectedIds
      .map((id) => options.find((o) => o.id === id))
      .filter((o): o is QuickMealOption => !!o)
      .map((o) => (o.brand ? `${o.brand}${o.name}` : o.name));
    const fromScanned = extraIngredients.map((ing) => ing.name);
    return [...fromChips, ...fromScanned];
  }, [selectedIds, options, extraIngredients]);

  const materialized = useMemo(() => {
    if (!catalog || !combinedItems.length) return null;
    return materializeQuickMeal({
      selectedNames,
      mealScale,
      items: combinedItems,
      customText,
      catalog,
    });
  }, [catalog, selectedNames, mealScale, combinedItems, customText]);

  useEffect(() => {
    if (!materialized || !materialized.ingredients.length || !materialized.macros) {
      onChange(null);
    } else {
      onChange({
        ingredients: materialized.ingredients,
        generatedText: materialized.generatedText,
        summary: materialized.summary,
      });
    }
  }, [materialized]);

  const toggleOption = (opt: QuickMealOption) => {
    if (selectedIds.includes(opt.id)) {
      const next = selectedIds.filter((id) => id !== opt.id);
      setSelectedIds(next);
      setItems((prev) => prev.filter((x) => !x.key.startsWith(`${opt.id}:`)));
      if (!next.length && !extraIngredients.length) setMealScale(1);
    } else {
      setSelectedIds((prev) => [...prev, opt.id]);
      setItems((prev) => [
        ...prev,
        ...opt.ingredients.map((ing, idx) => ({
          key: `${opt.id}:${idx}`,
          base: ing,
          scale: 1,
          included: true,
        })),
      ]);
    }
  };

  const clearAll = () => {
    setSelectedIds([]);
    setItems([]);
    setMealScale(1);
    onClearExtra?.();
  };

  if (!options.length && !extraIngredients.length) return null;

  const q = query.trim().toLowerCase();
  const visible = q
    ? options.filter((o) => `${o.brand ?? ''} ${o.name}`.toLowerCase().includes(q))
    : options.slice(0, 7);

  return (
    <section className="quick-meal-box" aria-label="常吃快选">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <strong style={{ fontSize: 14 }}>常吃快选（0 秒直算营养）</strong>
        <div style={{ display: 'flex', gap: 8 }}>
          {options.length > 7 && (
            <button
              type="button"
              className="text"
              onClick={() => {
                setShowSearch((v) => !v);
                setQuery('');
              }}
            >
              {showSearch ? '收起' : `搜全部(${options.length})`}
            </button>
          )}
          {combinedItems.length > 0 && (
            <button type="button" className="text" onClick={clearAll}>
              清空
            </button>
          )}
        </div>
      </div>

      {showSearch && (
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索常吃餐食或饮品…"
          aria-label="搜索常吃餐食"
        />
      )}

      {visible.length > 0 && (
        <div className="quick-meal-chips">
          {visible.map((opt) => {
            const active = selectedIds.includes(opt.id);
            const kcal = Math.round((opt.macros.kcal.low + opt.macros.kcal.high) / 2);
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => toggleOption(opt)}
              >
                {opt.brand ? `${opt.brand}·` : ''}
                {opt.name} · {kcal}kcal
              </button>
            );
          })}
        </div>
      )}

      {combinedItems.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <p className="muted" style={{ margin: '4px 0' }}>
            整餐比例：<strong>{formatMultiplier(mealScale)}</strong>
          </p>
          <div className="quick-ratio-row">
            {QUICK_MEAL_RATIOS.map((r) => (
              <button
                key={r.value}
                type="button"
                aria-pressed={Math.abs(mealScale - r.value) < 0.01}
                onClick={() => setMealScale(r.value)}
              >
                {r.label}
              </button>
            ))}
          </div>
          <input
            type="range"
            aria-label="整餐份量比例"
            min="0.25"
            max="2"
            step="0.05"
            value={mealScale}
            onChange={(e) => setMealScale(Number(e.target.value))}
          />

          {items.length > 1 && (
            <details style={{ marginTop: 6 }}>
              <summary style={{ fontSize: 14, cursor: 'pointer' }}>
                单品微调（{items.filter((i) => i.included).length}/{items.length} 项）
              </summary>
              <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
                {items.map((item, idx) => {
                  const scaled = scaleQuickIngredient(item.base, mealScale * item.scale);
                  return (
                    <div
                      key={item.key}
                      style={{
                        padding: 8,
                        borderRadius: 7,
                        background: '#fff',
                        border: '1px solid #d5e4df',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0 }}>
                          <input
                            type="checkbox"
                            checked={item.included}
                            onChange={(e) =>
                              setItems((prev) =>
                                prev.map((x, n) => (n === idx ? { ...x, included: e.target.checked } : x)),
                              )
                            }
                          />
                          <span>{item.base.name}</span>
                        </label>
                        <small className="muted">
                          {item.included ? formatIngredientPortion(scaled) : '不计入'}
                        </small>
                      </div>
                      {item.included && (
                        <>
                          <div className="quick-ratio-row">
                            {[0.5, 0.75, 1, 1.25, 1.5].map((sv) => (
                              <button
                                key={sv}
                                type="button"
                                aria-pressed={Math.abs(item.scale - sv) < 0.01}
                                onClick={() =>
                                  setItems((prev) =>
                                    prev.map((x, n) => (n === idx ? { ...x, scale: sv } : x)),
                                  )
                                }
                              >
                                {sv}x
                              </button>
                            ))}
                          </div>
                          <input
                            type="range"
                            aria-label={`${item.base.name}比例`}
                            min="0.25"
                            max="2"
                            step="0.05"
                            value={item.scale}
                            onChange={(e) =>
                              setItems((prev) =>
                                prev.map((x, n) =>
                                  n === idx ? { ...x, scale: Number(e.target.value) } : x,
                                ),
                              )
                            }
                          />
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </details>
          )}

          {materialized?.macros && (
            <p style={{ margin: '8px 0 0', fontSize: 14, color: '#193a32' }}>
              <strong>
                预计合计：{fmtRange(materialized.macros.kcal)} kcal · 蛋白质{' '}
                {fmtRange(materialized.macros.protein, 1)} g
              </strong>{' '}
              <small className="muted">
                （碳水 {fmtRange(materialized.macros.carbs, 1)}g / 脂肪 {fmtRange(materialized.macros.fat, 1)}g ·
                保存即完成计算）
              </small>
            </p>
          )}
        </div>
      )}
    </section>
  );
}
