import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import { FoodCatalog } from '../../electron/core/nutrition';
import { FOOD_UNIT_NAMES, ingredientAmount, normalizeFoodName } from '../shared/food';
import {
  formatIngredientPortion, recipesForSave, materializePicks, pickQuickMeal, quickQuantityScale, QUICK_MEAL_RATIOS, scaleQuickIngredient,
  type QuickMealItemDraft, type QuickMealOption, type QuickMealPick,
} from '../shared/quick-meals';
import type { Food, Range } from '../shared/types';
import './quick-meal.css';

type MealLibrary = { options: QuickMealOption[]; catalog: FoodCatalog; search?:(query:string)=>Promise<Food[]> };
const emptyLibrary: MealLibrary = { options: [], catalog: new FoodCatalog([]) };

export function useQuickMeal(enabled: boolean, load: () => Promise<MealLibrary>) {
  const [extras,setExtras] = useState<Food[]>([]);
  const [library, setLibrary] = useState(emptyLibrary);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [picks, setPicks] = useState<QuickMealPick[]>([]);
  const [mealScale, setMealScale] = useState(1);
  useEffect(() => {
    if (!enabled) {
      setPicks([]);
      setMealScale(1);
      return;
    }
    let active = true;
    setStatus('loading');
    load().then(data => {
      if (active) { setLibrary(data); setStatus('ready'); }
    }).catch(() => { if (active) setStatus('error'); });
    return () => { active = false; };
  }, [enabled, load, attempt]);

  const catalog=useMemo(()=> extras.length ? new FoodCatalog([...library.catalog.foods,...extras]) : library.catalog,[library,extras]);
  const meal = useMemo(() => picks.length ? materializePicks(picks, mealScale, catalog) : null,
    [picks, mealScale, catalog]);
  function recipes() { return recipesForSave(library.options,picks,meal?.ingredients ?? []); }
  const issue = meal?.issue || meal && (meal.ingredients.length > 40 ? '一餐最多保存 40 项食材，请移除部分食材。'
    : !meal.macros ? '部分食材缺少营养数据，请核对所选餐食。' : '');
  function remove(id: string) {
    setPicks(previous => previous.filter(p => p.id !== id));
    if (picks.length === 1) setMealScale(1);
  }
  function change(pick: QuickMealPick, promote=false) {
    setPicks(previous => previous.map(p => p.id === pick.id ? {...pick,promote} : p));
  }
  function add(pick: QuickMealPick) {
    setPicks(previous => previous.some(p => p.id === pick.id) ? previous : [...previous, pick]);
  }
  return { options: library.options, status, reload: () => setAttempt(n => n + 1), picks, mealScale,
    setMealScale:(n:number)=>{setMealScale(n);setPicks(prev=>prev.map(p=>({...p,promote:false})));},
    recipes, meal, issue, remove, change, add, search:library.search,
    catalog, register:(food:Food)=>{if(!catalog.get(food.id))setExtras(prev=>[...prev,food]);} };
}

export function useMacQuickMeal(enabled: boolean, run: <T>(action: string, payload?: unknown) => Promise<T>) {
  const load = useCallback(async () => {
    const data = await run<{ options: QuickMealOption[]; catalogFoods: Food[] }>('meal:quickOptions');
    return { options: data.options, catalog: new FoodCatalog(data.catalogFoods), search:(query:string)=>run<Food[]>('food:search',{query}) };
  }, [run]);
  return useQuickMeal(enabled, load);
}

function amount(range: Range, precision = 0) {
  const low = Number(range.low.toFixed(precision)), high = Number(range.high.toFixed(precision));
  return low === high ? String(low) : low + '–' + high;
}

