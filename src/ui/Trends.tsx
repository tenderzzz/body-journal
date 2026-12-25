import { ExerciseOrganizer } from './Training';
import { useEffect, useState } from 'react';
import { ArrowUpRight, Activity, Scale, Utensils, Trash2 } from 'lucide-react';
import type { ExerciseRules, HealthRecord, RecordPage } from '../shared/types';
import { computeStats } from '../shared/stats';
import { SWIM_STROKE_LABELS } from '../shared/cardio';
import { SparkChart, range } from './common';
import {
  EMPTY_RULES,
  EXERCISE_PART_NAMES,
  EXERCISE_PART_ORDER,
  exercisePart,
  type ExerciseAlias,
} from '../shared/exercises';
export function Trends({
  records,
  onSource,
  run,
  busy = false,
  rules = EMPTY_RULES,
  aliases = [],
  timezone = 'Asia/Shanghai',
}: {
  timezone?: string;
  records: HealthRecord[];
  onSource: (id: string) => void;
  run: <T = unknown>(action: string, payload?: unknown) => Promise<T>;
  busy?: boolean;
  rules?: ExerciseRules;
  aliases?: ExerciseAlias[];
}) {
  const [days, setDays] = useState(30),
    [tab, setTab] = useState('body'),
    [exercise, setExercise] = useState(''),
    [baseline, setBaseline] = useState(''),
    [organize, setOrganize] = useState(false);
  const [data, setData] = useState(() => computeStats([], timezone, { rules })),
    [error, setError] = useState(''),
    [examples, setExamples] = useState<Pick<HealthRecord, 'analysis'>[]>([]);
  useEffect(() => {
    let active = true;
    const load = () =>
      run<ReturnType<typeof computeStats>>('trends:get', { days })
        .then((value) => {
          if (active) {
            setData(value);
            setError('');
          }
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    void load();
    const unsubscribe = window.health.onEvent((e) => {
      if (e.type === 'changed' && (!e.scopes || (e.scopes as string[]).includes('trends'))) void load();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [days, timezone, rules]);
  const names = Object.keys(data.exercises),
    selected = names.includes(exercise) ? exercise : (names[0] ?? ''),
    allRows = data.exercises[selected] ?? [],
    baselines = [...new Map(allRows.map((r) => [r.baseline, r.baselineLabel])).entries()],
    selectedBaseline = baselines.some(([k]) => k === baseline) ? baseline : allRows.at(-1)?.baseline,
    rows = allRows.filter((r) => r.baseline === selectedBaseline);
  const latestW = [...data.measurements].reverse().find((p) => p.weightKg)?.weightKg,
    latestC = [...data.measurements].reverse().find((p) => p.waistCm)?.waistCm;
  const bodyFatPoints = data.measurements.flatMap((m) =>
    m.bodyFatPercent === undefined ? [] : [{ id: m.id, date: m.time, value: m.bodyFatPercent }],
  );
  return (
    <div className="page-scroll trends-page">
      <div className="page-heading">
        <div>
          <h1>看见变化</h1>
        </div>
        <select
          aria-label="趋势时间范围"
          className="compact-select"
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
        >
          <option value={7}>最近 7 天</option>
          <option value={30}>最近 30 天</option>
          <option value={90}>最近 90 天</option>
          <option value={0}>全部记录</option>
        </select>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="tab-line">
        {[
          { key: 'body', label: '身体变化', Icon: Scale },
          { key: 'training', label: '训练表现', Icon: Activity },
          { key: 'nutrition', label: '饮食摄入', Icon: Utensils },
        ].map(({ key, label, Icon }) => (
          <button key={key} className={tab === key ? 'selected' : ''} onClick={() => setTab(key)}>
            <Icon size={17} />
            {label}
          </button>
        ))}
      </div>
      {tab === 'body' && (
        <>
          <section className="chart-section">
            <div className="chart-heading">
              <div>
                <span>体重</span>
                <strong>
                  {latestW ?? '—'}
                  <small> kg</small>
                </strong>
              </div>
              <p>
                {data.measurements.filter((x) => x.weightKg).length} 次实际测量
                <br />
                未测量的日期不补值
              </p>
            </div>
            <SparkChart
              points={data.measurements
                .filter((p) => p.weightKg)
                .map((p) => ({ date: p.time, value: p.weightKg!, id: p.id }))}
              unit="kg"
              label="体重"
            />
          </section>
          <section className="chart-section">
            <div className="chart-heading">
              <div>
                <span>腰围</span>
                <strong>
                  {latestC ?? '—'}
                  <small> cm</small>
                </strong>
              </div>
              <p>
                尽量在相近条件下记录
                <br />
                体重与腰围不能单独确定身体成分
              </p>
            </div>
            <SparkChart
              points={data.measurements
                .filter((p) => p.waistCm)
                .map((p) => ({ date: p.time, value: p.waistCm!, id: p.id }))}
              unit="cm"
              label="腰围"
            />
          </section>
          {bodyFatPoints.length > 0 && (
            <section className="chart-section">
              <div className="chart-heading">
                <div>
                  <span>体脂率</span>
                  <strong>
                    {bodyFatPoints.at(-1)?.value}
                    <small> %</small>
                  </strong>
                </div>
                <p>
                  {bodyFatPoints.length} 次实际测量
                  <br />
                  尽量用同一设备，在相近条件下测量
                </p>
              </div>
              <SparkChart points={bodyFatPoints} unit="%" label="体脂率" />
            </section>
          )}
          <details className="data-details">
            <summary>查看测量记录</summary>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>体重 kg</th>
                    <th>腰围 cm</th>
                    {bodyFatPoints.length > 0 && <th>体脂率 %</th>}
                    <th>记录</th>
                  </tr>
                </thead>
                <tbody>
                  {data.measurements.map((m) => (
                    <tr key={m.id}>
                      <td>{m.date}</td>
                      <td>{m.weightKg ?? '—'}</td>
                      <td>{m.waistCm ?? '—'}</td>
                      {bodyFatPoints.length > 0 && <td>{m.bodyFatPercent ?? '—'}</td>}
                      <td>
                        <button className="text-button" onClick={() => onSource(m.id)}>
                          查看
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      {tab === 'training' && (
        <>
          <div className="training-toolbar">
            <label>
              比较同一动作
              <select
                aria-label="训练动作"
                value={selected}
                onChange={(e) => {
                  setExercise(e.target.value);
                  setBaseline('');
                }}
              >
                {!names.length && <option value="">尚无明确训练统计</option>}
                {EXERCISE_PART_ORDER.map((part) => {
                  const list = names.filter((n) => exercisePart(n) === part);
                  return list.length ? (
                    <optgroup key={part} label={EXERCISE_PART_NAMES[part]}>
                      {list.map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                    </optgroup>
                  ) : null;
                })}
              </select>
            </label>
            {baselines.length > 1 && (
              <label>
                器械与计重口径
                <select
                  aria-label="比较基线"
                  value={selectedBaseline ?? ''}
                  onChange={(e) => setBaseline(e.target.value)}
                >
                  {baselines.map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              className="button secondary"
              onClick={() =>
                run<Pick<HealthRecord, 'analysis'>[]>('exercise:examples')
                  .then((value) => {
                    setExamples(value);
                    setOrganize(true);
                  })
                  .catch((e) => setError(e.message))
              }
            >
              整理动作名称
            </button>
          </div>
          <p className="small muted">
            {data.trainingSessions}{' '}
            次已完成力量训练。哑铃动作统一按单只重量、杠铃与史密斯按报告总重、器械按器械标重统计；原文明确写“总重/双手合计”时保留总重。只有同一动作存在不同器械或姿势时才需要选择比较基线。
            {rules.archived.length > 0 &&
              ` 已归档 ${rules.archived.length} 个动作，可在“整理动作名称”里恢复。`}
          </p>
          <section className="chart-section">
            <div className="chart-heading">
              <div>
                <span>
                  {selected ? `${EXERCISE_PART_NAMES[exercisePart(selected)]} · ${selected}` : '训练重量'}
                </span>
                <strong>
                  {rows.at(-1)?.kg ?? '—'}
                  <small> kg</small>
                </strong>
              </div>
              <p>
                结合正式组、次数与感受比较
                <br />
                热身组不计入统计
              </p>
            </div>
            <SparkChart
              points={rows
                .filter((r) => r.kg !== null && r.basis !== 'bodyweight')
                .map((r) => ({ date: r.date, value: r.kg!, id: r.id }))}
              unit="kg"
              label="训练重量"
            />
          </section>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>日期</th>
                  <th>重量</th>
                  <th>组 × 次</th>
                  <th>记录负荷 kg·次</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td>{r.date}</td>
                    <td>{r.basis === 'bodyweight' ? '自重' : r.kg === null ? '未填' : `${r.kg} kg`}</td>
                    <td>
                      {r.sets} × {r.reps}
                    </td>
                    <td>{r.volume ?? '不计算'}</td>
                    <td>
                      <button
                        aria-label="查看训练记录"
                        className="icon-button"
                        onClick={() => onSource(r.id)}
                      >
                        <ArrowUpRight size={16} />
                      </button>
                      <button
                        aria-label="移除这条训练记录"
                        className="icon-button"
                        onClick={() => {
                          if (confirm('移除这条训练记录？可在“记录”页勾选“显示已移除的记录”恢复。'))
                            run('record:setDeleted', { id: r.id, deleted: true }).catch(() => {});
                        }}
                      >
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">
            记录负荷仅在重量、动作与计重方式明确时计算。数值变化本身不能证明力量或肌肉变化。
          </p>
          {data.runs.length > 0 && (
            <section className="run-list">
              <h2>有氧记录</h2>
              {data.runs.map((r) => (
                <button key={r.id} className="run-row" onClick={() => onSource(r.id)}>
                  <span>{r.date}</span>
                  <strong>
                    {r.activity === 'swimming'
                      ? r.km
                        ? `${Math.round(r.km * 1000)} 米`
                        : '游泳'
                      : `${r.km ?? '—'} km`}
                  </strong>
                  <span>{r.minutes ?? r.elapsedMinutes ?? '—'} 分钟</span>
                  <span>
                    {r.activity === 'swimming'
                      ? r.swimStroke
                        ? SWIM_STROKE_LABELS[r.swimStroke]
                        : '游泳'
                      : r.paceSecondsPerKm
                        ? `${Math.floor(r.paceSecondsPerKm / 60)}′${String(r.paceSecondsPerKm % 60).padStart(2, '0')}″ / km`
                        : r.minutes && r.km
                          ? `${(r.minutes / r.km).toFixed(2)} 分钟 / km`
                          : '配速未填'}
                  </span>
                </button>
              ))}
            </section>
          )}
        </>
      )}
      {tab === 'nutrition' && (
        <>
          <div className="nutrition-note">
            <Utensils size={22} />
            <div>
              <strong>每日总摄入估算</strong>
              <p>
                按当天已记录的所有餐食相加，包含食材库、包装标示和同类食物估算。约值取区间中点；漏记的餐次未包含。
              </p>
            </div>
          </div>
          {data.nutrition.length ? (
            <div className="nutrition-days">
              {[...data.nutrition].reverse().map((d) => (
                <section key={d.date}>
                  <div className="nutrition-day-label">
                    <strong>{d.date} · 当日合计</strong>
                    <span>
                      {d.meals} 条饮食记录 / {d.estimated} 条已估算
                    </span>
                  </div>
                  {d.estimated ? (
                    <div className="macro-grid">
                      {(
                        [
                          ['kcal', '能量', 'kcal'],
                          ['protein', '蛋白质', 'g'],
                          ['carbs', '碳水', 'g'],
                          ['fat', '脂肪', 'g'],
                        ] as const
                      ).map(([k, label, unit]) => (
                        <div key={k}>
                          <span>{label}</span>
                          <strong>约 {((d[k].low + d[k].high) / 2).toFixed(k === 'kcal' ? 0 : 1)}</strong>
                          <small>
                            {range(d[k], k === 'kcal' ? 0 : 1)} {unit}
                          </small>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="muted">尚未估算这一天的饮食记录。</p>
                  )}
                  {d.estimatedItems > 0 && (
                    <p className="small muted">
                      已包含 {d.estimatedItems} 项食材的同类估算；补充包装或分量后会重新计算。
                    </p>
                  )}
                  {d.unmatched > 0 && (
                    <p className="small muted">
                      旧记录还有 {d.unmatched}{' '}
                      项需要补全估算，暂为部分合计。打开下方餐食，点击“补全本餐估算”。
                    </p>
                  )}
                  <div className="nutrition-record-links">
                    <DayMeals date={d.date} run={run} onSource={onSource} />
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <Utensils size={32} />
              <h3>从下一顿饭开始</h3>
              <p>拍张照片，再补一句吃了多少，就可以留下第一条饮食记录。</p>
            </div>
          )}
        </>
      )}
      {organize && (
        <ExerciseOrganizer
          records={examples}
          run={run}
          busy={busy}
          rules={rules}
          aliases={aliases}
          onClose={() => setOrganize(false)}
        />
      )}
    </div>
  );
}

function DayMeals({
  date,
  run,
  onSource,
}: {
  date: string;
  run: <T = unknown>(action: string, payload?: unknown) => Promise<T>;
  onSource: (id: string) => void;
}) {
  const [page, setPage] = useState<RecordPage | null>(null),
    [error, setError] = useState('');
  const load = async (append = false) => {
    try {
      const result = await run<RecordPage>('records:list', {
        date,
        kind: 'meal',
        ...(append && page?.next ? { cursor: page.next } : {}),
      });
      setPage((old) => ({
        ...result,
        items: append ? [...(old?.items ?? []), ...result.items] : result.items,
      }));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法读取餐食');
    }
  };
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !page) void load();
      }}
    >
      <summary>查看当天餐食</summary>
      {error && <p role="alert">{error}</p>}
      {page?.items.map((r) => (
        <button key={r.id} className="text-button" onClick={() => onSource(r.id)}>
          {r.text.split('\n')[0] || '查看餐食照片'}
          <ArrowUpRight size={14} />
        </button>
      ))}
      {page?.next && (
        <button className="text-button" onClick={() => load(true)}>
          加载更多餐食
        </button>
      )}
    </details>
  );
}
