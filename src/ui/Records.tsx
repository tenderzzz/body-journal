import { SwimStyleFields } from './SwimStyleFields';
import { DeviceRecord } from './DeviceSync';
import { CARDIO_ACTIVITY_LABELS, SWIM_STROKE_LABELS } from '../shared/cardio';
import { journalDay, calendarDay } from '../shared/dates';
import { StrengthPreview, StrengthReview, StrengthRows } from './Strength';
import { TrainingTable, TrainingEditor } from './Training';
import { MealReview } from './MealReview';
import { MealIngredientEditor, MealIngredientLine } from './MealIngredients';
import { QuickMealPicker, useMacQuickMeal } from './QuickMealPicker';
import { refineQuickMealRecord } from '../shared/quick-meals';
import { inferSession, PART_NAMES } from '../shared/exercises';
import { useRepeatTraining, RepeatTraining } from './RepeatTraining';
import { workoutText } from '../shared/repeat-training';
import { useCallback, useEffect, useContext, useState } from 'react';
import { Plus, ImagePlus, Trash2, Undo2, Sparkles, Check, Search, Pencil, History, X } from 'lucide-react';
import type {
  Analysis,
  Food,
  HealthRecord,
  Ingredient,
  RecordKind,
  SetEntry,
  CommonDish,
} from '../shared/types';
import {
  IconBadge,
  Modal,
  TimeZoneContext,
  inputInstant,
  Status,
  useDateFormat,
  kinds,
  kindNames,
  localInput,
  range,
  nutritionSource,
} from './common';
type Run = <T = unknown>(action: string, payload?: unknown) => Promise<T>;
export function AddRecord({
  kind,
  run,
  onClose,
  initialText = '',
  activityDate,
}: {
  kind: RecordKind;
  run: Run;
  onClose: () => void;
  initialText?: string;
  activityDate?: string;
}) {
  const zone = useContext(TimeZoneContext);
  const [type, setType] = useState(kind),
    [text, setText] = useState(initialText),
    [time, setTime] = useState(activityDate ? `${activityDate}T12:00` : localInput(new Date(), zone)),
    [dateLocked, setDateLocked] = useState(!!activityDate),
    [weight, setWeight] = useState(''),
    [waist, setWaist] = useState(''),
    [bodyFat, setBodyFat] = useState(''),
    [images, setImages] = useState<{ token: string; preview: string; name: string }[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [savedRecord, setSavedRecord] = useState<HealthRecord | null>(null);
  const previous = useCallback(
    async () =>
      run<import('../shared/repeat-training').PriorSession[]>('training:previous', {
        before: inputInstant(time, zone),
      }),
    [run, time, zone],
  );
  const preview = useCallback(
    () =>
      run<import('../shared/strength-journal').StrengthPlan>('training:preview', {
        text,
        occurredAt: inputInstant(time, zone),
      }),
    [text, time, zone, run],
  );
  const repeat = useRepeatTraining(type === 'training' && !activityDate && !!time, previous);
  const picker = useMacQuickMeal(type === 'meal' && !activityDate, run),
    quickMeal = picker.meal;
  const cancel = () => {
    if (!savedRecord && images.length)
      void run('attachment:discard', { tokens: images.map((i) => i.token) }).catch(() => {});
    onClose();
  };
  const useQuick = type === 'meal' && !activityDate && !!quickMeal && quickMeal.ingredients.length > 0;
  const save = async (analyze = false) => {
    setBusy(true);
    setError('');
    try {
      const finalText = repeat.workout
        ? workoutText(repeat.workout, text)
        : useQuick
          ? [quickMeal!.generatedText, text.trim()].filter(Boolean).join('\n')
          : text;
      const record =
        savedRecord ??
        (await run<HealthRecord>('record:create', {
          kind: type,
          text: finalText,
          workout: repeat.workout,
          occurredAt: inputInstant(time, zone),
          dateLocked,
          body:
            type === 'body'
              ? {
                  ...(weight ? { weightKg: Number(weight) } : {}),
                  ...(waist ? { waistCm: Number(waist) } : {}),
                  ...(bodyFat ? { bodyFatPercent: Number(bodyFat) } : {}),
                }
              : undefined,
          attachmentTokens: images.map((i) => i.token),
          ...(useQuick
            ? { ingredients: quickMeal!.ingredients, summary: quickMeal!.summary, recipes: picker.recipes() }
            : {}),
        }));
      setSavedRecord(record);
      if (analyze) await run('record:analyze', { ids: [record.id] });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '没有完成保存或提取，请重试。');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={activityDate ? '补充活动截图' : kindNames[type]} onClose={cancel}>
      <div className="modal-body">
        {savedRecord && (
          <p className="energy-note">原始记录已保存。可重试提取，或关闭后从记录详情继续处理。</p>
        )}
        <fieldset className="activity-entry-fields" disabled={!!savedRecord || busy}>
          <div className="segmented">
            {Object.entries(kinds)
              .filter(([k]) => !activityDate || k === 'note' || k === 'training')
              .map(([k, v]) => (
                <button
                  key={k}
                  className={k === type ? 'selected' : ''}
                  onClick={() => setType(k as RecordKind)}
                >
                  {activityDate ? (k === 'note' ? '当天步数' : '有氧或力量训练') : v.label}
                </button>
              ))}
          </div>
          {type === 'training' && !activityDate && <RepeatTraining state={repeat} />}
          {type === 'meal' && !activityDate && <QuickMealPicker picker={picker} />}
          <label className="field">
            发生时间
            <input
              aria-label="发生时间"
              type="datetime-local"
              value={time}
              onChange={(e) => {
                setTime(e.target.value);
                setDateLocked(true);
              }}
              required
            />
          </label>
          <p className="small muted">
            {activityDate
              ? '请确认截图对应的日期。当天步数与单次有氧请分别保存。'
              : '原文写明“10月20日”或“昨天午餐”会自动归档；手动选择时间后以所选时间为准。'}
          </p>
          {type === 'body' && (
            <div className="field-grid">
              <label className="field">
                体重（kg）
                <input
                  aria-label="体重（kg）"
                  type="number"
                  step="0.1"
                  min="10"
                  max="500"
                  value={weight}
                  onChange={(e) => setWeight(e.target.value)}
                  placeholder="例如 72.4"
                />
              </label>
              <label className="field">
                腰围（cm）
                <input
                  aria-label="腰围（cm）"
                  type="number"
                  step="0.1"
                  min="20"
                  max="300"
                  value={waist}
                  onChange={(e) => setWaist(e.target.value)}
                  placeholder="例如 81"
                />
              </label>
              <label className="field">
                体脂率（%）
                <input
                  type="number"
                  step="any"
                  min="0"
                  max="100"
                  value={bodyFat}
                  onChange={(e) => setBodyFat(e.target.value)}
                  placeholder="例如 18.5"
                />
              </label>
            </div>
          )}
          <label className="field">
            {repeat.draft
              ? '训练备注（可选）'
              : type === 'training'
                ? '训练记录'
                : type === 'meal' || activityDate
                  ? '补充一句（可选）'
                  : '想记下什么'}
            <textarea
              aria-label="记录内容"
              rows={repeat.draft ? 2 : type === 'training' ? 7 : 4}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={
                activityDate
                  ? '例如：昨天全天步数，已经包含有氧。也可只上传截图。'
                  : type === 'training'
                    ? '直接粘贴备忘录。例如：\n卧推 60kg 3组×8次\n哑铃划船 单手 20kg 3组×10次\n感受：最后一组比较吃力'
                    : useQuick
                      ? '为这餐添加备注（可选）'
                      : type === 'meal'
                        ? '例如：食堂鸡肉饭，米饭剩了约三分之一。'
                        : type === 'body'
                          ? '例如：起床后、早餐前测量。'
                          : '例如：昨晚睡了约 6 小时，今天精力一般。'
              }
            />
          </label>
          {type === 'training' && !activityDate && !repeat.draft && time && (
            <StrengthPreview text={text} load={preview} append={setText} photos={!!images.length} />
          )}
          {type === 'training' && !activityDate && !repeat.draft && <StrengthReview run={run} />}
          <div className="image-strip">
            {images.map((i) => (
              <div key={i.token}>
                <img src={i.preview} alt={i.name} />
                <button
                  className="icon-button"
                  aria-label={`移除 ${i.name}`}
                  onClick={() => {
                    void run('attachment:discard', { tokens: [i.token] }).catch(() => {});
                    setImages(images.filter((j) => j.token !== i.token));
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
          <button
            className="button secondary"
            onClick={async () => {
              try {
                const result = await run<typeof images>('attachment:choose');
                const combined = [...images, ...result];
                if (combined.length > 8)
                  void run('attachment:discard', { tokens: combined.slice(8).map((i) => i.token) }).catch(
                    () => {},
                  );
                setImages(combined.slice(0, 8));
              } catch (e) {
                setError(e instanceof Error ? e.message : '没有选取图片，请重试。');
              }
            }}
          >
            <ImagePlus size={16} />
            添加照片或截图
          </button>
        </fieldset>
        <p className="muted small">
          {activityDate
            ? '保存并提取会调用已连接的模型；提取结果可在记录详情核对和更正。'
            : useQuick
              ? '本餐营养已在本机计算。'
              : '先保存原始记录。需要时再分析；离线也可以在电脑上记下内容。'}
        </p>
        {error && (
          <p role="alert" className="classification-error">
            {error}
          </p>
        )}
      </div>
      <footer className="modal-footer">
        <button className="button secondary" onClick={cancel}>
          {savedRecord ? '关闭' : '取消'}
        </button>
        {useQuick && (text.trim() || images.length > 0) && (
          <button
            className="button secondary"
            disabled={busy || !!picker.issue || !time}
            onClick={() => save(true)}
          >
            {savedRecord ? '重试分析' : '保存并分析本餐'}
          </button>
        )}
        {activityDate && !savedRecord && (
          <button
            className="button secondary"
            disabled={busy || !time || (!text.trim() && !images.length)}
            onClick={() => save(false)}
          >
            仅保存
          </button>
        )}
        <button
          className="button primary"
          disabled={
            busy ||
            !!picker.issue ||
            !time ||
            repeat.blocked ||
            (!savedRecord &&
              !repeat.workout &&
              !text.trim() &&
              !images.length &&
              !weight &&
              !waist &&
              !bodyFat &&
              !useQuick)
          }
          onClick={() => save(!!activityDate)}
        >
          <Check size={16} />
          {busy
            ? '正在处理'
            : activityDate
              ? savedRecord
                ? '重新提取'
                : '保存并提取'
              : repeat.workout
                ? '保存已确认的训练'
                : useQuick
                  ? '保存这餐'
                  : '保存记录'}
        </button>
      </footer>
    </Modal>
  );
}
function FoodPicker({ onPick, run }: { onPick: (f: Food) => void; run: Run }) {
  const [query, setQuery] = useState(''),
    [foods, setFoods] = useState<Food[]>([]);
  useEffect(() => {
    let active = true;
    const t = setTimeout(() => {
      run<Food[]>('food:search', { query })
        .then((v) => {
          if (active) setFoods(v);
        })
        .catch(() => {});
    }, 180);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [query]);
  return (
    <div className="food-picker">
      <label className="search">
        <Search size={16} />
        <input
          autoFocus
          placeholder="搜索食材中英文名称或 FDC 编号"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="food-results">
        {foods.map((f) => (
          <button key={f.id} onClick={() => onPick(f)}>
            <strong>{f.zh ?? f.description}</strong>
            <span>
              {f.description} · FDC {f.id}
            </span>
            <small>
              每 100g：{f.kcal ?? '未知'} kcal / 蛋白质 {f.protein ?? '未知'} g
            </small>
          </button>
        ))}
        {!foods.length && (
          <p className="muted">未找到匹配项，可以试试英文名称。也可以保留名称，保存后让 AI 估算并计入。</p>
        )}
      </div>
    </div>
  );
}
function ActivityDataEditor({ record, run, busy }: { record: HealthRecord; run: Run; busy: boolean }) {
  const [open, setOpen] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState('');
  const runFields = [
    ['km', '有氧距离 km'],
    ['minutes', '运动时长 分钟'],
    ['elapsedMinutes', '总时长 分钟'],
    ['paceSecondsPerKm', '配速 秒／公里'],
    ['activeKcal', '活动热量 kcal'],
    ['totalKcal', '总热量 kcal'],
    ['reportedKcal', '口径未明的热量 kcal'],
    ['steps', '有氧步数'],
    ['cadence', '平均步频 步／分钟'],
    ['avgHeartRate', '平均心率'],
    ['inclinePercent', '坡度 %'],
  ] as const;
  const dailyFields = [
    ['steps', '当天步数'],
    ['walkingKm', '非训练步行距离 km'],
  ] as const;
  const [values, setValues] = useState<Record<string, string>>({});
  const current = () => {
    const result: Record<string, string> = {
      strength: record.analysis?.training?.durationMinutes?.toString() ?? '',
    };
    for (const [k] of runFields) result[`run.${k}`] = record.analysis?.run?.[k]?.toString() ?? '';
    result['run.sourceApp'] = record.analysis?.run?.sourceApp ?? '';
    result['run.calorieLabel'] = record.analysis?.run?.calorieLabel ?? '';
    result['run.terrain'] = record.analysis?.run?.terrain ?? 'unknown';
    result['run.completion'] = record.analysis?.run?.completion ?? 'unknown';
    result['run.activity'] = record.analysis?.run?.activity ?? 'running';
    result['run.effort'] = record.analysis?.run?.effort ?? '';
    result['run.swimStroke'] = record.analysis?.run?.swimStroke ?? '';
    result['run.stepsIncluded'] = String(record.analysis?.run?.stepsIncluded !== false);
    for (const [k] of dailyFields)
      result[`daily.${k}`] = record.analysis?.dailyActivity?.[k]?.toString() ?? '';
    result['daily.scope'] = record.analysis?.dailyActivity?.scope ?? 'all';
    result['daily.coverage'] = record.analysis?.dailyActivity?.coverage ?? 'partial';
    result['daily.sourceApp'] = record.analysis?.dailyActivity?.sourceApp ?? '';
    result['daily.asOf'] = record.analysis?.dailyActivity?.asOf ?? '';
    return result;
  };
  useEffect(() => {
    setValues(current());
  }, [record.id, record.revision, open]);
  const change = (key: string, value: string) => setValues((v) => ({ ...v, [key]: value }));
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const original = current(),
        runPatch: Record<string, unknown> = {},
        dailyPatch: Record<string, unknown> = {};
      for (const [k] of runFields) {
        const key = `run.${k}`;
        if (values[key] !== original[key]) runPatch[k] = values[key] === '' ? null : Number(values[key]);
      }
      for (const key of [
        'sourceApp',
        'calorieLabel',
        'terrain',
        'completion',
        'activity',
        'swimStroke',
        'effort',
      ])
        if (values[`run.${key}`] !== original[`run.${key}`]) runPatch[key] = values[`run.${key}`] || null;
      if (values['run.stepsIncluded'] !== original['run.stepsIncluded'])
        runPatch.stepsIncluded = values['run.stepsIncluded'] === 'true';
      for (const [k] of dailyFields) {
        const key = `daily.${k}`;
        if (values[key] !== original[key]) dailyPatch[k] = values[key] === '' ? null : Number(values[key]);
      }
      for (const key of ['scope', 'coverage', 'sourceApp', 'asOf'])
        if (values[`daily.${key}`] !== original[`daily.${key}`])
          dailyPatch[key] = values[`daily.${key}`] || null;
      if (Object.keys(dailyPatch).length && !record.analysis?.dailyActivity) {
        dailyPatch.scope = values['daily.scope'] ?? 'all';
        dailyPatch.coverage = values['daily.coverage'] ?? 'partial';
      }
      const payload = {
        id: record.id,
        revision: record.revision,
        ...(Object.keys(runPatch).length ? { run: runPatch } : {}),
        ...(Object.keys(dailyPatch).length ? { dailyActivity: dailyPatch } : {}),
        ...(values.strength !== original.strength
          ? { trainingMinutes: values.strength === '' ? null : Number(values.strength) }
          : {}),
      };
      if (Object.keys(payload).length > 2) await run('record:activityUpdate', payload);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : '活动数据没有保存，请重试。');
    } finally {
      setSaving(false);
    }
  };
  const numberInput = (key: string, label: string) => (
    <label className="field" key={key}>
      {label}
      <input
        aria-label={`更正${label}`}
        type="number"
        min="0"
        step={key.endsWith('steps') ? '1' : '.01'}
        value={values[key] ?? ''}
        onChange={(e) => change(key, e.target.value)}
      />
    </label>
  );
  const daily = record.analysis?.dailyActivity,
    swimming = values['run.activity'] === 'swimming';
  const visibleRunFields = swimming
    ? runFields.filter(([key]) => !['paceSecondsPerKm', 'steps', 'cadence', 'inclinePercent'].includes(key))
    : runFields;
  return (
    <section className="analysis-editor activity-data-editor">
      <button className="text-button" onClick={() => setOpen((v) => !v)}>
        <Pencil size={14} />
        {open ? '收起活动数据' : '核对 / 更正活动数据'}
      </button>
      {record.analysis?.activityOverrides && (
        <p className="small muted">已保留手动更正；重新提取时会沿用这些更正。</p>
      )}
      {open && (
        <>
          <p className="small muted">
            按原始截图核对。留空表示删除该项；运动时长与总时长、活动热量与总热量请分别填写。
          </p>
          {(record.kind === 'training' ||
            record.analysis?.run ||
            !!record.analysis?.sets?.length ||
            !!record.analysis?.training?.durationMinutes) && (
            <>
              <h3>有氧数据</h3>
              <label className="field">
                有氧方式
                <select
                  aria-label="有氧方式"
                  value={values['run.activity'] ?? 'running'}
                  onChange={(e) => change('run.activity', e.target.value)}
                >
                  {Object.entries(CARDIO_ACTIVITY_LABELS).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="field-grid">
                {swimming && (
                  <SwimStyleFields
                    stroke={values['run.swimStroke'] ?? ''}
                    effort={values['run.effort'] ?? ''}
                    change={(key, value) => change('run.' + key, value)}
                  />
                )}
                {visibleRunFields.map(([k, label]) =>
                  numberInput(`run.${k}`, swimming && k === 'minutes' ? '实际游动时长 分钟' : label),
                )}
              </div>
              <div className="field-grid">
                <label className="field">
                  有氧完成状态
                  <select
                    aria-label="有氧完成状态"
                    value={values['run.completion'] ?? 'unknown'}
                    onChange={(e) => change('run.completion', e.target.value)}
                  >
                    <option value="completed">已完成</option>
                    <option value="planned">计划</option>
                    <option value="unknown">待确认</option>
                  </select>
                </label>
                {!swimming && (
                  <label className="field">
                    地形
                    <select
                      aria-label="有氧地形"
                      value={values['run.terrain'] ?? 'unknown'}
                      onChange={(e) => change('run.terrain', e.target.value)}
                    >
                      <option value="unknown">未报告</option>
                      <option value="level">平地</option>
                      <option value="hilly">坡地</option>
                    </select>
                  </label>
                )}
                <label className="field">
                  来源 App
                  <input
                    value={values['run.sourceApp'] ?? ''}
                    onChange={(e) => change('run.sourceApp', e.target.value)}
                  />
                </label>
                <label className="field">
                  原热量标签
                  <input
                    value={values['run.calorieLabel'] ?? ''}
                    onChange={(e) => change('run.calorieLabel', e.target.value)}
                    placeholder="例如：消耗"
                  />
                </label>
              </div>
              {swimming ? (
                <p className="small muted">
                  有设备热量时优先采用。否则按泳姿、强度和实际游动时长估算。只有总时长时，暂按其中 50%–75%
                  游动估算。
                </p>
              ) : (
                <>
                  <label className="check">
                    <input
                      aria-label="有氧步数已计入全天步数"
                      type="checkbox"
                      checked={values['run.stepsIncluded'] !== 'false'}
                      onChange={(e) => change('run.stepsIncluded', String(e.target.checked))}
                    />
                    这次有氧的步数已包含在全天步数中
                  </label>
                  <p className="small muted">
                    跑步机上未携带计步设备时可取消勾选。爬坡距离和时长用于本地计算，未报告运动步数时按步长范围估算，可在这里补充实际值。
                  </p>
                </>
              )}
              <h3>力量训练</h3>
              {numberInput('strength', '实际力量时长 分钟')}
            </>
          )}
          {(record.kind === 'note' || daily) && (
            <>
              <h3>当天步行</h3>
              <div className="field-grid">
                {dailyFields.map(([k, label]) => numberInput(`daily.${k}`, label))}
                <label className="field">
                  步数范围
                  <select
                    value={values['daily.scope'] ?? 'all'}
                    onChange={(e) => change('daily.scope', e.target.value)}
                  >
                    <option value="all">全部步数，含训练</option>
                    <option value="nonTraining">非训练步数</option>
                  </select>
                </label>
                <label className="field">
                  覆盖时间
                  <select
                    value={values['daily.coverage'] ?? 'partial'}
                    onChange={(e) => change('daily.coverage', e.target.value)}
                  >
                    <option value="partial">截至记录时</option>
                    <option value="full">完整一天</option>
                  </select>
                </label>
                <label className="field">
                  来源 App
                  <input
                    value={values['daily.sourceApp'] ?? ''}
                    onChange={(e) => change('daily.sourceApp', e.target.value)}
                  />
                </label>
                <label className="field">
                  截至时间（选填）
                  <input
                    value={values['daily.asOf'] ?? ''}
                    onChange={(e) => change('daily.asOf', e.target.value)}
                    placeholder="例如：18:30"
                  />
                </label>
              </div>
            </>
          )}
          {error && (
            <p role="alert" className="classification-error">
              {error}
            </p>
          )}
          <div className="button-row">
            <button className="button primary" disabled={busy || saving} onClick={save}>
              {saving ? '保存中' : '保存活动更正'}
            </button>
            <button className="button secondary" disabled={saving} onClick={() => setOpen(false)}>
              取消
            </button>
          </div>
        </>
      )}
    </section>
  );
}
function MealCalculationDetails({ analysis }: { analysis: Partial<Analysis> }) {
  return (
    <details className="meal-calculation-details">
      <summary>食材计算明细（{analysis.ingredients?.length ?? 0}项）</summary>
      {analysis.summary && <p className="small muted">{analysis.summary}</p>}
      {analysis.ingredients?.map((item, index) => (
        <MealIngredientLine key={index} item={item} />
      ))}
      {analysis.assumptions?.length ? (
        <div>
          <p className="small-label">估算依据</p>
          <ul>
            {analysis.assumptions.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </details>
  );
}
export function RecordDetail({
  record: r,
  run,
  onClose,
  busy,
  onFeedback,
  commonDishes = [],
  analysisState,
}: {
  record: HealthRecord;
  run: Run;
  onClose: () => void;
  busy: boolean;
  onFeedback?: (id: string) => void;
  commonDishes?: CommonDish[];
  analysisState?: 'running' | 'queued';
}) {
  const zone = useContext(TimeZoneContext);
  const fmtDate = useDateFormat();
  const dish = commonDishes.find((d) => d.active && (d.id === r.dishId || d.recordIds.includes(r.id)));
  const [editing, setEditing] = useState(false),
    [text, setText] = useState(r.text),
    [time, setTime] = useState(localInput(new Date(r.occurredAt), zone)),
    [weight, setWeight] = useState(r.body?.weightKg?.toString() ?? ''),
    [waist, setWaist] = useState(r.body?.waistCm?.toString() ?? ''),
    [bodyFat, setBodyFat] = useState(r.body?.bodyFatPercent?.toString() ?? ''),
    [editError, setEditError] = useState(''),
    [photos, setPhotos] = useState<string[]>([]),
    [history, setHistory] = useState<{ at: string; record: HealthRecord }[] | null>(null),
    [ingredients, setIngredients] = useState<Ingredient[]>(r.analysis?.ingredients ?? []),
    [sets, setSets] = useState<SetEntry[]>(r.analysis?.sets ?? []),
    [foodIndex, setFoodIndex] = useState<number | null>(null),
    [editAnalysis, setEditAnalysis] = useState(false),
    [answer, setAnswer] = useState(''),
    [savingAnswer, setSavingAnswer] = useState(false),
    [session, setSession] = useState(r.analysis?.training ?? inferSession(r.text, r.analysis?.sets));
  useEffect(() => {
    setIngredients(refineQuickMealRecord(r).analysis?.ingredients ?? []);
    setSets(r.analysis?.sets ?? []);
    setSession(r.analysis?.training ?? inferSession(r.text, r.analysis?.sets));
    setText(r.text);
    setTime(localInput(new Date(r.occurredAt), zone));
    setWeight(r.body?.weightKg?.toString() ?? '');
    setWaist(r.body?.waistCm?.toString() ?? '');
    setBodyFat(r.body?.bodyFatPercent?.toString() ?? '');
  }, [r.id, r.revision]);
  useEffect(() => {
    let live = true;
    Promise.all(r.attachments.map((_, index) => run<string>('attachment:get', { id: r.id, index })))
      .then((v) => {
        if (live) setPhotos(v);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [r.id, r.attachments.length]);
  const save = async () => {
    setEditError('');
    try {
      await run('record:update', {
        id: r.id,
        revision: r.revision,
        text,
        ...(time !== localInput(new Date(r.occurredAt), zone)
          ? { occurredAt: inputInstant(time, zone) }
          : {}),
        body:
          r.kind === 'body'
            ? {
                ...(weight ? { weightKg: Number(weight) } : {}),
                ...(waist ? { waistCm: Number(waist) } : {}),
                ...(bodyFat ? { bodyFatPercent: Number(bodyFat) } : {}),
              }
            : r.body,
      });
      setEditing(false);
    } catch (e) {
      setEditError(e instanceof Error ? e.message : '记录没有保存，请重试。');
    }
  };
  const [analysisNotice, setAnalysisNotice] = useState(''),
    [analysisError, setAnalysisError] = useState(''),
    [requestedRevision, setRequestedRevision] = useState<number | null>(null);
  useEffect(() => {
    if (r.analysisError) {
      setAnalysisError(r.analysisError);
      setAnalysisNotice(r.followups?.length ? '补充已经保存，无需再次输入。' : '原始记录已保留。');
      setRequestedRevision(null);
    } else if (r.analysisPending === false) {
      setAnalysisError('');
      if (requestedRevision !== null && r.revision > requestedRevision) {
        setAnalysisNotice(
          r.status === 'needs_info'
            ? '分析已完成，整理结果已更新；还有信息需要你补充。'
            : '分析已完成，整理结果已更新。',
        );
        setRequestedRevision(null);
      }
    }
  }, [r.revision, r.analysisPending, r.analysisError, requestedRevision]);
  const questions = r.analysis?.questions ?? r.followups?.at(-1)?.questions ?? [];
  const previousMeal =
    r.kind === 'meal' &&
    !r.analysis?.ingredients?.length &&
    (r.analysisPending || r.analysisError || r.status === 'pending')
      ? r.followups?.at(-1)?.previousAnalysis
      : undefined;
  const analyzeCurrent = async (supplement = false, sourceRevision = r.revision) => {
    setAnalysisError('');
    setAnalysisNotice(supplement ? '补充已保存，正在加入分析队列…' : '正在加入分析队列…');
    try {
      await run('record:analyze', { ids: [r.id], enqueue: true });
      setRequestedRevision(sourceRevision);
      setAnalysisNotice(
        supplement
          ? '补充已保存并加入分析队列，可以继续补充或查看其他记录。'
          : '已加入分析队列，可以继续补充或查看其他记录。',
      );
    } catch (e) {
      setAnalysisError(e instanceof Error ? e.message : '分析没有完成，请重试。');
      setAnalysisNotice(supplement ? '补充已经保存，无需再次输入。' : '原始记录已保留。');
    }
  };
  const saveAnswer = async (analyze: boolean) => {
    if (!answer.trim() || savingAnswer) return;
    setSavingAnswer(true);
    setAnalysisError('');
    setAnalysisNotice('正在保存补充…');
    try {
      const saved = await run<HealthRecord>('record:update', {
        id: r.id,
        revision: r.revision,
        followup: { answer: answer.trim(), questions },
      });
      setAnswer('');
      if (saved.kind === 'training' && saved.status === 'ready' && !saved.analysisPending) {
        setAnalysisNotice('已按补充在本机更新训练。');
        return;
      }
      setAnalysisNotice('补充已保存，等待分析。');
      if (analyze) await analyzeCurrent(true, saved.revision);
    } catch (e) {
      setAnalysisError(e instanceof Error ? e.message : '补充没有保存，请重试。');
      setAnalysisNotice('补充没有保存，输入仍然保留。');
    } finally {
      setSavingAnswer(false);
    }
  };
  const saveAnalysis = async () => {
    try {
      const analysis: Analysis = {
        ...(r.analysis ?? {
          summary: '由你补充并确认的食材记录',
          questions: [],
          assumptions: [],
          engine: 'local',
          at: new Date().toISOString(),
        }),
        ...(r.kind === 'meal'
          ? { ingredients }
          : { sets, training: session, summary: '已手动核对训练组次。' }),
        questions: [],
        memories: [],
      };
      await run('record:analyze', {
        ids: [r.id],
        analysis,
        revision: r.revision,
        manualMeal: r.kind === 'meal',
      });
      setEditAnalysis(false);
    } catch {}
  };
  return (
    <Modal title={`${kinds[r.kind].label}记录`} onClose={onClose} wide>
      <div className="modal-body">
        <div className="detail-meta">
          <IconBadge kind={r.kind} />
          <div>
            <strong>{fmtDate(r.occurredAt, true)}</strong>
            <span>
              {calendarDay(r.occurredAt, zone) !== journalDay(r.occurredAt, zone)
                ? `归入 ${journalDay(r.occurredAt, zone)} · `
                : ''}
              {r.source}　修订 {r.revision}
            </span>
          </div>
          <Status record={r} />
        </div>
        {(analysisNotice || r.analysisPending || r.analysisError || analysisError) && (
          <section className="question-box analysis-receipt" aria-label="记录分析状态" aria-live="polite">
            <strong>
              {analysisState === 'running'
                ? '正在分析记录'
                : analysisState === 'queued'
                  ? '已加入分析队列'
                  : r.analysisError || analysisError
                    ? '分析尚未完成'
                    : r.analysisPending
                      ? '等待分析'
                      : '处理结果'}
            </strong>
            <p>
              {analysisNotice ||
                (r.analysisPending
                  ? r.followups?.length
                    ? '补充已保存，原问题和回答会一起用于分析。'
                    : '已加入待分析列表。'
                  : '')}
            </p>
            {(r.analysisError || analysisError) && <p role="alert">{r.analysisError || analysisError}</p>}
            {!analysisState && !r.deleted && (r.analysisError || analysisError || r.analysisPending) && (
              <button className="button secondary" onClick={() => analyzeCurrent(!!r.followups?.length)}>
                重试分析
              </button>
            )}
            <p className="small muted">分析完成后会更新本条整理结果；训练后反馈可另行点击。</p>
          </section>
        )}
        {r.dateResolution && (
          <div className="date-resolution">
            <strong>已按原文归到 {fmtDate(r.occurredAt)}</strong>
            <p>
              依据：{r.dateResolution.matchedText}
              {r.dateResolution.dateOnly ? '。未注明具体时刻，暂记当天 12:00。' : ''}
            </p>
            <button className="text-button" onClick={() => setEditing(true)}>
              调整日期
            </button>
          </div>
        )}
        {r.timeSource && (
          <div className="question-box">
            <strong>发生时间待确认</strong>
            <p>旧版快捷指令没有保存时间。上方暂用文件保存时间，可能与实际训练或测量时间不同。</p>
            <button className="text-button" onClick={() => setEditing(true)}>
              核对并修正时间
            </button>
          </div>
        )}
        {!r.deleted && !editing && (r.kind !== 'body' || r.status === 'needs_info') && (
          <details
            open={r.kind !== 'training' || !!questions.length}
            className="question-box followup-box"
            aria-label="补充记录信息"
          >
            <summary>
              {r.kind === 'training' && !questions.length ? '补充训练说明（可选）' : '补充这条记录'}
            </summary>
            {questions.map((q, i) => (
              <p key={i}>
                {questions.length > 1 ? `${i + 1}. ` : ''}
                {q}
              </p>
            ))}
            {r.kind === 'body' ? (
              <>
                <p>填写体重、腰围或体脂率，保存后会更新趋势。</p>
                <button className="button primary" onClick={() => setEditing(true)}>
                  填写测量数值
                </button>
              </>
            ) : (
              <>
                <label className="field">
                  你的补充
                  <textarea
                    aria-label="回答待补充问题"
                    rows={3}
                    value={answer}
                    onChange={(e) => setAnswer(e.target.value)}
                    placeholder={
                      questions.length
                        ? '直接回答上面的问题；不确定的地方也可以说“不清楚”。'
                        : r.kind === 'training'
                          ? '例如，哑铃默认按单只记录。'
                          : '补充食材、分量或其他需要更正的信息。'
                    }
                  />
                </label>
                <div className="button-row">
                  <button
                    className="button primary"
                    disabled={!answer.trim() || savingAnswer}
                    onClick={() => saveAnswer(true)}
                  >
                    {savingAnswer ? '正在保存' : r.kind === 'training' ? '保存并更新训练' : '保存并重新分析'}
                  </button>
                  <button
                    className="button secondary"
                    disabled={!answer.trim() || savingAnswer}
                    onClick={() => saveAnswer(false)}
                  >
                    仅保存补充
                  </button>
                </div>
                <p className="small muted">
                  {r.kind === 'training'
                    ? '能从原文和补充确认的组次会在本机直接更新。'
                    : '保存后会加入分析队列，无需等待其他任务。排队时继续补充，会合并到最新内容后再分析。'}
                </p>
              </>
            )}
          </details>
        )}
        {photos.length > 0 && (
          <div className="detail-photos">
            {photos.map((p, i) => (
              <img key={i} src={p} alt={`记录照片 ${i + 1}`} />
            ))}
          </div>
        )}
        {editing ? (
          <>
            <label className="field">
              {r.timeSource ? '发生时间（请核对后保存）' : '发生时间'}
              <input type="datetime-local" value={time} onChange={(e) => setTime(e.target.value)} />
            </label>
            {r.kind === 'body' && (
              <div className="field-grid">
                <label className="field">
                  体重 kg
                  <input type="number" step=".1" value={weight} onChange={(e) => setWeight(e.target.value)} />
                </label>
                <label className="field">
                  腰围 cm
                  <input type="number" step=".1" value={waist} onChange={(e) => setWaist(e.target.value)} />
                </label>
                <label className="field">
                  体脂率（%）
                  <input
                    type="number"
                    step="any"
                    min="0"
                    max="100"
                    value={bodyFat}
                    onChange={(e) => setBodyFat(e.target.value)}
                  />
                </label>
              </div>
            )}
            <label className="field">
              原始记录与补充
              <textarea rows={7} value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            {editError && (
              <p role="alert" className="classification-error">
                {editError}
              </p>
            )}
            <div className="button-row">
              <button className="button primary" onClick={save}>
                保存修改
              </button>
              <button
                className="button secondary"
                onClick={() => {
                  setEditError('');
                  setEditing(false);
                }}
              >
                取消
              </button>
            </div>
          </>
        ) : (
          <div className="original-text">
            {r.text || '这条记录以照片或测量数值保存。'}
            {r.body && (
              <div className="measurement-inline">
                {r.body.weightKg && (
                  <strong>
                    {r.body.weightKg}
                    <small> kg</small>
                  </strong>
                )}
                {r.body.waistCm && (
                  <strong>
                    {r.body.waistCm}
                    <small> cm 腰围</small>
                  </strong>
                )}
                {r.body.bodyFatPercent !== undefined && (
                  <strong>
                    {r.body.bodyFatPercent}
                    <small>% 体脂率</small>
                  </strong>
                )}
              </div>
            )}
          </div>
        )}
        {r.analysis && (
          <section className="analysis-block">
            <h3>{r.kind === 'meal' ? (dish?.name ?? '本餐合计') : '整理结果'}</h3>
            {r.kind === 'meal' ? (
              <p className="small muted">
                按本次记录的分量合计{dish ? '，已归入同款餐食' : ''}。
                {dish ? '历史同款仍保留各次营养估算。' : ''}
              </p>
            ) : (
              <p>{r.analysis.summary}</p>
            )}
            {r.analysis.engine !== 'local' && (
              <p className="small muted">
                {r.analysis.modelRun
                  ? `${r.analysis.modelRun.model} · 提示词 ${r.analysis.modelRun.promptVersion}`
                  : '提示词版本未知'}
              </p>
            )}
            {r.analysis.memoryWarnings?.map((warning, i) => (
              <p key={i} className="small muted" role="status">
                {warning}
              </p>
            ))}
            {r.analysis.memoryReceipt?.length ? (
              <p className="small muted">
                分析时自动记住：{r.analysis.memoryReceipt.map((m) => m.text).join('；')}
              </p>
            ) : null}
            {r.analysis.copiedFrom && (
              <p className="small muted">
                这一餐复制自 {r.analysis.copiedFrom.label} 的同款记录，营养已按当前食材重新计算。
              </p>
            )}
            {r.analysis.macros && (
              <>
                <div className="macro-grid">
                  {(
                    [
                      ['kcal', '能量', 'kcal'],
                      ['protein', '蛋白质', 'g'],
                      ['carbs', '碳水', 'g'],
                      ['fat', '脂肪', 'g'],
                    ] as const
                  ).map(([k, title, unit]) => (
                    <div key={k}>
                      <span>{title}</span>
                      <strong>{range(r.analysis!.macros![k])}</strong>
                      <small>{unit}</small>
                    </div>
                  ))}
                </div>
                <p className="small muted">
                  {r.analysis.unmatched?.length
                    ? `旧估算尚缺 ${r.analysis.unmatched.join('、')}，点击“补全本餐估算”后一起计入。`
                    : `整餐食材已计入${r.analysis.estimatedFoods?.length ? `，其中 ${r.analysis.estimatedFoods.length} 项使用同类食物估算` : ''}。分量不确定时保留区间。`}
                </p>
              </>
            )}
            {r.kind === 'meal' ? (
              <MealCalculationDetails analysis={r.analysis} />
            ) : (
              <>
                {r.analysis.assumptions.length > 0 && (
                  <details open>
                    <summary>估算与理解的依据</summary>
                    <ul>
                      {r.analysis.assumptions.map((a) => (
                        <li key={a}>{a}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {r.analysis.ingredients?.map((i, n) => (
                  <MealIngredientLine key={n} item={i} />
                ))}
              </>
            )}
            {r.analysis.training && (
              <p className="training-session-label">
                {PART_NAMES[r.analysis.training.part]} ·{' '}
                {r.analysis.training.completion === 'completed'
                  ? '已完成'
                  : r.analysis.training.completion === 'planned'
                    ? '计划中'
                    : '完成状态待确认'}
              </p>
            )}
            {r.analysis.sets?.length ? (
              r.analysis.sets.some((s) => s.dropStage && s.round) ? (
                <>
                  <StrengthRows sets={r.analysis.sets} />
                  <details className="journal-tool">
                    <summary>查看逐组明细</summary>
                    <TrainingTable sets={r.analysis.sets} />
                  </details>
                </>
              ) : (
                <TrainingTable sets={r.analysis.sets} />
              )
            ) : null}
            {r.analysis.run && (
              <p>
                有氧（{CARDIO_ACTIVITY_LABELS[r.analysis.run.activity ?? 'running']}）{' '}
                {r.analysis.run.activity === 'swimming' && r.analysis.run.swimStroke
                  ? SWIM_STROKE_LABELS[r.analysis.run.swimStroke] + ' '
                  : ''}
                {r.analysis.run.activity === 'swimming'
                  ? r.analysis.run.km
                    ? `${Math.round(r.analysis.run.km * 1000)} 米`
                    : ''
                  : `${r.analysis.run.km ?? '距离未填'} km`}
                {r.analysis.run.minutes
                  ? `，${r.analysis.run.activity === 'swimming' ? '实际游动' : '用时'} ${r.analysis.run.minutes} 分钟`
                  : ''}
                {r.analysis.run.paceSecondsPerKm
                  ? `，配速 ${Math.floor(r.analysis.run.paceSecondsPerKm / 60)}分${String(r.analysis.run.paceSecondsPerKm % 60).padStart(2, '0')}秒/km`
                  : ''}
                {r.analysis.run.avgHeartRate ? `，平均心率 ${r.analysis.run.avgHeartRate}` : ''}
                {r.analysis.run.elapsedMinutes ? `；总时长 ${r.analysis.run.elapsedMinutes} 分钟` : ''}
                {r.analysis.run.activeKcal !== undefined
                  ? `；App 活动热量 ${r.analysis.run.activeKcal} kcal`
                  : ''}
                {r.analysis.run.totalKcal !== undefined
                  ? `；App 总热量 ${r.analysis.run.totalKcal} kcal`
                  : ''}
                {r.analysis.run.reportedKcal !== undefined
                  ? `；${r.analysis.run.calorieLabel || '热量'} ${r.analysis.run.reportedKcal} kcal（口径待核对）`
                  : ''}
                {r.analysis.run.steps !== undefined ? `；有氧 ${r.analysis.run.steps} 步` : ''}
                {r.analysis.run.cadence !== undefined ? `；平均步频 ${r.analysis.run.cadence} 步／分钟` : ''}
                {r.analysis.run.inclinePercent !== undefined
                  ? `；坡度 ${r.analysis.run.inclinePercent.toFixed(1)}%${r.analysis.run.inclineSource === 'assumed' ? '（按跑步机设置估算，可更正）' : ''}`
                  : ''}
                {r.analysis.run.activity !== 'swimming' && r.analysis.run.stepsIncluded === false
                  ? '；有氧步数未计入全天总数'
                  : ''}
                {r.analysis.run.sourceApp ? `；来源 ${r.analysis.run.sourceApp}` : ''}
              </p>
            )}
            {r.analysis.dailyActivity && (
              <p>
                步行：{r.analysis.dailyActivity.steps ?? '步数未报告'} 步 ·{' '}
                {r.analysis.dailyActivity.scope === 'nonTraining' ? '非训练步数' : '含训练的全部步数'} ·{' '}
                {r.analysis.dailyActivity.coverage === 'full'
                  ? '完整一天'
                  : `截至 ${r.analysis.dailyActivity.asOf || '记录时'}`}
                {r.analysis.dailyActivity.walkingKm !== undefined
                  ? ` · 非训练步行 ${r.analysis.dailyActivity.walkingKm} km`
                  : ''}
                {r.analysis.dailyActivity.sourceApp ? ` · ${r.analysis.dailyActivity.sourceApp}` : ''}
              </p>
            )}
          </section>
        )}
        {r.kind === 'meal' && !!r.analysis?.ingredients?.length && !editing && !editAnalysis && (
          <MealReview key={r.id + r.revision} record={r} run={run} />
        )}
        {previousMeal?.ingredients?.length ? (
          <section className="analysis-block" aria-label="上次食材估算">
            <details open>
              <summary>上次食材估算（补充前）</summary>
              <p className="small muted">
                最新补充尚未分析完成。以下保留补充前的估算，供你核对，不代表最新分析结果。
              </p>
              {previousMeal.macros && (
                <div className="macro-grid">
                  {(
                    [
                      ['kcal', '能量', 'kcal'],
                      ['protein', '蛋白质', 'g'],
                      ['carbs', '碳水', 'g'],
                      ['fat', '脂肪', 'g'],
                    ] as const
                  ).map(([k, title, unit]) => (
                    <div key={k}>
                      <span>{title}</span>
                      <strong>{range(previousMeal.macros![k])}</strong>
                      <small>{unit}</small>
                    </div>
                  ))}
                </div>
              )}
              <MealCalculationDetails analysis={previousMeal} />
            </details>
          </section>
        ) : null}
        {(r.kind === 'training' || r.kind === 'note') && !r.deleted && (
          <ActivityDataEditor record={r} run={run} busy={busy} />
        )}
        {(r.kind === 'meal' || !!r.analysis?.sets?.length) && (
          <section className="analysis-editor">
            <button className="text-button" onClick={() => setEditAnalysis(!editAnalysis)}>
              <Pencil size={14} />
              {editAnalysis ? '收起修改' : r.kind === 'meal' ? '补充 / 修正食材和分量' : '修正训练统计'}
            </button>
            {editAnalysis && (
              <>
                {r.kind === 'meal' ? (
                  <>
                    <MealIngredientEditor
                      items={ingredients}
                      onChange={setIngredients}
                      onPick={setFoodIndex}
                    />
                    <button
                      className="button secondary"
                      onClick={() => {
                        setIngredients([
                          ...ingredients,
                          {
                            name: '选择食材',
                            foodId: null,
                            grams: { low: 100, high: 150 },
                            assumption: '由你补充的估计分量',
                          },
                        ]);
                        setFoodIndex(ingredients.length);
                      }}
                    >
                      <Plus size={15} />
                      添加食材
                    </button>
                    {foodIndex !== null && (
                      <FoodPicker
                        run={run}
                        onPick={(f) => {
                          setIngredients(
                            ingredients.map((x, n) =>
                              n === foodIndex
                                ? {
                                    ...x,
                                    name: f.zh ?? f.description,
                                    foodId: f.id,
                                    nutrition: undefined,
                                    userCorrected: true,
                                  }
                                : x,
                            ),
                          );
                          setFoodIndex(null);
                        }}
                      />
                    )}
                  </>
                ) : (
                  <TrainingEditor sets={sets} onChange={setSets} session={session} onSession={setSession} />
                )}
                <button className="button primary save-analysis" onClick={saveAnalysis}>
                  保存并重新计算
                </button>
              </>
            )}
          </section>
        )}
        <DeviceRecord r={r} run={run} photos={photos} />
        {history && (
          <section>
            <h3>修改历史</h3>
            {history.length ? (
              history.map((h, i) => (
                <div className="history-item" key={i}>
                  <small>
                    {fmtDate(h.at, true)}　修订 {h.record.revision} · 发生于{' '}
                    {fmtDate(h.record.occurredAt, true)}
                  </small>
                  <p>{h.record.text}</p>
                  {h.record.analysis && (
                    <details>
                      <summary>查看当时的分析</summary>
                      <p>{h.record.analysis.summary}</p>
                      {h.record.analysis.ingredients?.map((v, i) => (
                        <p key={i}>
                          {v.name} · {v.grams.low}–{v.grams.high} g · 食用{' '}
                          {Math.round(100 * (v.consumedFraction?.low ?? 1))}%
                        </p>
                      ))}
                    </details>
                  )}
                </div>
              ))
            ) : (
              <p className="muted">尚无修改历史。</p>
            )}
          </section>
        )}
      </div>
      <footer className="modal-footer split">
        <div className="button-row">
          <button
            className="icon-button"
            title="修改原始记录"
            aria-label="修改原始记录"
            onClick={() => setEditing(true)}
          >
            <Pencil size={17} />
          </button>
          <button
            className="icon-button"
            title="撤销上次修改"
            aria-label="撤销上次修改"
            disabled={r.revision < 2}
            onClick={() => run('record:undo', { id: r.id }).catch(() => {})}
          >
            <Undo2 size={17} />
          </button>
          <button
            className="icon-button"
            title="修改历史"
            aria-label="修改历史"
            onClick={() =>
              run<typeof history>('record:history', { id: r.id })
                .then(setHistory)
                .catch(() => {})
            }
          >
            <History size={17} />
          </button>
          <button
            className="icon-button danger"
            title={r.deleted ? '恢复记录' : '移除记录'}
            aria-label={r.deleted ? '恢复记录' : '移除记录'}
            onClick={() =>
              run('record:update', { id: r.id, revision: r.revision, deleted: !r.deleted }).catch(() => {})
            }
          >
            <Trash2 size={17} />
          </button>
        </div>
        <div className="button-row">
          {r.kind === 'training' && onFeedback && (
            <button
              className="button secondary"
              disabled={busy || r.deleted}
              onClick={() => onFeedback(r.id)}
            >
              训练后反馈
            </button>
          )}
          <button
            className="button primary"
            disabled={r.deleted || r.kind === 'body'}
            onClick={() => analyzeCurrent()}
          >
            <Sparkles size={16} />
            {analysisState
              ? '加入队列重新分析'
              : r.kind === 'meal' && r.analysis?.unmatched?.length
                ? '补全本餐估算'
                : r.kind === 'training' ||
                    r.analysis?.run ||
                    r.analysis?.training?.durationMinutes ||
                    r.analysis?.dailyActivity
                  ? '重新提取活动数据'
                  : '分析这条记录'}
          </button>
        </div>
      </footer>
    </Modal>
  );
}
export function HistoryImport({ run, onClose }: { run: Run; onClose: () => void }) {
  const fmtDate = useDateFormat();
  const [text, setText] = useState(''),
    [preview, setPreview] = useState<{ text: string; occurredAt: string }[]>([]),
    [busy, setBusy] = useState(false);
  return (
    <Modal title="导入过去的训练笔记" onClose={onClose} wide>
      <div className="modal-body">
        <p className="muted">
          每次训练用一行完整日期分开，保留你原有的训练内容。未注明具体时间的训练记为当天 12:00（北京时间）。
        </p>
        <textarea
          aria-label="历史训练笔记"
          rows={12}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setPreview([]);
          }}
          placeholder={'2026-10-20\n卧推 60kg 3组×8次\n\n2026-10-22\n深蹲 80kg 3组×6次'}
        />
        {preview.length > 0 && (
          <div className="import-preview">
            <strong>将新增 {preview.length} 次训练</strong>
            {preview.map((p, i) => (
              <p key={i}>
                {fmtDate(p.occurredAt)}　{p.text.split('\n')[0]}
              </p>
            ))}
          </div>
        )}
      </div>
      <footer className="modal-footer">
        <button
          className="button secondary"
          onClick={() =>
            run<typeof preview>('record:importHistory', { text, preview: true })
              .then(setPreview)
              .catch(() => {})
          }
          disabled={!text}
        >
          预览拆分结果
        </button>
        <button
          className="button primary"
          disabled={!preview.length || busy}
          onClick={async () => {
            setBusy(true);
            try {
              await run('record:importHistory', { text });
              onClose();
            } catch {
            } finally {
              setBusy(false);
            }
          }}
        >
          确认导入 {preview.length || ''} 次训练
        </button>
      </footer>
    </Modal>
  );
}
