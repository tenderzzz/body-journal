import { useState } from 'react';
import { SwimStyleFields } from '../ui/SwimStyleFields';
import type { RunEntry } from '../shared/types';
import { swimmingEstimate } from '../shared/swimming';
import { SWIM_STROKE_LABELS } from '../shared/cardio';
import type { PhoneAnalysis } from './analysis';

const fields = [
  ['minutes', '实际游动时长（分钟）'],
  ['elapsedMinutes', '含休息的总时长（分钟）'],
  ['activeKcal', '设备活动热量（kcal）'],
  ['totalKcal', '设备总热量（kcal）'],
] as const;
type Patch = Parameters<PhoneAnalysis['correctSwim']>[1];

export function SwimEditor({ run, disabled, editable, save }: {
  run: RunEntry;
  disabled: boolean;
  editable: boolean;
  save: (changes: Patch, close: () => void) => void;
}) {
  const [editing, edit] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const value = (key: keyof RunEntry) => draft[key] ?? String(run[key] ?? '');
  const change = (key: string, s: string) => setDraft({ ...draft, [key]: s });
  const changes: Patch = {};
  for (const [key] of fields) {
    if (value(key) !== String(run[key] ?? '')) changes[key] = value(key) === '' ? null : Number(value(key));
  }
  for (const key of ['effort', 'swimStroke'] as const) {
    if (value(key) !== (run[key] ?? '')) changes[key] = value(key) || null;
  }
  const device = run.activeKcal !== undefined ? '活动热量 ' + run.activeKcal + ' kcal' :
    run.totalKcal !== undefined ? '总热量 ' + run.totalKcal + ' kcal' : null;
  const estimate = !device && run.completion === 'completed' ? swimmingEstimate(run) : null;
  return (
    <div className="swim-editor">
      <p>{estimate?.basis ?? [
        run.swimStroke ? SWIM_STROKE_LABELS[run.swimStroke] : '游泳',
        run.minutes && '实际游动 ' + run.minutes + ' 分钟',
        run.elapsedMinutes && '总计 ' + run.elapsedMinutes + ' 分钟',
        device,
      ].filter(Boolean).join(' · ')}{run.km ? ' · ' + Math.round(run.km * 1000) + ' 米' : ''}</p>
      {estimate?.assumed && <p><small>游动占比是估算假设，填写实际游动时长可排除休息时间。</small></p>}
      {editable && (editing ?
        <fieldset disabled={disabled}>
          <SwimStyleFields stroke={value('swimStroke')} effort={value('effort')} change={change} />
          {fields.map(([key, label]) => <label key={key}>{label}
            <input type="number" step="any" inputMode="decimal" min="0" placeholder="选填"
              value={value(key)} onChange={e => change(key, e.target.value)} />
          </label>)}
          <small>设备热量优先，留空可清除。更正后在本机重新计算。</small>
          <button className="primary" disabled={!Object.keys(changes).length}
            onClick={() => save(changes, () => edit(false))}>保存游泳更正</button>
          <button onClick={() => edit(false)}>取消</button>
        </fieldset> :
        <button disabled={disabled} onClick={() => { setDraft({}); edit(true); }}>更正游泳数据</button>
      )}
    </div>
  );
}