function PortionControl({ label, value, change, presets = false, item, parentScale = 1 }: {
  label: string; value: number; change: (v: number, exact?: boolean) => void; presets?: boolean;
  item?: QuickMealItemDraft; parentScale?: number;
}) {
  const valid = Number.isFinite(value) && value > 0;
  const base = item && ingredientAmount(item.base);
  const current = item && valid && Number.isFinite(parentScale)
    ? ingredientAmount(scaleQuickIngredient(item.base, parentScale * value, item.exact)) : undefined;
  const basis = item?.base.nutrition?.labelBasis;
  const unit = base && FOOD_UNIT_NAMES[base.unit];
  return <div className="meal-portion">
    <label className="meal-portion-title"><span>{label}</span>
      <span className="meal-number"><input aria-label={label + '倍数'} type="number" inputMode="decimal" min="0" step="any"
        value={Number.isFinite(value) ? Number(value.toPrecision(12)) : ''}
        onChange={e => change(e.currentTarget.valueAsNumber)} />倍</span>
    </label>
    {item && base && base.high > 0 && <label className="meal-portion-title">
      <span>实际用量{basis && <small>标签每 {basis.quantity} {FOOD_UNIT_NAMES[basis.unit]}</small>}</span>
      <span className="meal-number"><input aria-label={label + '实际用量'} type="number" inputMode="decimal" min="0" step="any"
        disabled={!(parentScale > 0) || !Number.isFinite(parentScale)}
        value={current && current.low === current.high && Number.isFinite(current.low) ? current.low : ''}
        placeholder={current && current.low !== current.high ? amount(current, 2) : undefined}
        onChange={e => change(quickQuantityScale(item.base, e.currentTarget.valueAsNumber, parentScale), true)} />{unit}</span>
    </label>}
    {presets && <div className="meal-stops" role="group" aria-label={label + '快捷档'}>
      {QUICK_MEAL_RATIOS.map(v => <button type="button" key={v} aria-pressed={value === v} onClick={() => change(v)}>{v}×</button>)}
    </div>}
    <input type="range" aria-label={label} aria-valuetext={valid ? value + ' 倍' : '请填写份量'}
      min={valid ? Math.min(0.25, value) : 0.25} max={Math.max(basis ? 10 : 6, valid ? Math.ceil(value) : 1)} step={0.05}
      value={valid ? value : 1} onChange={e => change(Number(e.currentTarget.value))} />
  </div>;
}

