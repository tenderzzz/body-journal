import { useEffect,useState } from 'react';
import { baselineLabel,PART_NAMES } from '../shared/exercises';
import { beginWorkout,canConfirm,roundComplete,compareSet,exerciseKey,finishWorkout,type PriorSession,type WorkoutDraft,type DraftSet } from '../shared/repeat-training';
import './journal-tools.css';

export function useRepeatTraining(active:boolean,load:()=>Promise<PriorSession[]>) {
  const [sessions,set]=useState<PriorSession[]>([]);
  const [draft,change]=useState<WorkoutDraft>();
  const [error,show]=useState('');
  useEffect(()=>{
    if(!active){change(undefined);return;}
    let live=true;
    show('');
    load().then(items=>{if(live)set(items);}).catch(()=>{if(live)show('无法读取历史训练，仍可直接手写。');});
    return ()=>{live=false;};
  },[active,load]);
  const matchesDate=!draft || sessions.some(s=>s.id===draft.session.id);
  const workout=active && draft && matchesDate ? finishWorkout(draft) : undefined;
  return {sessions,draft,change,workout,matchesDate,blocked:!!(active && draft && !workout),error};
}
type Controller=ReturnType<typeof useRepeatTraining>;
function remaining(until:number) {return Math.max(0,Math.ceil((until-Date.now())/1000));}
function RestClock({until,cancel}:{until:number;cancel:()=>void}) {
  const [left,set]=useState(()=>remaining(until));
  useEffect(()=>{
    const timer=setInterval(()=>{const n=remaining(until);set(n);if(!n)clearInterval(timer);},250);
    return ()=>clearInterval(timer);
  },[until]);
  return <div className="rest-clock"><b role="timer">{left?'休息 '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0'):'休息结束'}</b>
    <button type="button" onClick={cancel}>{left?'跳过':'关闭'}</button></div>;
}
export function RepeatTraining({state}:{state:Controller}){
  const {sessions,draft,change,error}=state;
  const [rest,setRest]=useState(90), [until,start]=useState(0);
  const [discard,ask]=useState(false);
  if(!draft) return <section className="journal-tool previous-workout">
    <strong>沿用上次训练</strong>
    {sessions.length===0 && <small>{error || '完成并确认一次力量训练后，这里会显示上次的动作和组数。'}</small>}
    <div className="workout-choices">{sessions.map(s=><button type="button" key={s.id} onClick={()=>change(beginWorkout(s))}>
      <b>{PART_NAMES[s.part]} · {new Date(s.at).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})}</b>
      <small>{[...new Set(s.sets.map(row=>row.exercise))].join('、')}</small>
    </button>)}</div>
  </section>;
  const {rows}=draft;
  const groups=new Map<string,number[]>();
  rows.forEach((r,n)=>{const key=exerciseKey(r.prior);groups.set(key,[...(groups.get(key)??[]),n]);});
  const drops=rows.some(r=>r.prior.setType==='drop');
  const count=rows.filter(r=>r.done).length;
  function patch(n:number,v:Partial<DraftSet>) {
    change({...draft!,rows:rows.map((r,i)=>i===n?{...r,done:false,...v}:r)});
    if(v.done && rest && roundComplete(rows,n))start(Date.now()+rest*1000);
    ask(false);
  }
  function leave(){if(count && !discard){ask(true);return;}change(undefined);start(0);ask(false);}
  return <section className="journal-tool previous-workout">
    <div className="journal-line"><strong>{PART_NAMES[draft.session.part]} · 已确认 {count} / {rows.length} {drops?'项':'组'}</strong>
      <button type="button" onClick={leave}>{discard?'确认放弃本次':'换训练'}</button></div>
    <div className="journal-line">
      <label>组间休息 <select value={rest} onChange={e=>{start(0);setRest(+e.target.value);}}>
        {[0,30,60,90,120,150,180,240,300].map(n=><option key={n} value={n}>{n?n+' 秒':'关闭'}</option>)}</select></label>
      {!!rest && <button type="button" onClick={()=>start(Date.now()+rest*1000)}>开始计时</button>}
    </div>
    {until>0 && <RestClock key={until} until={until} cancel={()=>start(0)}/>}
    {!state.matchesDate && <small role="alert">发生时间已变化，请重新选择此前的训练。</small>}
    <small>{drops?'递减组每轮确认完才开始休息。':'确认后开始休息。'}只保存已确认的内容，修改数字后需重新确认。</small>
    {draft.session.sets.reduce((n,s)=>n+s.sets,0)>150 && <small>单次最多记录 150 组，已载入前 150 组。</small>}
    {[...groups.values()].map(indices=>{
      const s=rows[indices[0]].prior;
      return <div className="repeat-group" key={exerciseKey(s)}>
        <b>{s.exercise}</b><small>{baselineLabel(s)}{s.side==='left'?' · 左侧':s.side==='right'?' · 右侧':''}</small>
        <div className="repeat-row"><small>上次</small><small>本次 kg</small><small>次数</small><small>完成</small></div>
        {indices.map((i,n)=>{
          const r=rows[i], p=r.prior, stage=p.setType==='drop'&&p.round&&p.dropStage?p.round+'轮 '+p.dropStage+'档':'',label=s.exercise+(stage||'第'+(n+1)+'组');
          return <div className="repeat-row" key={i} data-done={r.done}>
            <div><small>{r.extra?'新增':(p.kg??'自重')+' × '+p.reps}</small>
            {p.setType==='warmup'&&<small>热身</small>}{p.setType==='drop'&&<small>{stage||'递减'}</small>}</div>
            {p.loadBasis==='bodyweight'?<small>自重</small>:<input type="number" aria-label={label+'重量'} step="any" inputMode="decimal"
              value={r.kg} onChange={e=>patch(i,{kg:e.target.value})}/>}
            <input type="number" inputMode="numeric" aria-label={label+'次数'} step="any" value={r.reps} onChange={e=>patch(i,{reps:e.target.value})}/>
            <button type="button" disabled={!canConfirm(r)} aria-label={label+'完成'} aria-pressed={r.done} onClick={()=>patch(i,{done:!r.done})}>{r.done?'✓':'确认'}</button>
            {r.done && <small className="set-delta">与上次相比 · {compareSet(r)}</small>}
            {!canConfirm(r) && <small className="set-delta">请填写 0–1000 kg 和 1–200 次整数。</small>}
          </div>;
        })}
        <button type="button" disabled={rows.length>=150} onClick={()=>{
          const last=indices.at(-1)!,next=[...rows];
          next.splice(last+1,0,{...rows[last],prior:{...rows[last].prior,setType:'work',groupId:undefined,round:undefined,dropStage:undefined},extra:true,done:false});
          change({...draft,rows:next});
        }}>＋ 加一组</button>
      </div>;
    })}
  </section>;
}
