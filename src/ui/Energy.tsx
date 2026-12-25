import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Flame, Info, Pencil, Plus, Check, Undo2 } from 'lucide-react';
import type {
  ActivityLevel,
  EnergyGoal,
  EnergyProfile,
  EnergyView,
  Range,
  Snapshot,
  DailyEnergyEstimate,
} from '../shared/types';
import {
  coverageOf,
  ACTIVITY_LEVELS,
  ENERGY_GOALS,
  addDays,
  dateDistance,
  mid,
  round50,
} from '../shared/energy';
import { validMemory } from '../shared/stats';
import { Modal } from './common';
import { AddRecord } from './Records';
import { localDay } from '../shared/stats';
import './energy.css';
type Run = <T = unknown>(action: string, payload?: unknown) => Promise<T>;
const span = (r: Range | null, unit = 'kcal') =>
  r ? `${Math.round(r.low)}–${Math.round(r.high)} ${unit}` : '尚无估算';
const approx = (r: Range | null) => (r ? round50(mid(r)).toLocaleString('zh-CN') : '—');
function EnergyProfileEditor({
  profile,
  snapshot,
  today,
  run,
  onClose,
  suggestedUsualSteps,
  initialEffectiveDate,
}: {
  profile?: EnergyProfile;
  snapshot: Snapshot;
  today: string;
  run: Run;
  onClose: () => void;
  suggestedUsualSteps?: number | null;
  initialEffectiveDate?: string;
}) {
  const facts = snapshot.memories.filter((m) => m.kind === 'fact' && m.confirmed && validMemory(m));
  const height =
    facts.map((m) => m.text.match(/身高\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:cm|厘米)/i)).find(Boolean)?.[1] ?? '';
  const age = facts.map((m) => m.text.match(/(?:年龄\s*[:：]?\s*)?(\d{2})\s*岁/)).find(Boolean)?.[1] ?? '';
  const sex = facts.some((m) => /男性|男生/.test(m.text))
    ? 'male'
    : facts.some((m) => /女性|女生/.test(m.text))
      ? 'female'
      : '';
  const [form, setForm] = useState({
    age: profile
      ? String(
          profile.age +
            Math.floor(
              Math.max(0, dateDistance(profile.effectiveDate, initialEffectiveDate ?? today)) / 365.2425,
            ),
        )
      : age,
    heightCm: profile ? String(profile.heightCm) : height,
    sex: profile?.sex ?? sex,
    activity: profile?.activity ?? 'seated',
    usualSteps: profile?.usualSteps === undefined ? '' : String(profile.usualSteps),
    strideCm: profile?.strideCm === undefined ? '' : String(profile.strideCm),
    low: String(profile?.strengthMinutes.low ?? 60),
    high: String(profile?.strengthMinutes.high ?? 75),
    strengthPerWeek: String(profile?.strengthPerWeek ?? 3),
    runMinutes: String(profile?.runMinutes ?? 20),
    runPerWeek: String(profile?.runPerWeek ?? 0),
    runPace: String(profile?.runPace ?? 360),
    generalAdult: profile?.generalAdult ?? true,
    effectiveDate: initialEffectiveDate ?? today,
  });
  const [confirmed, setConfirmed] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState('');
  const set = (key: keyof typeof form, value: string | boolean) => setForm((f) => ({ ...f, [key]: value }));
  const numberField = (key: keyof typeof form, label: string, props: Record<string, unknown> = {}) => (
    <label className="field">
      {label}
      <input
        type="number"
        required
        value={String(form[key])}
        onChange={(e) => set(key, e.target.value)}
        {...props}
      />
    </label>
  );
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await run('energy:profileSave', {
        effectiveDate: form.effectiveDate,
        age: Number(form.age),
        heightCm: Number(form.heightCm),
        sex: form.sex,
        activity: form.activity,
        strengthMinutes: { low: Number(form.low), high: Number(form.high) },
        strengthPerWeek: Number(form.strengthPerWeek),
        runMinutes: Number(form.runMinutes),
        runPerWeek: Number(form.runPerWeek),
        runPace: Number(form.runPace),
        generalAdult: form.generalAdult,
        ...(form.usualSteps !== '' ? { usualSteps: Number(form.usualSteps) } : {}),
        ...(form.strideCm !== '' ? { strideCm: Number(form.strideCm) } : {}),
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '资料没有保存，请重试');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title="能量计算资料" onClose={onClose}>
      <form onSubmit={save}>
        <div className="modal-body">
          <p className="small muted">填写生效时的资料。体重沿用“记身体”的测量，不需要重复填写。</p>
          {!profile && (height || age || sex) && (
            <p className="energy-note">部分字段来自已确认的长期档案，请核对后保存。</p>
          )}
          <div className="field-grid three">
            {numberField('age', '生效时年龄', { min: 18, max: 100, step: 1 })}
            {numberField('heightCm', '身高 cm', { min: 100, max: 250, step: 0.1 })}
            <label className="field">
              公式使用的性别参数
              <select
                aria-label="公式使用的性别参数"
                required
                value={form.sex}
                onChange={(e) => set('sex', e.target.value)}
              >
                <option value="">请选择</option>
                <option value="male">男性参数</option>
                <option value="female">女性参数</option>
              </select>
            </label>
          </div>
          <label className="field">
            日常活动（不含专门训练）
            <select
              aria-label="日常活动（不含专门训练）"
              value={form.activity}
              onChange={(e) => set('activity', e.target.value)}
            >
              {Object.entries(ACTIVITY_LEVELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
          <div className="field-grid">
            <label className="field">
              平常非训练步数（选填）
              <input
                aria-label="平常非训练步数"
                type="number"
                min="0"
                max="100000"
                step="1"
                value={form.usualSteps}
                onChange={(e) => set('usualSteps', e.target.value)}
                placeholder="日常活动档位所代表的平常一天"
              />
            </label>
            <label className="field">
              步行步长 cm（选填）
              <input
                aria-label="步行步长 cm"
                type="number"
                min="20"
                max="150"
                step=".1"
                value={form.strideCm}
                onChange={(e) => set('strideCm', e.target.value)}
                placeholder="留空按身高估算，并保留范围"
              />
            </label>
          </div>
          <p className="small muted">
            保存时会固定日常基线与对应步数参考：优先手填，其次采用生效日前28天至少7个完整记录日的中位数，历史不足则用暂定范围。之后的滚动历史仅作为更新建议。
            {profile?.usualSteps === undefined && suggestedUsualSteps != null
              ? `当前滚动历史建议为 ${suggestedUsualSteps} 步，可填写并保存新版资料。`
              : ''}
          </p>
          <h3 className="energy-form-title">平常一周的训练</h3>
          <p className="small muted">用于起始目标建议。缺少力量时长时，会使用你在这里确认的范围。</p>
          <div className="field-grid three">
            {numberField('strengthPerWeek', '力量训练 次／周', { min: 0, max: 14, step: 0.5 })}
            {numberField('low', '每次力量时长下限 分钟', { min: 1, max: 360 })}
            {numberField('high', '每次力量时长上限 分钟', { min: 1, max: 360 })}
          </div>
          <div className="field-grid three">
            {numberField('runPerWeek', '跑步 次／周', { min: 0, max: 14, step: 0.5 })}
            {numberField('runMinutes', '每次跑步时长 分钟', { min: 1, max: 360 })}
            {numberField('runPace', '常规跑步配速 秒／公里', { min: 160, max: 860 })}
          </div>
          <label className="field">
            生效日期
            <input
              type="date"
              required
              value={form.effectiveDate}
              max={today}
              onChange={(e) => set('effectiveDate', e.target.value)}
            />
          </label>
          <p className="small muted">
            默认今天生效。选择较早日期可回算，请填写当时适用的资料；过去的版本仍会保留。
          </p>
          <label className="check">
            <input
              type="checkbox"
              checked={form.generalAdult}
              onChange={(e) => set('generalAdult', e.target.checked)}
            />
            属于一般成年人健身场景，没有特殊医疗营养需求
          </label>
          {!form.generalAdult && (
            <p className="small muted">可以保存资料、查看估算；不会自动提供饮食目标。</p>
          )}
          {error && (
            <p role="alert" className="classification-error">
              {error}
            </p>
          )}
        </div>
        <footer className="modal-footer energy-profile-footer">
          <label className="check energy-confirm">
            <input
              type="checkbox"
              required
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            我已核对以上资料、活动档位和常规训练时长
          </label>
          <div className="button-row">
            <button type="button" className="button secondary" onClick={onClose}>
              取消
            </button>
            <button className="button primary" disabled={!confirmed || saving}>
              {saving ? '保存中' : '保存计算资料'}
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}

function TargetEditor({
  view,
  run,
  onClose,
  proteinDefault,
}: {
  view: EnergyView;
  run: Run;
  onClose: () => void;
  proteinDefault: number | null;
}) {
  const target = view.currentTarget;
  const [mode, setMode] = useState<EnergyGoal>(target?.mode ?? 'maintain'),
    [kcal, setKcal] = useState(target ? String(target.kcal) : ''),
    [protein, setProtein] = useState(
      (target?.protein ?? proteinDefault) ? String(target?.protein ?? proteinDefault) : '',
    ),
    [origin, setOrigin] = useState<'manual' | 'initial'>('manual');
  const [suggestion, setSuggestion] = useState(view.initialSuggestion),
    [loading, setLoading] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setLoading(true);
    run<EnergyView>('energy:get', { mode })
      .then((v) => {
        if (active) setSuggestion(v.initialSuggestion);
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mode]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      await run('energy:targetSave', {
        effectiveDate: view.today,
        mode,
        kcal: Number(kcal),
        protein: protein ? Number(protein) : null,
        origin,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '目标没有保存');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title="确认每日饮食目标" onClose={onClose}>
      <form onSubmit={save}>
        <div className="modal-body">
          <p className="small muted">目标从今天生效。日常消耗会随记录更新，确认的饮食目标保持稳定。</p>
          <label className="field">
            当前目标
            <select
              aria-label="当前目标"
              value={mode}
              onChange={(e) => setMode(e.target.value as EnergyGoal)}
            >
              {Object.entries(ENERGY_GOALS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <div className="energy-suggestion">
            {loading ? (
              <p>正在计算起始参考…</p>
            ) : suggestion ? (
              <>
                <strong>起始参考 {suggestion.kcal.toLocaleString()} kcal／天</strong>
                <p>
                  常规一周的日均维持消耗参考 {span(suggestion.maintenance)}。
                  {mode === 'lose'
                    ? '减脂起点取90%。'
                    : mode === 'gain'
                      ? '增肌起点取105%。'
                      : '维持取100%。'}
                  这只是待确认的起点。
                </p>
                {suggestion.protein !== null && (
                  <p>规律训练的蛋白质起点约 {suggestion.protein} g／天（1.6 g/kg）。</p>
                )}
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => {
                    setKcal(String(suggestion.kcal));
                    if (!protein && suggestion.protein) setProtein(String(suggestion.protein));
                    setOrigin('initial');
                  }}
                >
                  填入参考数值
                </button>
              </>
            ) : (
              <p>补充适用的计算资料和体重后，可查看起始参考。你也可以手动填写已有目标。</p>
            )}
          </div>
          <div className="field-grid">
            <label className="field">
              每日能量目标 kcal
              <input
                type="number"
                min="1000"
                max="6000"
                step="1"
                required
                value={kcal}
                onChange={(e) => {
                  setKcal(e.target.value);
                  setOrigin('manual');
                }}
              />
            </label>
            <label className="field">
              每日蛋白质目标 g（选填）
              <input
                type="number"
                min="1"
                max="400"
                step=".1"
                value={protein}
                onChange={(e) => {
                  setProtein(e.target.value);
                  setOrigin('manual');
                }}
              />
            </label>
          </div>
          {target && (
            <p className="small muted">
              已有目标已保留在输入框中。选择“填入参考数值”才会替换，保存后可以撤销。
            </p>
          )}
          {error && (
            <p className="classification-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="modal-footer">
          <button type="button" className="button secondary" onClick={onClose}>
            取消
          </button>
          <button className="button primary" disabled={saving || !kcal}>
            {saving ? '保存中' : '确认目标'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

function EnergyTrend({ days, onSelect }: { days: EnergyView['days']; onSelect: (date: string) => void }) {
  const vals = days
    .flatMap((d) => [d.expenditure?.high, d.intake.kcal?.high, d.target?.kcal])
    .filter((v): v is number => v !== undefined);
  if (!vals.length) return <div className="chart-empty">补充计算资料或餐食后，这里会显示每日能量趋势。</div>;
  const W = 760,
    H = 220,
    L = 48,
    R = 14,
    T = 20,
    B = 30,
    max = Math.ceil(Math.max(...vals) / 500) * 500 || 500;
  const x = (i: number) => L + (i / (days.length - 1)) * (W - L - R),
    y = (n: number) => T + (1 - n / max) * (H - T - B);
  return (
    <svg
      className="energy-trend"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label="每日消耗参考区间、已记摄入和固定饮食目标；空心圆表示饮食尚未记齐"
    >
      {[0, 0.5, 1].map((n) => (
        <g key={n}>
          <line x1={L} x2={W - R} y1={y(n * max)} y2={y(n * max)} stroke="#dce7df" strokeDasharray="3 5" />
          <text x={L - 9} y={y(n * max) + 4} textAnchor="end">
            {Math.round(n * max)}
          </text>
        </g>
      ))}
      <g aria-hidden="true">
        {days.map((d, i) => {
          const prev = days[i - 1];
          return i > 0 && d.expenditure && prev.expenditure ? (
            <polygon
              key={d.date}
              points={`${x(i - 1)},${y(prev.expenditure.low)} ${x(i - 1)},${y(prev.expenditure.high)} ${x(i)},${y(d.expenditure.high)} ${x(i)},${y(d.expenditure.low)}`}
              fill="#dcece3"
            />
          ) : null;
        })}
      </g>
      <g aria-hidden="true">
        {days.map((d, i) => {
          const prev = days[i - 1];
          return (
            <g key={d.date}>
              {i > 0 && d.target && prev.target && (
                <line
                  x1={x(i - 1)}
                  x2={x(i)}
                  y1={y(prev.target.kcal)}
                  y2={y(d.target.kcal)}
                  stroke="#a58a50"
                  strokeWidth="1.5"
                  strokeDasharray="5 4"
                />
              )}
              {d.expenditure && (
                <line
                  x1={x(i)}
                  x2={x(i)}
                  y1={y(d.expenditure.low)}
                  y2={y(d.expenditure.high)}
                  stroke="#54876b"
                />
              )}
            </g>
          );
        })}
      </g>
      {days.map((d, i) => (
        <g key={d.date}>
          {d.intake.kcal && (
            <circle
              cx={x(i)}
              cy={y(mid(d.intake.kcal))}
              r="4"
              fill={d.intake.complete ? '#327258' : '#fff'}
              stroke="#327258"
              strokeWidth="1.7"
            />
          )}
          <rect
            x={x(i) - Math.max(7, (W - L - R) / days.length / 2)}
            y={T}
            width={Math.max(14, (W - L - R) / days.length)}
            height={H - T - B}
            fill="transparent"
            role="button"
            tabIndex={0}
            aria-label={`查看 ${d.date} 的能量`}
            onClick={() => onSelect(d.date)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect(d.date);
              }
            }}
          >
            <title>
              {d.date} 消耗 {span(d.expenditure)}；已记摄入 {span(d.intake.kcal)}；
              {d.intake.complete ? '饮食已记齐' : '饮食尚未记齐'}
            </title>
          </rect>
        </g>
      ))}
      <text x={L} y={H - 5}>
        {days[0].date.slice(5)}
      </text>
      <text x={W - R} y={H - 5} textAnchor="end">
        {days.at(-1)?.date.slice(5)}
      </text>
    </svg>
  );
}

const stepRange = (range: { low: number; high: number } | undefined, n?: number) =>
  range
    ? `约 ${Math.round(range.low).toLocaleString('zh-CN')}–${Math.round(range.high).toLocaleString('zh-CN')}`
    : stepNumber(n);
const stepNumber = (n: number | undefined) => (n === undefined ? '—' : Math.round(n).toLocaleString('zh-CN'));
function StepFlow({
  day,
  onSource,
  onReference,
}: {
  day: DailyEnergyEstimate;
  onSource: (id: string) => void;
  onReference: () => void;
}) {
  const w = day.walking,
    ref = w?.reference,
    deductions = w?.deductions ?? [],
    deducted = deductions.reduce((n, r) => n + r.steps, 0),
    distanceOnly = !!w?.distanceKm && w.nonTrainingSteps === undefined,
    deductedRange = deductions.some((d) => d.range)
      ? {
          low: deductions.reduce((s, d) => s + (d.range?.low ?? d.steps), 0),
          high: deductions.reduce((s, d) => s + (d.range?.high ?? d.steps), 0),
        }
      : undefined;
  return (
    <section className="energy-step-flow" aria-label="步数与日常消耗">
      <div className="energy-step-main">
        <div className="energy-section-heading">
          <h2>步数怎样计入</h2>
          <span className="energy-source-tag">
            {w?.source ? '来自活动记录' : w ? '手动补充' : '等待步数'}
          </span>
        </div>
        <div className="energy-step-equation" aria-label="非训练步数拆分">
          {distanceOnly ? (
            <div className="energy-step-result">
              <span>已报告的非训练步行距离</span>
              <strong>
                {w!.distanceKm!.low.toFixed(2)}
                <small> km</small>
              </strong>
            </div>
          ) : (
            <>
              <div>
                <span>
                  {w?.scope === 'nonTraining'
                    ? '已排除训练的步数'
                    : w?.coverage === 'partial'
                      ? '截至记录时步数'
                      : '全天步数'}
                </span>
                <strong>
                  {stepNumber(w?.steps)}
                  <small> 步</small>
                </strong>
              </div>
              {w?.scope !== 'nonTraining' && (
                <>
                  <span className="energy-equation-sign" aria-hidden="true">
                    −
                  </span>
                  <div>
                    <span>有氧步数</span>
                    <strong>
                      {w?.pending === 'overlap'
                        ? '待补充'
                        : stepRange(
                            w?.coverage === 'full' ? deductedRange : undefined,
                            w?.coverage === 'full' ? deducted : undefined,
                          )}
                      <small>{w?.pending === 'overlap' ? '' : ' 步'}</small>
                    </strong>
                  </div>
                </>
              )}
              <span className="energy-equation-sign" aria-hidden="true">
                ＝
              </span>
              <div className="energy-step-result">
                <span>用于日常步行的步数</span>
                <strong>
                  {stepRange(w?.nonTrainingStepRange, w?.nonTrainingSteps)}
                  <small> 步</small>
                </strong>
              </div>
            </>
          )}
        </div>
        {deductions.length > 0 && (
          <ul className="energy-step-deductions">
            {deductions.map((r, i) => (
              <li key={r.recordId}>
                <button className="text-button" onClick={() => onSource(r.recordId)}>
                  有氧{deductions.length > 1 ? ` ${i + 1}` : ''} <ArrowUpRight size={12} />
                </button>
                <span>
                  {r.method === 'distance'
                    ? `${r.distanceKm} km ÷ 估算步长 ≈ ${stepRange(r.range)} 步`
                    : r.method === 'cadence'
                      ? `${r.cadence} 步/分钟 × ${Number(r.minutes!.toFixed(2))} 分钟 ≈ ${stepNumber(r.steps)} 步`
                      : `记录报告 ${stepNumber(r.steps)} 步`}
                </span>
                <small>
                  {r.method === 'distance'
                    ? '距离与步长估算'
                    : r.method === 'cadence'
                      ? '步频推算'
                      : 'App / 手动记录'}
                </small>
              </li>
            ))}
          </ul>
        )}
        {w?.coverage === 'partial' ? (
          <p className="small muted">{w.basis}。全天消耗暂沿用活动档位，不把半天数据当作全天。</p>
        ) : w?.pending === 'overlap' ? (
          <p className="small muted">{w.basis}</p>
        ) : w?.pending === 'data' ? (
          <p className="small muted">{w.basis}，请在当天补充中更正。</p>
        ) : w?.distanceKm && w.nonTrainingSteps === undefined ? (
          <p className="small muted">
            使用已报告的非训练步行距离 {w.distanceKm.low.toFixed(2)} km，无需再拆分步数。
          </p>
        ) : (
          <p className="small muted">
            {w
              ? '有氧消耗单独计算；这里只用非训练步数调整日常消耗。'
              : '填写全天步数或补充活动截图，保存后自动调整当天日常消耗。'}
          </p>
        )}
        {ref && (
          <div className="energy-reference">
            <span>
              {ref.method === 'manual'
                ? '固定参考'
                : ref.method === 'history'
                  ? `历史参考 · ${ref.dates.length} 天`
                  : '暂定参考 · 估算假设'}
            </span>
            <strong>
              {ref.steps.low === ref.steps.high
                ? stepNumber(ref.steps.low)
                : `${stepNumber(ref.steps.low)}–${stepNumber(ref.steps.high)}`}{' '}
              步
            </strong>
            <button className="text-button" onClick={onReference}>
              调整参考
            </button>
            <p>
              {ref.method === 'assumed'
                ? '完整历史不足7天，暂用活动档位对应范围；不代表你的实际平常步数。'
                : ref.method === 'history'
                  ? `取此前28天的完整非训练步数中位数（${ref.dates[0]} 至 ${ref.dates.at(-1)}）。`
                  : '使用计算资料里已填写的平常非训练步数。'}
            </p>
          </div>
        )}
        {w?.source && (
          <button className="text-button" onClick={() => onSource(w.source!.id)}>
            查看步数原记录 <ArrowUpRight size={12} />
          </button>
        )}
      </div>
      <div className="energy-daily-result">
        <span>随步数调整后的日常消耗</span>
        <strong>
          {approx(day.dailyBaseline)}
          <small> kcal</small>
        </strong>
        <p>{span(day.dailyBaseline)}</p>
        <div>
          <span>步数带来的变化</span>
          <b>
            {w?.correction
              ? `${mid(w.correction) >= 0 ? '+' : ''}${Math.round(mid(w.correction))} kcal`
              : '暂未调整'}
          </b>
        </div>
        <small>
          {w?.correction
            ? `变化范围 ${Math.round(w.correction.low)} 至 ${Math.round(w.correction.high)} kcal`
            : '缺少可用的全天非训练步数时，保留日常活动档位。'}
        </small>
      </div>
    </section>
  );
}

export type EnergySection = 'check' | 'trend' | 'targets';
export function Energy({
  snapshot,
  run,
  onAsk,
  onSource,
  busy,
  section,
  date,
  setDate,
  onOpenDay,
  editTarget,
  onTargetHandled,
}: {
  date: string;
  setDate: (date: string) => void;
  onOpenDay: () => void;
  section: EnergySection;
  editTarget: boolean;
  onTargetHandled: () => void;
  snapshot: Snapshot;
  run: Run;
  onAsk: (question: string) => void;
  onSource: (id: string) => void;
  busy: boolean;
}) {
  const [period, setPeriod] = useState<7 | 30>(7),
    [view, setView] = useState<EnergyView | null>(null),
    [error, setError] = useState(''),
    [profileOpen, setProfileOpen] = useState(false),
    [profileForDate, setProfileForDate] = useState<string | undefined>(),
    [targetOpen, setTargetOpen] = useState(false),
    [activityOpen, setActivityOpen] = useState(false),
    [saving, setSaving] = useState(false),
    [notice, setNotice] = useState('');
  const [coverage, setCoverage] = useState<ReturnType<typeof coverageOf>>('auto');
  const [activity, setActivity] = useState(''),
    [steps, setSteps] = useState(''),
    [stepsScope, setStepsScope] = useState<'all' | 'nonTraining'>('all'),
    [stepCoverage, setStepCoverage] = useState<'full' | 'partial'>('full'),
    [walkingKm, setWalkingKm] = useState(''),
    [stepSourceId, setStepSourceId] = useState(''),
    [excludedWorkoutIds, setExcludedWorkoutIds] = useState<string[]>([]),
    [distinctWorkoutPairs, setDistinctWorkoutPairs] = useState<[string, string][]>([]);
  const sequence = useRef(0);
  useEffect(() => {
    if (editTarget) {
      setTargetOpen(true);
      onTargetHandled();
    }
  }, [editTarget]);
  const refresh = async () => {
    const seq = ++sequence.current;
    try {
      const result = await run<EnergyView>('energy:get', { ...(date ? { date } : {}), days: period });
      if (seq !== sequence.current) return;
      setView(result);
      setError('');
    } catch (e) {
      if (seq === sequence.current) setError(e instanceof Error ? e.message : '无法读取能量资料');
    }
  };
  useEffect(() => {
    refresh();
    const unsubscribe = window.health.onEvent((e) => {
      if (e.type === 'changed' && (!e.scopes || (e.scopes as string[]).includes('energy'))) refresh();
    });
    return () => {
      sequence.current++;
      unsubscribe();
    };
  }, [date, period, snapshot.settings.timezone]);
  useEffect(() => {
    if (!view) return;
    setCoverage(coverageOf(view.dayInput));
    setActivity(view.dayInput?.activity ?? '');
    setSteps(view.dayInput?.steps === undefined ? '' : String(view.dayInput.steps));
    setStepsScope(view.dayInput?.stepsScope ?? 'all');
    setStepCoverage(view.dayInput?.stepCoverage ?? 'full');
    setWalkingKm(view.dayInput?.walkingKm === undefined ? '' : String(view.dayInput.walkingKm));
    setStepSourceId(view.dayInput?.stepSourceId ?? '');
    setExcludedWorkoutIds(view.dayInput?.excludedWorkoutIds ?? []);
    setDistinctWorkoutPairs(view.dayInput?.distinctWorkoutPairs ?? []);
  }, [view?.selected.date, view?.dayInput?.updatedAt]);

  const mutate = async (action: string, payload: unknown, message: string) => {
    setSaving(true);
    setNotice('');
    try {
      await run(action, payload);
      setNotice(message);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '没有保存，请重试');
    } finally {
      setSaving(false);
    }
  };
  if (!view)
    return (
      <div className="energy-detail-loading" aria-busy={!error}>
        <p role={error ? 'alert' : undefined}>{error || '正在整理本地记录…'}</p>
        {error && (
          <button className="button secondary" onClick={refresh}>
            重新读取
          </button>
        )}
      </div>
    );
  const d = view.selected,
    profile = view.profiles
      .filter((p) => p.effectiveDate <= view.today)
      .sort(
        (a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.createdAt.localeCompare(b.createdAt),
      )
      .at(-1),
    selectedProfile = view.profiles.find((p) => p.id === d.profileId);
  const activityReports = view.stepReports ?? [];
  const recordLabel = (id: string) => view.sourceLabels?.[id] ?? '原始记录';
  const signedSpan = (r: Range) =>
    `${r.low >= 0 ? '+' : ''}${Math.round(r.low)} 至 ${r.high >= 0 ? '+' : ''}${Math.round(r.high)} kcal`;
  const latestTarget = view.targets.filter((t) => !t.undoneAt).at(-1),
    hasPendingTarget = latestTarget && latestTarget.effectiveDate > view.today;
  const inputChanged =
    coverage !== coverageOf(view.dayInput) ||
    steps !== (view.dayInput?.steps === undefined ? '' : String(view.dayInput.steps)) ||
    walkingKm !== (view.dayInput?.walkingKm === undefined ? '' : String(view.dayInput.walkingKm)) ||
    activity !== (view.dayInput?.activity ?? '') ||
    stepSourceId !== (view.dayInput?.stepSourceId ?? '') ||
    stepsScope !== (view.dayInput?.stepsScope ?? 'all') ||
    stepCoverage !== (view.dayInput?.stepCoverage ?? 'full');
  const activityIssues = [...(view.dayInput?.reviewReasons ?? []), ...d.missing].filter(
    (m) => !m.startsWith('餐食') && !m.startsWith('当天还没有餐食') && !m.startsWith('活动记录存在'),
  );
  const openStepReference = () => {
    setProfileForDate(d.date);
    setProfileOpen(true);
  };
  const openDay = (value: string) => {
    setDate(value);
    onOpenDay();
  };
  const ask = (question: string) =>
    onAsk(`请结合能量页 ${d.date} 的本地计算、相关记录和我的条件，${question}`);
  return (
    <div className="energy-detail">
      <div className="page-heading">
        <div />
        <button
          className="button secondary"
          onClick={() => {
            setProfileForDate(undefined);
            setProfileOpen(true);
          }}
        >
          <Pencil size={15} />
          {profile ? '计算资料' : '补充计算资料'}
        </button>
      </div>
      <div className="energy-datebar">
        <div>
          <button
            className="icon-button"
            aria-label="能量上一天"
            onClick={() => setDate(addDays(d.date, -1))}
          >
            <ArrowLeft size={17} />
          </button>
          <input
            type="date"
            aria-label="能量日期"
            value={d.date}
            max={view.stepToday ?? view.today}
            onChange={(e) => {
              if (e.target.value) setDate(e.target.value);
            }}
          />
          <button
            className="icon-button"
            aria-label="能量下一天"
            disabled={d.date >= (view.stepToday ?? view.today)}
            onClick={() => setDate(addDays(d.date, 1))}
          >
            <ArrowRight size={17} />
          </button>
          {d.date !== view.today && (
            <button className="text-button" onClick={() => setDate('')}>
              回到今天
            </button>
          )}
        </div>
        <span>手记 04:00 换日 · 步数 00:00 换日 · {snapshot.settings.timezone}</span>
      </div>
      {error && (
        <div className="energy-note classification-error" role="alert">
          {error}
          <button className="text-button" onClick={() => setError('')}>
            收起
          </button>
        </div>
      )}
      {notice && (
        <p className="energy-note" role="status">
          {notice}
        </p>
      )}
      {section === 'check' && (
        <>
          {!d.expenditure && (
            <div className="energy-setup">
              <Flame size={25} />
              <div>
                <strong>再补一点资料，就能估算每天的消耗。</strong>
                <p>{d.missing.filter((m) => /资料|体重/.test(m)).join('；')}。原有记录可以照常保存。</p>
                <button
                  className="text-button"
                  onClick={() => {
                    setProfileForDate(undefined);
                    setProfileOpen(true);
                  }}
                >
                  填写或核对计算资料
                </button>
                {!d.weight && <span className="small muted"> · 体重请通过“记身体”补充</span>}
              </div>
            </div>
          )}
          {d.date > view.today && (
            <p className="energy-note">这个手记日将于凌晨四点开始，可以先填写本自然日的步数。</p>
          )}
          <section className="energy-ledger" aria-label="当日能量概览">
            <div className="energy-burn">
              <span>{d.date === view.today ? '全天预计消耗' : '全天消耗估算'}</span>
              <strong>
                {d.expenditure ? '约 ' : ''}
                {approx(d.expenditure)}
                <small> kcal</small>
              </strong>
              <p>{span(d.expenditure)}</p>
              <span className="energy-subtle">
                {d.walking?.correction
                  ? '日常消耗已随步数调整，再计入完成训练'
                  : '日常活动参考，加上完成训练'}
              </span>
            </div>
            <div className="energy-eating">
              <div>
                <span>已记录摄入</span>
                <strong>
                  {d.intake.kcal ? '约 ' : ''}
                  {approx(d.intake.kcal)}
                  <small> kcal</small>
                </strong>
                <p>
                  {d.intake.kcal ? span(d.intake.kcal) : '没有可计算的饮食记录'} ·{' '}
                  {d.intake.complete ? '已分析' : '待记录或待分析'}
                </p>
              </div>
              <div className="energy-fixed">
                <span>固定饮食目标 {d.target ? `· ${ENERGY_GOALS[d.target.mode]}` : ''}</span>
                <strong>{d.target ? `${d.target.kcal.toLocaleString()} kcal` : '尚未设置'}</strong>
                <button className="text-button" onClick={() => setTargetOpen(true)}>
                  {d.target ? '调整目标' : '设置目标'}
                </button>
                {d.target?.protein && (
                  <p>
                    蛋白质目标 {d.target.protein} g／天
                    {d.intake.protein ? ` · 已记 ${span(d.intake.protein, 'g')}` : ''}
                  </p>
                )}
              </div>
            </div>
          </section>
          <div className={`energy-verdict ${d.balanceState === 'incomplete' ? 'partial' : ''}`}>
            <Info size={17} />
            <div>
              <strong>
                {d.balanceState === 'deficit'
                  ? '参考范围显示能量缺口'
                  : d.balanceState === 'surplus'
                    ? '参考范围显示能量盈余'
                    : d.balanceState === 'uncertain'
                      ? '暂不能确定缺口或盈余'
                      : '记录待补充，暂不计算能量差额'}
              </strong>
              <p>
                {d.balance
                  ? `摄入减消耗：${span(d.balance)}。${d.balanceState === 'uncertain' ? '区间跨过零，现有估算不足以确定方向。' : '这是估算结果，结合连续几周的趋势理解。'}`
                  : '补充或分析记录后自动更新。'}
              </p>
              {d.targetDifference && (
                <p>
                  固定目标减已记摄入：{span(d.targetDifference)}。
                  {!d.intake.complete
                    ? '尚未扣除漏记部分，不能直接视为还能吃多少。'
                    : '仅供当天饮食安排参考。'}
                </p>
              )}
            </div>
          </div>
          <StepFlow day={d} onSource={onSource} onReference={openStepReference} />
          <div className="energy-two-columns">
            <section className="energy-section">
              <h2>当天消耗如何组成</h2>
              <dl className="energy-breakdown">
                <div>
                  <dt>静息消耗参考</dt>
                  <dd>{d.resting === null ? '待补资料' : `${Math.round(d.resting)} kcal`}</dd>
                </div>
                <div>
                  <dt>
                    原日常参考{' '}
                    <small>
                      {
                        ACTIVITY_LEVELS[
                          (view.dayInput?.activity || selectedProfile?.activity || 'seated') as ActivityLevel
                        ].label
                      }
                    </small>
                  </dt>
                  <dd>{span(d.baseline)}</dd>
                </div>
                {d.walking && (
                  <div>
                    <dt>
                      步数增减{' '}
                      <small>
                        {d.walking.nonTrainingSteps === undefined
                          ? '非训练步数暂不能拆分'
                          : `非训练 ${stepRange(d.walking.nonTrainingStepRange, d.walking.nonTrainingSteps)} 步`}
                        {d.walking.referenceSteps !== undefined
                          ? ` · ${d.walking.reference?.method === 'assumed' ? '暂定中心' : '参考'} ${d.walking.referenceSteps.toLocaleString()} 步`
                          : ''}
                        {d.walking.coverage === 'partial' ? ' · 截至记录时' : ''}
                      </small>
                      {d.walking.source && (
                        <button className="text-button" onClick={() => onSource(d.walking!.source!.id)}>
                          查看步数来源 <ArrowUpRight size={12} />
                        </button>
                      )}
                    </dt>
                    <dd>
                      {d.walking.correction
                        ? signedSpan(d.walking.correction)
                        : d.walking.pending === 'partial'
                          ? '仅部分数据'
                          : d.walking.pending === 'data'
                            ? '数据需核对'
                            : '沿用日常基线'}
                    </dd>
                  </div>
                )}
                {!!d.calibrationOffset && (
                  <div>
                    <dt>
                      个人真实消耗校准 <small>{selectedProfile?.effectiveDate} 起生效</small>
                    </dt>
                    <dd>
                      {d.calibrationOffset > 0 ? '+' : ''}
                      {d.calibrationOffset} kcal
                    </dd>
                  </div>
                )}
                {(d.walking?.correction || !!d.calibrationOffset) && (
                  <div className="energy-breakdown-subtotal">
                    <dt>调整后日常消耗</dt>
                    <dd>{span(d.dailyBaseline)}</dd>
                  </div>
                )}
                {d.workouts.map((w, i) => (
                  <div key={`${w.recordId}-${i}`}>
                    <dt>
                      <button className="text-button" onClick={() => onSource(w.recordId)}>
                        {w.kind === 'strength' ? '力量训练' : w.activity === 'swimming' ? '游泳' : '有氧'}{' '}
                        <ArrowUpRight size={13} />
                      </button>
                      <small>
                        {w.activity === 'swimming' && w.method === 'met' ? (
                          w.basis
                        ) : (
                          <>
                            {w.minutes.low === w.minutes.high
                              ? w.minutes.low
                              : `${w.minutes.low}–${w.minutes.high}`}{' '}
                            分钟 · {w.assumed ? '常规时长估算' : '记录时长'}
                          </>
                        )}
                      </small>
                      <small className="energy-method-tag">
                        {w.assumed
                          ? w.activity === 'swimming'
                            ? '游动时长暂估'
                            : '常规假设'
                          : w.method === 'app-active' || w.method === 'app-total'
                            ? 'App 报告'
                            : '公式估算'}
                      </small>
                    </dt>
                    <dd>额外 {span(w.extra)}</dd>
                  </div>
                ))}
              </dl>
              {d.workouts.some((w) => w.activity === 'swimming' && w.assumed) && (
                <p className="small muted">
                  游动占比是估算假设。点「游泳」→「核对 / 更正活动数据」填写实际游动时长，可排除休息时间。
                </p>
              )}
              {!d.workouts.length && (
                <p className="small muted">没有可计入的完成训练；这不表示当天一定没有运动。</p>
              )}
              {d.workouts.some((w) => w.comparison) && (
                <details className="energy-source-comparison">
                  <summary>运动来源对照</summary>
                  <p className="small muted">
                    下方比较的是扣除基线重叠后的额外消耗。实际采用项在每次训练中标明；两项不相加，也不能单凭差值判断哪项更准确。区间只覆盖输入假设，未包含全部个人和设备误差。
                  </p>
                  {d.workouts
                    .filter((w) => w.comparison)
                    .map((w) => (
                      <div className="energy-comparison-card" key={w.recordId}>
                        <button className="text-button" onClick={() => onSource(w.recordId)}>
                          有氧来源 <ArrowUpRight size={12} />
                        </button>
                        <div>
                          <span>
                            App{' '}
                            {w.comparison!.app.method === 'app-active'
                              ? '活动'
                              : w.comparison!.app.method === 'app-total'
                                ? '总'
                                : '口径未知的'}
                            热量原值
                          </span>
                          <strong>{Math.round(w.comparison!.app.reportedKcal)} kcal</strong>
                        </div>
                        <div>
                          <span>{w.comparison!.selected === 'app' ? '采用：App 扣重后' : 'App 扣重后'}</span>
                          <strong>
                            {w.comparison!.app.extra ? span(w.comparison!.app.extra) : '口径未知，不能计算'}
                          </strong>
                        </div>
                        <div>
                          <span>
                            {w.comparison!.selected === 'formula' ? '采用：有氧公式' : '对照：有氧公式'}
                          </span>
                          <strong>
                            {w.comparison!.formula
                              ? span(w.comparison!.formula)
                              : w.activity === 'swimming'
                                ? '缺少实际游动时长'
                                : '数据不足或地形不适用'}
                          </strong>
                        </div>
                      </div>
                    ))}
                </details>
              )}
              {d.weight && (
                <p className="small muted">
                  体重依据：
                  <button className="text-button" onClick={() => onSource(d.weight!.id)}>
                    {d.weight.kg} kg · {d.weight.date}
                  </button>
                </p>
              )}
              <details className="energy-method">
                <summary>查看计算方法、假设与缺失项</summary>
                <p>
                  静息参考：Mifflin–St
                  Jeor。原日常参考＝静息参考×活动系数；活动系数已含日常走动和进食相关消耗。当天非训练步数相对参考增减后，形成调整后的日常消耗。
                </p>
                <p>
                  新版资料在保存时，按手动填写、此前28天至少7个完整记录日中位数、活动档位暂定范围的顺序固定参考；之后历史变化只生成建议。旧日期保留当时的计算方式。暂定范围为产品假设：久坐2000–4000步、走动较多5000–8000步、体力活动较多8000–12000步，不是活动系数的标准换算。步数修正为平地近似，不能单凭步数反映负重、爬坡或体力劳动。当前采用明确口径的
                  App 热量时会保留公式对照，这一选择不代表 App
                  更准确，两项不会相加。公式运动总消耗＝MET×3.5×体重÷200×分钟，跑步在2024平地跑步表相邻速度档间插值。爬坡与步行在速度适用范围内使用ACSM速度与坡度公式。各项按口径扣除已计入基线的部分。
                </p>
                {d.walking && <p>步数：{d.walking.basis}</p>}
                {d.workouts.map((w, i) => (
                  <p key={i}>
                    {w.kind === 'strength' ? '力量' : w.activity === 'swimming' ? '游泳' : '有氧'}：{w.basis}
                    {w.gross
                      ? `；运动总消耗约${w.gross.low === w.gross.high ? Math.round(w.gross.low) + ' kcal' : span(w.gross)}`
                      : ''}
                  </p>
                ))}
                <ul>
                  {[...d.assumptions, ...d.missing].map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
                <p className="small muted">
                  方法版本 {d.modelVersion}；资料版本 {d.profileId?.slice(0, 8) ?? '未配置'}；
                  {d.sources.length} 条来源记录。
                </p>
                <div className="button-row energy-source-list">
                  {d.sources.map((s) => (
                    <button className="text-button" key={s.id} onClick={() => onSource(s.id)}>
                      来源 {d.sources.indexOf(s) + 1} · 修订 {s.revision}
                    </button>
                  ))}
                </div>
                <p>
                  <a
                    href="https://pubmed.ncbi.nlm.nih.gov/2305711/"
                    onClick={(e) => {
                      e.preventDefault();
                      run('energy:sourceOpen', { source: 'resting' }).catch(() => {});
                    }}
                  >
                    静息公式研究
                  </a>{' '}
                  ·{' '}
                  <a
                    href="https://pacompendium.com/adult-compendium/"
                    onClick={(e) => {
                      e.preventDefault();
                      run('energy:sourceOpen', { source: 'met' }).catch(() => {});
                    }}
                  >
                    2024活动能耗汇编
                  </a>{' '}
                  ·{' '}
                  <a
                    href="https://pmc.ncbi.nlm.nih.gov/articles/PMC5477153/"
                    onClick={(e) => {
                      e.preventDefault();
                      run('energy:sourceOpen', { source: 'protein' }).catch(() => {});
                    }}
                  >
                    蛋白质参考
                  </a>
                </p>
              </details>
            </section>
            <section className="energy-section">
              <div className="energy-section-heading">
                <h2>{d.date} 的步数与核对</h2>
                <button className="button secondary" disabled={saving} onClick={() => setActivityOpen(true)}>
                  <Plus size={15} />
                  补充活动截图
                </button>
              </div>
              <fieldset className="activity-entry-fields" disabled={saving}>
                {' '}
                <p className="small muted">
                  步数覆盖 {d.date} 00:00 至次日 00:00。饮食和训练覆盖 {d.date} 04:00 至次日 04:00。
                </p>
                <label className="field">
                  手动补充步数（选填，优先于截图）
                  <input
                    aria-label="手动补充步数"
                    type="number"
                    min="0"
                    max="100000"
                    step="1"
                    value={steps}
                    onChange={(e) => setSteps(e.target.value)}
                    placeholder="留空使用截图；无截图时沿用活动档位"
                  />
                </label>
                <div className="field-grid">
                  <label className="field">
                    步数范围
                    <select
                      aria-label="步数范围"
                      value={stepsScope}
                      onChange={(e) => setStepsScope(e.target.value as typeof stepsScope)}
                    >
                      <option value="all">全部步数，含训练</option>
                      <option value="nonTraining">非训练步数</option>
                    </select>
                  </label>
                  <label className="field">
                    覆盖时间
                    <select
                      aria-label="步数覆盖时间"
                      value={stepCoverage}
                      onChange={(e) => setStepCoverage(e.target.value as typeof stepCoverage)}
                    >
                      <option value="full">完整一天</option>
                      <option value="partial">截至记录时</option>
                    </select>
                  </label>
                </div>
                {d.date <= view.today && (
                  <label className="field">
                    当天记录核对
                    <select value={coverage} onChange={(e) => setCoverage(e.target.value as typeof coverage)}>
                      <option value="auto">自动判断（按现有记录）</option>
                      <option value="meals">餐食有漏记</option>
                      <option value="activity">活动有漏记</option>
                      <option value="both">餐食和活动都有漏记</option>
                      <option value="full">已核对，全天记齐</option>
                    </select>
                    <small>漏记日保留已记数据，暂不参与消耗校准。补齐后可改回自动判断。</small>
                  </label>
                )}
                <details className="energy-more-fields">
                  <summary>更多活动选项</summary>
                  <label className="field">
                    今天的日常活动
                    <select
                      aria-label="今天的日常活动"
                      value={activity}
                      onChange={(e) => setActivity(e.target.value)}
                    >
                      <option value="">沿用计算资料中的活动档位</option>
                      {Object.entries(ACTIVITY_LEVELS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {activityReports.length > 0 && (
                    <label className="field">
                      步数截图来源
                      <select
                        aria-label="步数截图来源"
                        value={stepSourceId}
                        onChange={(e) => setStepSourceId(e.target.value)}
                      >
                        <option value="">自动选择最新的完整记录</option>
                        {activityReports.map((r) => (
                          <option value={r.id} key={r.id}>
                            {r.analysis!.dailyActivity!.sourceApp || '活动记录'} ·{' '}
                            {r.analysis!.dailyActivity!.steps ?? '未报告'} 步 ·{' '}
                            {r.analysis!.dailyActivity!.coverage === 'partial' ? '截至记录时' : '完整一天'}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="field">
                    非训练步行距离 km（选填）
                    <input
                      aria-label="非训练步行距离 km"
                      type="number"
                      min="0"
                      max="100"
                      step=".01"
                      value={walkingKm}
                      onChange={(e) => setWalkingKm(e.target.value)}
                      placeholder="已知非训练实际距离时优先使用"
                    />
                  </label>
                  <p className="small muted">
                    全部步数会先扣除可确认的有氧步数；重叠不明或仅记录半天时，不按全天修正。可直接补充非训练步数。
                  </p>
                </details>
                {d.walking && (
                  <div className="energy-step-status" role="status">
                    <strong>
                      {d.walking.correction
                        ? '步数已保存并计入估算'
                        : d.walking.pending === 'partial'
                          ? '部分步数已保存，尚未覆盖全天'
                          : d.walking.pending === 'data'
                            ? '步数已保存，有数据需要核对'
                            : '步数已保存，暂沿用日常基线'}
                    </strong>
                    <p>
                      {d.walking.correction
                        ? `日常消耗已按非训练步数调整；${d.walking.reference?.method === 'assumed' ? '当前使用暂定参考范围，可随时更正。' : '参考与扣除过程见上方。'}`
                        : d.walking.basis}
                    </p>
                    <div className="button-row">
                      {selectedProfile?.usualSteps === undefined && !d.walking.reference && (
                        <button className="text-button" onClick={openStepReference}>
                          补充平常步数
                        </button>
                      )}
                      {d.walking.pending === 'overlap' &&
                        d.workouts
                          .filter((w) => w.kind === 'run' && w.activity !== 'swimming')
                          .map((w, i) => (
                            <button
                              key={w.recordId}
                              className="text-button"
                              aria-label={`补充有氧步数 ${i + 1}`}
                              onClick={() => onSource(w.recordId)}
                            >
                              补充有氧步数
                              {d.workouts.filter((v) => v.kind === 'run' && v.activity !== 'swimming')
                                .length > 1
                                ? ` ${i + 1}`
                                : ''}{' '}
                              <ArrowUpRight size={12} />
                            </button>
                          ))}
                    </div>
                  </div>
                )}
                {!!d.duplicates?.length && (
                  <div className="energy-duplicates">
                    <strong>核对重复训练</strong>
                    {d.duplicates.map((v, i) => (
                      <div key={`${v.recordId}-${i}`}>
                        <p>
                          {v.exact
                            ? '已识别相同来源，只计一次。'
                            : '这两条可能是同一次训练，请核对并选择不计入的一条。'}
                        </p>
                        <div className="button-row">
                          <button className="text-button" onClick={() => onSource(v.duplicateOf)}>
                            {recordLabel(v.duplicateOf).slice(0, 28)} <ArrowUpRight size={12} />
                          </button>
                          <button className="text-button" onClick={() => onSource(v.recordId)}>
                            {recordLabel(v.recordId).slice(0, 28)} <ArrowUpRight size={12} />
                          </button>
                        </div>
                        {!v.exact &&
                          [v.duplicateOf, v.recordId].map((id) => (
                            <label className="check" key={id}>
                              <input
                                type="checkbox"
                                checked={excludedWorkoutIds.includes(id)}
                                onChange={(e) => {
                                  setExcludedWorkoutIds((ids) =>
                                    e.target.checked
                                      ? [...new Set([...ids, id])]
                                      : ids.filter((x) => x !== id),
                                  );
                                  if (e.target.checked)
                                    setDistinctWorkoutPairs((pairs) =>
                                      pairs.filter((pair) => !pair.includes(id)),
                                    );
                                }}
                              />
                              不计入：{recordLabel(id).slice(0, 35)}
                            </label>
                          ))}
                        {!v.exact && (
                          <label className="check">
                            <input
                              type="checkbox"
                              checked={distinctWorkoutPairs.some(
                                (pair) => pair.includes(v.recordId) && pair.includes(v.duplicateOf),
                              )}
                              onChange={(e) => {
                                setDistinctWorkoutPairs((pairs) =>
                                  e.target.checked
                                    ? [...pairs, [v.recordId, v.duplicateOf]]
                                    : pairs.filter(
                                        (pair) =>
                                          !(pair.includes(v.recordId) && pair.includes(v.duplicateOf)),
                                      ),
                                );
                                if (e.target.checked)
                                  setExcludedWorkoutIds((ids) =>
                                    ids.filter((id) => id !== v.recordId && id !== v.duplicateOf),
                                  );
                              }}
                            />
                            这是两次不同训练，均计入
                          </label>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {excludedWorkoutIds.length > 0 && (
                  <p className="small muted">
                    已手动排除 {excludedWorkoutIds.length} 条训练。
                    <button className="text-button" onClick={() => setExcludedWorkoutIds([])}>
                      清除排除选择
                    </button>
                  </p>
                )}
                {distinctWorkoutPairs.length > 0 && (
                  <p className="small muted">
                    已确认 {distinctWorkoutPairs.length} 组为不同训练。
                    <button className="text-button" onClick={() => setDistinctWorkoutPairs([])}>
                      清除不同训练确认
                    </button>
                  </p>
                )}
                <p className="small muted">
                  {d.intake.meals} 条餐食记录，{d.intake.estimated}{' '}
                  条已估算。已分析的餐食和训练自动参与计算，补充或更正后随记录更新。
                </p>
                {d.activityConfirmed ? (
                  <p className="energy-confirmation-status" role="status">
                    {d.workouts.some((w) => w.activity === 'swimming' && w.assumed)
                      ? '活动已计入，游动时长为暂估值'
                      : '活动记录已自动核对'}
                  </p>
                ) : (
                  !!activityIssues.length && (
                    <div className="energy-confirmation-status" role="status">
                      <strong>活动记录待补充</strong>
                      <ul>
                        {activityIssues.map((m, i) => (
                          <li key={i}>{m}</li>
                        ))}
                      </ul>
                    </div>
                  )
                )}
                <p className="small energy-save-hint" role="status">
                  {inputChanged
                    ? '补充内容尚未保存，上方显示的是已保存记录的计算结果。'
                    : '保存后会更新当天消耗，饮食目标保持不变。'}
                </p>
                <button
                  className="button primary energy-save-day"
                  disabled={saving}
                  onClick={() =>
                    mutate(
                      'energy:daySave',
                      {
                        date: d.date,
                        ...(activity ? { activity } : {}),
                        ...(steps !== '' ? { steps: Number(steps), stepsScope, stepCoverage } : {}),
                        ...(walkingKm !== ''
                          ? {
                              walkingKm: Number(walkingKm),
                              ...(steps === '' ? { stepsScope: 'nonTraining' } : {}),
                              stepCoverage,
                            }
                          : {}),
                        ...(stepSourceId ? { stepSourceId } : {}),
                        excludedWorkoutIds,
                        distinctWorkoutPairs,
                        autoCoverage: coverage === 'auto',
                        mealComplete:
                          d.date <= view.today &&
                          (coverage === 'auto'
                            ? d.mealConfirmed
                            : coverage === 'full' || coverage === 'activity'),
                        activityComplete:
                          d.date <= view.today &&
                          (coverage === 'auto'
                            ? d.activityConfirmed
                            : coverage === 'full' || coverage === 'meals'),
                      },
                      '当天补充已保存。',
                    )
                  }
                >
                  <Check size={15} />
                  {saving ? '保存中' : '保存当天补充'}
                </button>
              </fieldset>
            </section>
          </div>
        </>
      )}
      {section === 'trend' && (
        <>
          <section className="energy-section energy-history">
            <div className="energy-section-heading">
              <div>
                <h2>近期趋势</h2>
                <p className="small muted">实心圆表示餐食均已分析，空心圆表示还有待补充的记录。</p>
              </div>
              <select
                aria-label="能量趋势范围"
                value={period}
                onChange={(e) => setPeriod(Number(e.target.value) as 7 | 30)}
              >
                <option value={7}>最近7天</option>
                <option value={30}>最近30天</option>
              </select>
            </div>
            <div className="energy-legend">
              <span>
                <i className="burn-band" />
                消耗参考区间
              </span>
              <span>
                <i className="intake-dot" />
                已记摄入
              </span>
              <span>
                <i className="target-line" />
                固定目标
              </span>
            </div>
            <EnergyTrend days={view.days} onSelect={openDay} />
            <details>
              <summary>查看每日明细</summary>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>消耗参考 kcal</th>
                      <th>已记摄入 kcal</th>
                      <th>饮食／活动</th>
                      <th>目标 kcal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...view.days].reverse().map((day) => (
                      <tr key={day.date}>
                        <td>
                          <button className="text-button" onClick={() => openDay(day.date)}>
                            {day.date}
                          </button>
                        </td>
                        <td>{span(day.expenditure, '')}</td>
                        <td>{day.intake.kcal ? span(day.intake.kcal, '') : '—'}</td>
                        <td>
                          {day.intake.complete ? '已分析' : '待补充'}／
                          {day.activityComplete ? '已分析' : '待补充'}
                        </td>
                        <td>{day.target?.kcal ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </section>
          <section className="energy-section energy-week-review">
            <h2>近四周核对</h2>
            <p className="small muted">
              按连续七天分组；摄入均值排除餐食漏记或尚未分析的日期，缺失日不按零计算。体重少于三个测量日的区间仅展示已知部分。短期水分和记录遗漏会影响比较，仅在完整记录达标后才生成下方的消耗校准参考。
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>体重中位数</th>
                    <th>饮食／活动已分析</th>
                    <th>日摄入均值</th>
                    <th>活动依据</th>
                  </tr>
                </thead>
                <tbody>
                  {view.trendWeeks?.map((w) => (
                    <tr key={w.from}>
                      <td>
                        {w.from} 至 {w.to}
                      </td>
                      <td>
                        {w.weightMedian === null ? '—' : `${w.weightMedian.toFixed(1)} kg`}
                        <small className="energy-week-note">
                          {w.weightDays} 个测量日{w.weightDays < 3 ? ' · 待补充' : ''}
                        </small>
                      </td>
                      <td>
                        {w.mealCompleteDays}／7 天<br />
                        {w.activityCompleteDays}／7 天
                      </td>
                      <td>
                        {w.intakeMean ? span(w.intakeMean) : '—'}
                        <small className="energy-week-note">基于 {w.intakeDays} 个已分析日</small>
                      </td>
                      <td>{w.activitySources.length ? w.activitySources.join('、') : '暂无可用活动依据'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="small muted">
              目标讨论仍要求同一目标执行21天、至少15天餐食已分析且每周至少三个体重记录日。
              {view.review.eligible
                ? '当前记录满足讨论门槛，目标建议仍需你主动提问和采纳。'
                : view.review.reasons.join('；')}
            </p>
          </section>
          {view.calibration && (
            <section className="energy-section" aria-label="校准计算依据">
              <h2>校准计算依据</h2>
              <p>
                {view.calibration.from} 至 {view.calibration.to} · 完整记录 {view.calibration.validDays}/
                {view.calibration.windowDays} 天
              </p>
              {view.calibration.eligible &&
              view.calibration.weightStartKg !== null &&
              view.calibration.weightEndKg !== null ? (
                <p className="small muted">
                  平滑体重趋势 {view.calibration.weightStartKg.toFixed(1)} →{' '}
                  {view.calibration.weightEndKg.toFixed(1)} kg，日均摄入约 {view.calibration.avgIntakeKcal}{' '}
                  kcal。
                </p>
              ) : (
                <ul className="small muted">
                  {view.calibration.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
      {section === 'targets' && (
        <>
          <section className="energy-section">
            <details
              open={view.proposals.some((p) => p.status === 'pending')}
              className="energy-secondary-details"
            >
              <summary>饮食与训练建议</summary>
              <h2 className="visually-hidden">从一个具体问题开始</h2>
              <div className="energy-questions">
                {[
                  [
                    d.date === view.today ? '今天怎么吃？' : '这天的饮食怎么看？',
                    d.date === view.today
                      ? '结合当前能量和蛋白质目标，给出下一餐的可选搭配，并说明缺少的记录会怎样影响判断。'
                      : '复盘所选日期的饮食与当时的目标，说明可调整的选择和记录缺失，不把历史摄入当作今天已吃。',
                  ],
                  ['下一次怎么练？', '给出下一次训练建议，结合既有训练轮转、可比记录、恢复状态和疼痛信息。'],
                  [
                    '目标需要调整吗？',
                    '检查饮食目标是否需要调整，说明三周体重趋势、记录覆盖、训练表现和不确定性；未满足条件时只解释，不生成数值调整。',
                  ],
                ].map(([label, q]) => (
                  <button key={label} disabled={busy} onClick={() => ask(q)}>
                    <span>{label}</span>
                    <ArrowUpRight size={17} />
                  </button>
                ))}
              </div>
              <p className="small muted">
                仅点击提问时调用已连接的模型。目标调整参考：近21天 {view.review.completeDays}{' '}
                天餐食已分析；三周有效体重记录分别为 {view.review.weeklyWeights.map((w) => w.days).join('／')}{' '}
                天。
              </p>
              {!view.review.eligible && (
                <details>
                  <summary>还需要哪些记录</summary>
                  <ul>
                    {view.review.reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </details>
              )}
              {view.proposals
                .slice()
                .reverse()
                .slice(0, 8)
                .map((p) => (
                  <div className="energy-proposal" key={p.id}>
                    <div>
                      <strong>每日目标建议：{p.kcal} kcal</strong>
                      <p>{p.reason}</p>
                      <small>
                        {p.status === 'undone'
                          ? '已撤销'
                          : p.status === 'applied'
                            ? '已采纳'
                            : p.stale
                              ? '依据已变化，请重新提问'
                              : '待你采纳；采纳后次日生效'}
                      </small>
                    </div>
                    {p.status === 'pending' && (
                      <button
                        className="button secondary"
                        disabled={saving || p.stale}
                        onClick={() =>
                          mutate('energy:goalApply', { id: p.id }, '已采纳建议，新的目标从明天生效。')
                        }
                      >
                        采纳建议
                      </button>
                    )}
                  </div>
                ))}
            </details>
          </section>
          <section className="energy-section">
            <details open className="energy-secondary-details">
              <summary>饮食目标的生效记录</summary>
              <div className="energy-section-heading">
                <h2>目标的生效记录</h2>
                <button className="text-button" onClick={() => setTargetOpen(true)}>
                  <Plus size={14} />
                  设置目标
                </button>
              </div>
              {hasPendingTarget && (
                <p className="energy-note">
                  已安排 {latestTarget.effectiveDate} 起使用 {latestTarget.kcal}{' '}
                  kcal／天；今天的目标保持不变。
                </p>
              )}
              {!view.targets.length ? (
                <p className="small muted">确认一个稳定的饮食目标后，这里会保留每次修改。</p>
              ) : (
                <div className="energy-target-history">
                  {view.targets
                    .slice()
                    .reverse()
                    .slice(0, 8)
                    .map((t) => (
                      <div key={t.id}>
                        <span>{t.effectiveDate} 起</span>
                        <strong>{t.cleared ? '清除目标' : `${t.kcal} kcal · ${ENERGY_GOALS[t.mode]}`}</strong>
                        <span>
                          {t.undoneAt
                            ? '已撤销'
                            : t.origin === 'adjustment'
                              ? '采纳调整建议'
                              : t.origin === 'initial'
                                ? '已确认起始参考'
                                : '手动设置'}
                        </span>
                        {t.id === latestTarget?.id && !t.undoneAt && (
                          <button
                            className="text-button"
                            disabled={saving}
                            onClick={() =>
                              mutate('energy:goalUndo', { id: t.id }, '已撤销最近一次目标修改。')
                            }
                          >
                            <Undo2 size={14} />
                            撤销
                          </button>
                        )}
                      </div>
                    ))}
                </div>
              )}
            </details>
          </section>
        </>
      )}
      <p className="energy-footer">估算帮助你理解记录。真正值得关注的是几周内的变化、训练表现和身体感受。</p>
      {activityOpen && (
        <AddRecord
          kind="note"
          activityDate={d.date}
          run={run}
          onClose={() => {
            setActivityOpen(false);
            refresh();
          }}
        />
      )}
      {profileOpen && (
        <EnergyProfileEditor
          suggestedUsualSteps={view.suggestedUsualSteps}
          profile={profileForDate ? selectedProfile : profile}
          initialEffectiveDate={profileForDate}
          snapshot={snapshot}
          today={view.today}
          run={run}
          onClose={() => {
            setProfileOpen(false);
            refresh();
          }}
        />
      )}
      {targetOpen && (
        <TargetEditor
          view={view}
          proteinDefault={snapshot.settings.goals.protein}
          run={run}
          onClose={() => {
            setTargetOpen(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}