type Picker=ReturnType<typeof useQuickMeal>;
function RecipeControls({picker,pick,option}:{picker:Picker;pick:QuickMealPick;option:QuickMealOption}) {
  const [query,setQuery]=useState(''), [results,setResults]=useState<Food[]>([]);
  const [confirm,ask]=useState(false);
  const [error,show]=useState('');
  useEffect(()=>{ ask(false); },[pick,picker.mealScale]);
  useEffect(()=>{
    let active=true;
    setResults([]);show('');
    if(!query.trim())return;
    const timer=setTimeout(async()=>{
      try{
        const foods=await (picker.search?.(query.trim()) ?? picker.catalog.search(query.trim()));
        if(active) {
          const usable=foods.filter(f=>[f.kcal,f.protein,f.carbs,f.fat].every(n=>n!==null)).slice(0,6);
          setResults(usable);
          if(!usable.length)show('未找到营养数据完整的食材。');
        }
      }catch{if(active)show('查询失败，请重试。');}
    },170);
    return ()=>{active=false;clearTimeout(timer);};
  },[query,picker.search,picker.catalog]);
  function select(last:boolean) {
    picker.change({...pickQuickMeal(pick.id,pick.name,last?option.last!.items:option.ingredients),variant:last?'last':'usual'});
    setQuery('');
  }
  const usingLast=pick.variant==='last';
  const selected=picker.meal?.ingredients.filter(i=>i.quickMealSourceId===pick.id)??[];
  return <div className="recipe-switch">
    <div className="journal-toggle">
      <button type="button" aria-pressed={!usingLast} onClick={()=>select(false)}>平常份</button>
      <button type="button" disabled={!option.last} aria-pressed={usingLast} onClick={()=>select(true)}>照上次</button>
    </div>
    <small>{option.last ? '上次 '+new Date(option.last.at).toLocaleDateString('zh-CN')+' · '+amount(option.last.macros.kcal)+' kcal' : '暂无完整记录'}</small>
    {option.kind==='dish' && <>
      <details className="recipe-extra">
        <summary>加食材</summary>
        <input type="text" aria-label="搜索加餐食材" placeholder="搜索食材，如牛肉、米饭" value={query} onChange={e=>setQuery(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}/>
        {results.map(food=><button key={food.id} type="button" onClick={()=>{
          picker.register(food);
          const base={name:(food.zh??food.description).slice(0,150),foodId:food.id,grams:{low:100,high:100},assumption:'本次添加食材'};
          picker.change({...pick,items:[...pick.items,{key:String(pick.items.length),base,scale:1,included:true,exact:true}]});
          setQuery('');
        }}>{food.zh??food.description} · {food.kcal} kcal / 100 g</button>)}
        {error && <small>{error}</small>}
      </details>
      {pick.promote ? <p>保存这餐时更新平常份。<button type="button" onClick={()=>picker.change(pick)}>撤销</button></p>
        : confirm ? <div className="recipe-confirm"><small>{selected.map(i=>i.name+' '+formatIngredientPortion(i)).join('、')}</small>
          <button type="button" onClick={()=>picker.change(pick,true)}>确认设为平常份</button>
          <button type="button" onClick={()=>ask(false)}>取消</button></div>
        : <div><small>仅调整本次</small> <button type="button" disabled={!!picker.issue} onClick={()=>ask(true)}>更新平常份</button></div>}
    </>}
  </div>;
}

export function QuickMealPicker({ picker }: { picker: ReturnType<typeof useQuickMeal> }) {
  const { options, picks, mealScale, meal, status } = picker;
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const index = useMemo(() => options.map(option => ({
    option, terms: normalizeFoodName([option.brand, option.name, ...(option.aliases ?? [])].filter(Boolean).join(' ')),
  })), [options]);
  const words = query.trim().split(/\s+/).map(normalizeFoodName).filter(Boolean);
  const visible = words.length ? index.filter(row => words.every(word => row.terms.includes(word))) : index;
  const selected = new Set(picks.map(p => p.id));
  const macros = meal?.macros;

  function remove(id: string) {
    if (picks.length === 1) setExpanded(false);
    picker.remove(id);
  }
  return <section className="meal-picker" aria-label="常吃快选">
    <div className="meal-search">
      <Search size={18} aria-hidden="true" />
      <input type="search" aria-label="搜索餐食、食物或补剂" placeholder="搜索餐食、食物或补剂" value={query}
        onChange={e => setQuery(e.currentTarget.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault(); }} />
      {query && <button className="meal-icon" type="button" aria-label="清除搜索" onClick={() => setQuery('')}><X size={15} /></button>}
      <span className="meal-result-count">{visible.length} 项</span>
    </div>
    <div className="meal-options" role="group" aria-label="档案快选清单">
      {(['dish', 'food'] as const).map(kind => {
        const rows = visible.filter(({ option }) => option.kind === kind);
        if (!rows.length) return null;
        const title = kind === 'dish' ? '常吃餐食' : '常用食物与补剂';
        return <div role="group" aria-label={title} key={kind}>
          <h3 className="meal-group-title">{title}</h3>
          {rows.map(({ option }) => {
            const name = [option.brand, option.name].filter(Boolean).join(' '), checked = selected.has(option.id);
            return <label key={option.id} className="meal-option" data-selected={checked}>
              <input type="checkbox" checked={checked} disabled={!option.macros} aria-label={name} onChange={() =>
                checked ? remove(option.id) : picker.add(pickQuickMeal(option.id, name, option.ingredients))} />
              <span className="meal-option-copy"><strong>{name}</strong>
                <small>{option.kind === 'food' ? (option.serving ? '标签份量 · ' + option.serving : '份量待核对') : '平常份 · 已记录 ' + option.count + ' 次'}</small>
              </span>
              <span className="meal-energy">{option.macros ? <>{amount(option.macros.kcal)} <small>kcal</small></> : <small>营养待核对</small>}</span>
            </label>;
          })}
        </div>;
      })}
      {!visible.length && <div className="meal-empty" role="status">
        {status === 'loading' ? '正在读取常吃餐食…' : status === 'error' ? '常吃餐食读取失败。'
          : words.length ? '没有匹配的项目' : '档案里还没有常吃餐食或常用食物，可在下方直接记录。'}
        {status === 'error' && <button type="button" onClick={picker.reload}>重试</button>}
      </div>}
    </div>
    {picks.length > 0 && <>
      <button type="button" className="meal-selection" aria-expanded={expanded} aria-controls={detailsId}
        onClick={() => setExpanded(v => !v)}>
        <span>已选 <b>{picks.length}</b> 项 · {picks.some(p=>p.promote)?'将更新平常份':'份量与照上次'}</span>
        <span className="meal-selection-total"><strong aria-live="polite">{macros ? amount(macros.kcal) + ' kcal' : '待核对'}</strong><ChevronDown size={16} /></span>
      </button>
      <div hidden={!expanded} id={detailsId} className="meal-adjustments">
        <PortionControl label="整餐份量" value={mealScale} change={picker.setMealScale} presets />
        {picks.map(pick => {
          const option=options.find(o=>o.id===pick.id);
          const single = pick.items.length === 1 ? pick.items[0] : undefined;
          function updateItem(key: string, patch: Partial<QuickMealItemDraft>) {
            const items = pick.items.map(item => item.key === key ? { ...item, ...patch } : item);
            if (items.every(item => !item.included)) remove(pick.id);
            else picker.change({ ...pick, items });
          }
          return <div className="meal-picked" key={pick.id}>
            <div className="meal-picked-title"><strong>{pick.name}</strong>
              <button className="meal-icon" type="button" aria-label={'移除' + pick.name} onClick={() => remove(pick.id)}><X size={16} /></button>
            </div>
            {option && <RecipeControls picker={picker} pick={pick} option={option}/>}
            <PortionControl label={pick.name + '份量'} value={pick.scale} item={single} parentScale={mealScale * (single?.scale ?? 1)}
              change={(scale, exact = false) => picker.change({ ...pick, scale, items: single ? [{ ...single, exact }] : pick.items })} />
            {pick.items.length > 1 && <details className="meal-items"><summary>单品微调 · {pick.items.filter(i => i.included).length} 项食材</summary>
              {pick.items.map(item => <div className="meal-item" key={item.key}>
                <label><input type="checkbox" checked={item.included} onChange={e => updateItem(item.key, { included: e.currentTarget.checked })} />
                  <span>{item.base.name}</span>
                  <small>{item.included ? Number.isFinite(mealScale * pick.scale * item.scale)
                    ? formatIngredientPortion(scaleQuickIngredient(item.base, mealScale * pick.scale * item.scale, item.exact)) : '待填写' : '未计入'}</small>
                </label>
                {item.included && <PortionControl label={item.base.name + '比例'} value={item.scale} item={item} parentScale={mealScale * pick.scale}
                  change={(scale, exact = false) => updateItem(item.key, { scale, exact })} />}
              </div>)}
            </details>}
          </div>;
        })}
        {macros && <dl className="meal-nutrients">{([['蛋白质', macros.protein], ['碳水', macros.carbs], ['脂肪', macros.fat]] as const)
          .map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{amount(value, 1)} g</dd></div>)}</dl>}
      </div>
      {picker.issue && <p className="meal-empty" role="alert">{picker.issue}</p>}
    </>}
  </section>;
}
