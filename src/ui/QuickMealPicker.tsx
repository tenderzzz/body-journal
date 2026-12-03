import { useEffect, useMemo, useState } from 'react';
import { FoodCatalog } from '../../electron/core/nutrition';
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
import type { Food, Ingredient } from '../shared/types';
import { range } from './common';

type Run = <T = unknown>(action: string, payload?: unknown) => Promise<T>;

export type QuickMealSelection = {
  ingredients: Ingredient[];
  generatedText: string;
  summary: string;
};

export function QuickMealPicker({
  run,
  customText,
  onChange,
}: {
  run: Run;
  customText: string;
  onChange: (selection: QuickMealSelection | null) => void;
}) {
  const [options, setOptions] = useState<QuickMealOption[]>([]);
  const [catalogFoods, setCatalogFoods] = useState<Food[]>([]);
  const [query, setQuery] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mealScale, setMealScale] = useState(1);
  const [items, setItems] = useState<QuickMealItemDraft[]>([]);

  useEffect(() => {
    let active = true;
    run<{ options: QuickMealOption[]; catalogFoods: Food[] }>('meal:quickOptions')
      .then((res) => {
        if (!active) return;
        setOptions(res.options ?? []);
        setCatalogFoods(res.catalogFoods ?? []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const catalog = useMemo(() => new FoodCatalog(catalogFoods), [catalogFoods]);

  const toggleOption = (opt: QuickMealOption) => {
    if (selectedIds.includes(opt.id)) {
      const nextIds = selectedIds.filter((id) => id !== opt.id);
      setSelectedIds(nextIds);
      setItems((prev) => prev.filter((item) => !item.key.startsWith(`${opt.id}:`)));
      if (!nextIds.length) setMealScale(1);
    } else {
      setSelectedIds((prev) => [...prev, opt.id]);
      const added: QuickMealItemDraft[] = opt.ingredients.map((ing, idx) => ({
        key: `${opt.id}:${idx}`,
        base: ing,
        scale: 1,
        included: true,
      }));
      setItems((prev) => [...prev, ...added]);
    }
  };

  const clearAll = () => {
    setSelectedIds([]);
    setItems([]);
    setMealScale(1);
  };

  const selectedNames = useMemo(
    () =>
      selectedIds
        .map((id) => options.find((o) => o.id === id))
        .filter((o): o is QuickMealOption => !!o)
        .map((o) => (o.brand ? `${o.brand}${o.name}` : o.name)),
    [selectedIds, options],
  );

  const materialized = useMemo(() => {
    if (!items.length) return null;
    return materializeQuickMeal({
      selectedNames,
      mealScale,
      items,
      customText,
      catalog,
    });
  }, [selectedNames, mealScale, items, customText, catalog]);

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

  if (!options.length) return null;

  const q = query.trim().toLowerCase();
  const visibleOptions = q
    ? options.filter((o) => `${o.brand ?? ''} ${o.name}`.toLowerCase().includes(q))
    : options.slice(0, 8);

  return (
    <section
      aria-label="常吃快选"
      style={{
        padding: '10px 12px',
        borderRadius: 10,
        background: 'rgba(33, 95, 82, 0.05)',
        border: '1px solid rgba(33, 95, 82, 0.16)',
        display: 'grid',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>常吃快选（一键再来一顿 · 0 AI 额度）</strong>
        <div className="button-row">
          {options.length > 8 && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setShowSearch((v) => !v);
                setQuery('');
              }}
            >
              {showSearch ? '收起搜索' : `搜索全部 (${options.length})`}
            </button>
          )}
          {selectedIds.length > 0 && (
            <button type="button" className="text-button" onClick={clearAll}>
              清空快选
            </button>
          )}
        </div>
      </div>

      {showSearch && (
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索常吃餐食或常用食物…"
          aria-label="搜索常吃餐食"
        />
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {visibleOptions.map((opt) => {
          const active = selectedIds.includes(opt.id);
          const midKcal = Math.round((opt.macros.kcal.low + opt.macros.kcal.high) / 2);
          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={active}
              onClick={() => toggleOption(opt)}
              style={{
                padding: '5px 10px',
                borderRadius: 999,
                fontSize: 13,
                border: active ? '1px solid #215f52' : '1px solid #bfd2cc',
                background: active ? '#215f52' : '#fff',
                color: active ? '#fff' : '#1b3d35',
                cursor: 'pointer',
              }}
            >
              {opt.brand ? `${opt.brand}·` : ''}
              {opt.name} <small style={{ opacity: 0.82 }}>{midKcal}kcal</small>
            </button>
          );
        })}
      </div>

      {items.length > 0 && (
        <div style={{ display: 'grid', gap: 8, paddingTop: 4, borderTop: '1px solid rgba(33, 95, 82, 0.12)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <span className="small">
              整餐份量：<strong>{formatMultiplier(mealScale)}</strong>
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {QUICK_MEAL_RATIOS.map((r) => (
                <button
                  key={r.value}
                  type="button"
                  onClick={() => setMealScale(r.value)}
                  style={{
                    padding: '3px 8px',
                    borderRadius: 6,
                    fontSize: 12,
                    border: Math.abs(mealScale - r.value) < 0.01 ? '1px solid #215f52' : '1px solid #c7d7d2',
                    background: Math.abs(mealScale - r.value) < 0.01 ? '#e2f0ec' : '#fff',
                    color: '#1b3d35',
                    cursor: 'pointer',
                  }}
                >
                  {r.label}
                </button>
              ))}
            </div>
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

          <details>
            <summary className="small" style={{ cursor: 'pointer' }}>
              单品微调（{items.filter((i) => i.included).length}/{items.length} 项食材）
            </summary>
            <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
              {items.map((item, index) => {
                const scaled = scaleQuickIngredient(item.base, mealScale * item.scale);
                return (
                  <div
                    key={item.key}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 6,
                      background: '#fff',
                      border: '1px solid #dce7e4',
                      opacity: item.included ? 1 : 0.55,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0, fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={item.included}
                          onChange={(e) =>
                            setItems((prev) =>
                              prev.map((x, n) => (n === index ? { ...x, included: e.target.checked } : x)),
                            )
                          }
                        />
                        <strong>{item.base.name}</strong>
                      </label>
                      <span className="small muted">
                        {item.included
                          ? `${formatIngredientPortion(scaled)}（单品 ${formatMultiplier(item.scale)}）`
                          : '本次不吃'}
                      </span>
                    </div>
                    {item.included && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                        {[0.5, 0.75, 1, 1.25, 1.5].map((stepVal) => (
                          <button
                            key={stepVal}
                            type="button"
                            onClick={() =>
                              setItems((prev) =>
                                prev.map((x, n) => (n === index ? { ...x, scale: stepVal } : x)),
                              )
                            }
                            style={{
                              padding: '2px 6px',
                              fontSize: 11,
                              borderRadius: 4,
                              border:
                                Math.abs(item.scale - stepVal) < 0.01
                                  ? '1px solid #215f52'
                                  : '1px solid #d0deda',
                              background: Math.abs(item.scale - stepVal) < 0.01 ? '#e2f0ec' : '#fff',
                              cursor: 'pointer',
                            }}
                          >
                            {stepVal}x
                          </button>
                        ))}
                        <input
                          type="range"
                          aria-label={`${item.base.name}单品比例`}
                          min="0.25"
                          max="2"
                          step="0.05"
                          value={item.scale}
                          onChange={(e) =>
                            setItems((prev) =>
                              prev.map((x, n) =>
                                n === index ? { ...x, scale: Number(e.target.value) } : x,
                              ),
                            )
                          }
                          style={{ flex: 1, minWidth: 90 }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </details>

          {materialized?.macros && (
            <p className="small" style={{ margin: 0, color: '#1b4d41' }}>
              <strong>本餐合计：</strong>
              {range(materialized.macros.kcal)} kcal · 蛋白质 {range(materialized.macros.protein, 1)} g · 碳水{' '}
              {range(materialized.macros.carbs, 1)} g · 脂肪 {range(materialized.macros.fat, 1)} g
              <span className="muted">（点保存直接生成今日营养，无需排队分析）</span>
            </p>
          )}
        </div>
      )}
    </section>
  );
}
