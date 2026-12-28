import { useEffect, useState } from 'react';
import { FoodCatalog } from '../../electron/core/nutrition';
import { inspectMeal } from '../shared/meal-quality';
import { countUsesMass, FOOD_UNIT_NAMES, ingredientAmount } from '../shared/food';
import { adjustMeal, itemKey, previousPredictions, type Adjustment } from '../shared/meal-log';
import type { Food, HealthRecord, Range } from '../shared/types';
import './journal-tools.css';

type Run=<T=unknown>(action:string,payload?:unknown)=>Promise<T>;
const fmt=(v:Range)=>v.low===v.high?String(v.low):v.low+'–'+v.high;
export function MealReview({record:r,run,load,save}:{record:HealthRecord;run?:Run;
  load?:()=>Promise<FoodCatalog>;save?:(change:Adjustment)=>Promise<void>}) {
  const [catalog,set]=useState<FoodCatalog>(),[index,select]=useState(-1),[value,edit]=useState('');
  const [reference,mark]=useState<Adjustment['reference']>(),[busy,wait]=useState(false),[error,show]=useState('');
  const items=r.analysis?.ingredients??[];
  const item=items[index];
  const ids=JSON.stringify([...new Set(items.flatMap(i=>i.foodId?[i.foodId]:[]))]);
  useEffect(()=>{
    if(index<0)return;
    let active=true;
    (load?load():run!<Food[]>('meal:catalog',{ids:JSON.parse(ids)}).then(foods=>new FoodCatalog(foods)))
      .then(c=>{if(active)set(c);}).catch(()=>{if(active)show('食材库读取失败，请重新打开。');});
    return ()=>{active=false;};
  },[ids,load,run,index]);
  const checks=r.mealLog?.checks??[];
  if (r.deleted || r.analysisPending || !items.length) return null;
  const key=item?itemKey(items,index):'';
  const forecasts=previousPredictions(r).filter(p=>p.key===key);
  const last=forecasts.at(-1);
  const unit=item && (countUsesMass(item)?'件':FOOD_UNIT_NAMES[ingredientAmount(item).unit]);
  const change={index,amount:Number(value),reference};
  let preview:HealthRecord['analysis']=null, issue='';
  if(item && catalog && value) {
    if(!Number.isFinite(+value) || +value<=0 || +value>10000)issue='用量须大于 0 且不超过 10000。';
    else try{preview=adjustMeal(r,change,catalog).analysis;}catch(e){issue=(e as Error).message;}
  }
  async function apply(v:Adjustment){
    wait(true);show('');
    try {
      if(save)await save(v);else await run!('meal:adjust',{id:r.id,revision:r.revision,change:v});
      select(-1);mark(undefined);
    }catch(e){show((e as Error).message);}finally{wait(false);}
  }
  const warnings=r.analysis?.mealChecks??inspectMeal(items,r.analysis?.macros);
  const sources=items.flatMap(i=>i.nutrition?.reference?[i.nutrition.reference]:[]);
  return <>
  {(warnings.length>0||sources.length>0)&&<details className="journal-tool meal-checks">
    <summary>分量与营养核查 · {warnings.length+sources.length} 条</summary>
    {warnings.map((note,n)=><small key={n}>{note}</small>)}
    {sources.map((ref,n)=><small key={ref.product+n}>品牌资料估算 · {ref.product} · 中国大陆 · {ref.checkedAt.slice(0,10)}
      <br/><span style={{overflowWrap:'anywhere',userSelect:'text'}}>{ref.url}</span></small>)}
  </details>}
  <details className="journal-tool meal-review">
    <summary>精确用量 · 个人评测{checks.length?'（'+checks.length+'）':''}</summary>
    <small>填整份用量，食用比例保留。营养在本机重算。</small>
    <div className="item-choices">{items.map((i,n)=>{
      const q=ingredientAmount(i);
      return i.excludedFromTotal?null:<button type="button" key={n} aria-pressed={index===n} disabled={busy} onClick={()=>{
        select(n);edit(q.low===q.high?String(q.low):'');mark(undefined);show('');
      }}>{i.name} · {fmt(q)} {countUsesMass(i)?'件':FOOD_UNIT_NAMES[q.unit]}</button>;
    })}</div>
    {item && <fieldset disabled={busy}>
      <label className="journal-line">{item.name}（{unit}）
        <input type="number" aria-label={item.name+'精确用量'} inputMode="decimal" step="any" value={value}
          placeholder={fmt(ingredientAmount(item))} onChange={e=>edit(e.target.value)}/></label>
      {preview?.macros && <div className="meal-preview" aria-live="polite"><strong>本餐 {fmt(preview.macros.kcal)} kcal</strong>
        <small>蛋白质 {fmt(preview.macros.protein)} g · 碳水 {fmt(preview.macros.carbs)} g · 脂肪 {fmt(preview.macros.fat)} g</small></div>}
      {last?<><small>原估算 {fmt(last.range)} {unit} · {last.model}</small>
        <label className="journal-line">加入个人评测
          <select value={reference??''} onChange={e=>mark(e.target.value as Adjustment['reference']||undefined)}>
            <option value="">仅修正用量</option><option value="weighed">实际称量</option><option value="label">包装标注</option><option value="recipe">已知配方</option>
          </select></label>
        {reference && <small>将以上用量与原估算对照。同一食材只保留一份参考，随记录同步。</small>}</>
        : <small>这项没有独立的模型估算，可直接修改用量。</small>}
      <button className="journal-primary" type="button" disabled={!preview} onClick={()=>void apply(change)}>
        {reference?'保存并加入评测':'保存本次用量'}</button>
    </fieldset>}
    {checks.map(c=>{const p=c.estimates.at(-1)!;return <div className="journal-line" key={c.key}>
      <small>{p.name} · 估算 {fmt(p.range)} / 核对 {c.actual} {FOOD_UNIT_NAMES[p.unit]}</small>
      <button type="button" disabled={busy} onClick={()=>void apply({index:0,remove:c.key})}>移出评测</button></div>;})}
    {(error||issue) && <p role="alert">{error||issue}</p>}
  </details></>;
}
