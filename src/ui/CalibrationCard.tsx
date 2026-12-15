import { useRef, useState } from 'react';
import { Gauge } from 'lucide-react';
import type { EnergyCalibrationCheck } from '../shared/types';
import './calibration.css';

type Reading = Pick<EnergyCalibrationCheck, 'sampleDays' | 'eligible' | 'validDays' | 'windowDays' | 'impliedMaintenanceKcal' | 'formulaMaintenanceKcal' | 'suggestedOffsetKcal' | 'conclusion'>;
type Action = 'apply' | 'reset';
const number = new Intl.NumberFormat('zh-CN');
const signed = (value: number) => (value > 0 ? '+' : value < 0 ? '−' : '') + number.format(Math.abs(value));

export function CalibrationCard({ reading, activeOffset, onAction }: {
  reading: Reading;
  activeOffset: number | null;
  onAction?: (action: Action) => Promise<void>;
}) {
  const [pending, setPending] = useState<Action | null>(null);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const writing = useRef(false);
  const offset = reading.suggestedOffsetKcal;
  const hasEstimate = reading.eligible && reading.impliedMaintenanceKcal !== null && reading.formulaMaintenanceKcal !== null;
  const canApply = reading.eligible && offset !== null && Math.abs(offset) >= 10 && offset !== activeOffset;

  async function commit(action: Action) {
    if (!onAction || writing.current) return;
    writing.current = true;
    setPending(action);
    setFeedback('');
    setError('');
    try {
      await onAction(action);
      setFeedback(action === 'apply' ? '已采纳，从今天起生效。' : '已从今天起恢复默认公式。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '更新失败，请重试。');
    } finally {
      writing.current = false;
      setPending(null);
    }
  }

  return <section className="calibration-card" aria-label="个人消耗校准参考">
    <header className="calibration-heading">
      <span className="calibration-icon" aria-hidden="true"><Gauge size={20} /></span>
      <div><h2>个人消耗校准参考</h2><p>近 {reading.windowDays} 天 · {reading.validDays} 天纳入估算</p></div>
    </header>
    {hasEstimate ? <dl className="calibration-readings">
      <div><dt>体重趋势估算</dt><dd><span>{number.format(reading.impliedMaintenanceKcal!)}</span> <small>kcal/天</small></dd></div>
      <div><dt>默认公式估算</dt><dd><span>{number.format(reading.formulaMaintenanceKcal!)}</span> <small>kcal/天</small></dd></div>
    </dl> : <p className="calibration-explanation">{reading.conclusion}</p>}
    {reading.sampleDays && <details className="calibration-samples">
      <summary>查看纳入日期和排除原因</summary>
      <p>按已记录的餐食估算。若有漏记，可在 Mac 的当天记录核对中标注。</p>
      {reading.sampleDays.slice().reverse().map(s=><div key={s.date}><time>{s.date}</time> {s.excluded ?? (s.note ? '纳入 · '+s.note : '纳入')}</div>)}
    </details>}
    <footer className="calibration-footer">
      <div><strong>{activeOffset === null ? '当前使用默认公式' : '已启用校准 · ' + signed(activeOffset) + ' kcal/天'}</strong>
        {canApply && <p>建议从今天起调整 {signed(offset!)} kcal/天</p>}
        {hasEstimate && !canApply && activeOffset === null && <p>近期记录与默认公式接近</p>}
        {!onAction && (canApply || activeOffset !== null) && <p>可在 Mac 能量首页调整</p>}
      </div>
      {onAction && (canApply || activeOffset !== null) && <div className="calibration-actions">
        {canApply && <button type="button" className="button primary" disabled={pending !== null} onClick={() => void commit('apply')}>{pending === 'apply' ? '正在采纳…' : '采纳校准'}</button>}
        {activeOffset !== null && <button type="button" className="button secondary" disabled={pending !== null} onClick={() => void commit('reset')}>{pending === 'reset' ? '正在恢复…' : '恢复默认公式'}</button>}
      </div>}
    </footer>
    {feedback && <p role="status" className="calibration-feedback">{feedback}</p>}
    {error && <p role="alert" className="calibration-feedback">{error}</p>}
  </section>;
}
