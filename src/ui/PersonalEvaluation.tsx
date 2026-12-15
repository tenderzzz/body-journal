import { useState } from 'react';
import { personalReport } from '../shared/evaluation';
import './journal-tools.css';

type Report=ReturnType<typeof personalReport>;
const percent=(n:number)=>Number((n*100).toFixed(1))+'%';
export function PersonalEvaluation({load}:{load:()=>Promise<Report>}) {
  const [report,set]=useState<Report>(),[busy,wait]=useState(false),[error,show]=useState('');
  async function refresh(){
    wait(true);show('');
    try{set(await load());}catch{show('读取个人评测失败，请重试。');}finally{wait(false);}
  }
  return <details className="journal-tool" onToggle={e=>{if(e.currentTarget.open)void refresh();}}>
    <summary>个人饮食估算精度</summary>
    <small>在餐食详情的「精确用量」中，选取实际称量、包装标注或已知配方，保存并加入评测。仅在本机统计。</small>
    {report && <div className="accuracy-report">
      <div className="journal-line"><b>{report.count} 项参考 · {report.meals} 餐</b>
        <button type="button" disabled={busy} onClick={()=>void refresh()}>重新统计</button></div>
      {!!report.count && <>
        <h4>哪些食材经常估偏</h4>
        {report.foods.map(f=><div className="journal-line" key={f.label}><span>{f.label} · {f.n} 项</span>
          <b>{f.bias>0?'高估 ':f.bias<0?'低估 ':'持平 '}{percent(Math.abs(f.bias))}</b></div>)}
        <h4>模型平均绝对百分比误差</h4>
        {report.models.map(m=><div className="journal-line" key={m.label}><span>{m.label} · {m.n} 项</span><b>{percent(m.error)}</b></div>)}
        <small>以估算区间中点和核对用量计算，误差越小越好。同一项重复估算先取平均，不同样本组合不能直接排名。</small>
        <h4>照片的影响</h4>
        {report.paired.length?report.paired.map(p=><div key={p.model}>{p.model} · {p.n} 对
          <small>带图 {percent(p.photo)} · 纯文字 {percent(p.text)} · 误差{p.photo>p.text?'增加':'减少'} {Number((Math.abs(p.photo-p.text)*100).toFixed(1))} 个百分点</small></div>):
          <small>需要同一食材在同一餐、同一模型下的带图和纯文字结果。只统计实际送入模型的照片。</small>}
        <h4>可直接套用的餐食</h4>
        <small>{report.recipes.length?report.recipes.map(r=>r.title+'（'+r.n+' 餐）').join('、'):'至少三次核对整餐，食材相同且每种用量在均值的 ±10% 内，才会推荐本地模板。'}</small>
        <h4>适合固定用量</h4>
        <small>{report.stable.length?report.stable.join('、')+'。这些食材至少核对过三餐，每次用量都在均值的 ±10% 内，可考虑设为平常份。':'暂未发现至少核对三餐且分量稳定的食材。'}</small>
      </>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
