import { useState } from 'react';
import { X } from 'lucide-react';
import type { FoodUnit, Ingredient, Macro } from '../shared/types';
import { countUsesMass, isEstimatedNutrition, FOOD_UNIT_NAMES, ingredientAmount, nutritionDisplay } from '../shared/food';
import { range, nutritionSource } from './common';
import './meal.css';
export function MealIngredientLine({ item: i }: { item: Ingredient }) {
  const amount = ingredientAmount(i),
    n = nutritionDisplay(i),
    fraction = i.consumedFraction;
  return (
    <div className="ingredient-line">
      <span>
        {i.name}
        <small>{nutritionSource(i)}</small>
      </span>
      <strong>
        {range(amount)} {countUsesMass(i)?'件 · 合计 '+range(i.grams)+' g':FOOD_UNIT_NAMES[amount.unit]}
        {fraction && ` · 食用 ${Math.round(fraction.low * 100)}–${Math.round(fraction.high * 100)}%`}
      </strong>
      <small>
        {i.assumption}
        {i.excludedFromTotal && `；${i.excludedFromTotal}`}
        {i.userCorrected && '；本餐人工修正已保留'}
        {n && (
          <>
            　{nutritionSource(i)}：{i.nutrition!.basis}（{n.basis}：{range(n.values.kcal)} kcal，蛋白质{' '}
            {range(n.values.protein, 1)}g，碳水 {range(n.values.carbs, 1)}g，脂肪 {range(n.values.fat, 1)}g）
          </>
        )}
      </small>
    </div>
  );
}
function MealLabelEditor({ item, onChange }: { item: Ingredient; onChange: (i: Ingredient) => void }) {
  const display = nutritionDisplay(item),
    basis = item.nutrition?.labelBasis ?? { quantity: 100, unit: 'g' as const };
  const [quantity, setQuantity] = useState(String(basis.quantity)),
    [unit, setUnit] = useState<FoodUnit>(basis.unit),
    [density, setDensity] = useState(item.nutrition?.densityGramsPerMl?.toString() ?? ''),
    [source, setSource] = useState<'label' | 'estimate'>(isEstimatedNutrition(item.nutrition) ? 'estimate' : 'label');
  const [values, setValues] = useState({
      kcal: display ? String((display.values.kcal.low + display.values.kcal.high) / 2) : '',
      protein: display ? String((display.values.protein.low + display.values.protein.high) / 2) : '',
      carbs: display ? String((display.values.carbs.low + display.values.carbs.high) / 2) : '',
      fat: display ? String((display.values.fat.low + display.values.fat.high) / 2) : '',
    }),
    [error, setError] = useState('');
  const save = () => {
    if (
      !Number(quantity) ||
      Number(quantity) <= 0 ||
      Object.values(values).some((v) => !v.trim() || !Number.isFinite(Number(v)) || Number(v) < 0) ||
      (density.trim() && (!Number(density) || Number(density) <= 0))
    ) {
      setError('请填写正的标签数量和四项非负营养数值；没有已知密度可以留空。');
      return;
    }
    const perBasis = Object.fromEntries(
      Object.entries(values).map(([key, v]) => [key, { low: Number(v), high: Number(v) }]),
    ) as Macro;
    onChange({
      ...item,
      foodId: null,
      userCorrected: true,
      nutrition: {
        source,
        provenance: 'manual',
        basis: '由你修正的本餐标签；只影响本餐',
        labelBasis: { quantity: Number(quantity), unit },
        perBasis,
        ...(density.trim() ? { densityGramsPerMl: Number(density) } : {}),
      },
    });
    setError('已填入本餐，点击“保存并重新计算”生效。');
  };
  return (
    <details>
      <summary>修改本餐标签或营养</summary>
      <div className="field-grid three">
        <label className="field">
          标签数量
          <input
            type="number"
            min=".01"
            step=".1"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
          />
        </label>
        <label className="field">
          标签单位
          <select aria-label="标签单位" value={unit} onChange={(e) => setUnit(e.target.value as FoodUnit)}>
            <option value="g">g</option>
            <option value="ml">ml</option>
            <option value="serving">份</option>
          </select>
        </label>
        <label className="field">
          密度 g/ml（已知才填）
          <input
            type="number"
            step=".01"
            min=".01"
            value={density}
            onChange={(e) => setDensity(e.target.value)}
          />
        </label>
      </div>
      <div className="field-grid two">
        {(['kcal', 'protein', 'carbs', 'fat'] as const).map((key) => (
          <label key={key} className="field">
            {{ kcal: '能量 kcal', protein: '蛋白质 g', carbs: '碳水 g', fat: '脂肪 g' }[key]} / 标签数量
            <input
              type="number"
              min="0"
              step=".1"
              value={values[key]}
              onChange={(e) => setValues({ ...values, [key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <label className="field">
        来源
        <select value={source} onChange={(e) => setSource(e.target.value as 'label' | 'estimate')}>
          <option value="label">本次包装标签，已核对</option>
          <option value="estimate">含估算值</option>
        </select>
      </label>
      <button className="button secondary" onClick={save}>
        填入本餐修正
      </button>
      {error && (
        <p className="small muted" role="status">
          {error}
        </p>
      )}
    </details>
  );
}
export function MealIngredientEditor({
  items,
  onChange,
  onPick,
}: {
  items: Ingredient[];
  onChange: (items: Ingredient[]) => void;
  onPick: (index: number) => void;
}) {
  const update = (index: number, item: Ingredient) => onChange(items.map((x, n) => (n === index ? item : x)));
  return (
    <>
      {items.map((i, n) => {
        const amount = ingredientAmount(i);
        const changeAmount = (key: 'low' | 'high' | 'unit', value: number | FoodUnit) => {
          const next = { ...amount, [key]: value };
          update(n, {
            ...i,
            amount: next,
            grams: next.unit === 'g' ? { low: next.low, high: next.high } : { low: 0, high: 0 },
            userCorrected: true,
          });
        };
        return (
          <div className="meal-ingredient-editor" key={`${n}-${i.name}`}>
            <div className="ingredient-edit">
              <button className="food-name" onClick={() => onPick(n)}>
                {i.name}
                <small>{nutritionSource(i)}</small>
              </button>
              <label>
                最少
                <input
                  type="number"
                  min="0"
                  step=".1"
                  value={amount.low}
                  onChange={(e) => changeAmount('low', Number(e.target.value))}
                />
              </label>
              <label>
                最多
                <input
                  type="number"
                  min="0"
                  step=".1"
                  value={amount.high}
                  onChange={(e) => changeAmount('high', Number(e.target.value))}
                />
              </label>
              <label>
                单位
                <select
                  value={amount.unit}
                  onChange={(e) => changeAmount('unit', e.target.value as FoodUnit)}
                >
                  <option value="g">g</option>
                  <option value="ml">ml</option>
                  <option value="serving">份</option>
                </select>
              </label>
              <button
                className="icon-button"
                aria-label={`移除 ${i.name}`}
                onClick={() => onChange(items.filter((_, k) => k !== n))}
              >
                <X size={16} />
              </button>
            </div>
            <div className="field-grid">
              <label className="field">
                实际吃下的比例
                <select
                  aria-label="实际吃下的比例"
                  value={
                    i.consumedFraction?.low === i.consumedFraction?.high
                      ? String(i.consumedFraction?.low ?? 1)
                      : 'range'
                  }
                  onChange={(e) => {
                    const f = Number(e.target.value);
                    update(n, { ...i, consumedFraction: { low: f, high: f }, userCorrected: true });
                  }}
                >
                  {i.consumedFraction?.low !== i.consumedFraction?.high && (
                    <option value="range">保留原估计区间</option>
                  )}
                  <option value="1">全部吃完</option>
                  <option value="0.75">约四分之三</option>
                  <option value="0.5">约一半</option>
                  <option value="0.25">约四分之一</option>
                  <option value="0">没有吃</option>
                </select>
              </label>
              <label className="field">
                分量依据
                <select
                  value={i.portionSource ?? 'estimated'}
                  onChange={(e) =>
                    update(n, {
                      ...i,
                      portionSource: e.target.value as Ingredient['portionSource'],
                      userCorrected: true,
                    })
                  }
                >
                  <option value="estimated">目测估计</option>
                  <option value="reported">自行核对或报告</option>
                  <option value="measured">实际称量</option>
                </select>
              </label>
            </div>
            <MealLabelEditor
              key={JSON.stringify(i.nutrition)}
              item={i}
              onChange={(item) => update(n, item)}
            />
          </div>
        );
      })}
    </>
  );
}
