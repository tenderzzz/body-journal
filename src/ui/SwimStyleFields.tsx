import { SWIM_STROKE_LABELS } from '../shared/cardio';
import { swimIntensity } from '../shared/swimming';

export function SwimStyleFields({ stroke, effort, change }: {
  stroke: string;
  effort: string;
  change: (key: 'swimStroke' | 'effort', value: string) => void;
}) {
  return <>
    <label className="field">泳姿
      <select value={stroke} onChange={e => change('swimStroke', e.target.value)}>
        <option value="">未注明</option>
        {Object.entries(SWIM_STROKE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
    <label className="field">游泳强度
      <select value={swimIntensity(effort)} onChange={e =>
        change('effort', e.target.value === 'unknown' ? '' : e.target.value === 'vigorous' ? '高强度' : '休闲')}>
        <option value="unknown">未注明</option>
        <option value="leisure">休闲游</option>
        <option value="vigorous">高强度训练或比赛</option>
      </select>
    </label>
  </>;
}
