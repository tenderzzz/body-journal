import { useState } from 'react';
import type { ExerciseRules, HealthRecord, SetEntry, TrainingSession } from '../shared/types';
import {
  baselineLabel,
  groupedSets,
  normalizeSet,
  PART_NAMES,
  inferSession,
  EMPTY_RULES,
  EXERCISE_PART_NAMES,
  EXERCISE_PART_ORDER,
  exercisePart,
  exerciseLoadOverride,
  type ExerciseAlias,
} from '../shared/exercises';
import { exerciseNameKey, exerciseRuleName } from '../shared/exercise-names';
import { Modal } from './common';
type Run = <T = unknown>(action: string, payload?: unknown) => Promise<T>;
export function TrainingTable({ sets }: { sets: SetEntry[] }) {
  return (
    <div className="training-groups">
      {groupedSets(sets).map((group) => (
        <section key={group[0].exerciseId}>
          <h4>
            {group[0].exercise}
            {group.some((s) => s.classificationNeeded) && <small>归类待确认</small>}
          </h4>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>重量与口径</th>
                  <th>组 × 次</th>
                  <th>组别与补充</th>
                </tr>
              </thead>
              <tbody>
                {group.map((s, i) => (
                  <tr key={i}>
                    <td>
                      {s.loadBasis === 'bodyweight' ? '自重' : s.kg === null ? '重量未填' : `${s.kg} kg`}
                      <small className="table-sub">{baselineLabel(s)}</small>
                    </td>
                    <td>
                      {s.sets} × {s.reps}
                    </td>
                    <td>
                      {s.setType === 'warmup'
                        ? '热身组'
                        : s.setType === 'drop'
                          ? '递减组'
                          : s.setType === 'superset'
                            ? '超级组'
                            : '正式组'}
                      {s.round ? ` · 第${s.round}轮` : ''}
                      {s.dropStage ? ` · 第${s.dropStage}档` : ''}
                      {s.side
                        ? ` · ${s.side === 'each' ? '每侧' : s.side === 'left' ? '左侧' : s.side === 'right' ? '右侧' : '双侧'}`
                        : ''}
                      {s.rir !== undefined ? ` · RIR ${s.rir}` : ''}
                      {!s.confirmed && <small className="table-sub">口径或记号待确认</small>}
                      {s.notes && <small className="table-sub">{s.notes}</small>}
                      {s.pain && <small className="table-sub">{s.pain}</small>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}
export function TrainingEditor({
  sets,
  onChange,
  session,
  onSession,
}: {
  sets: SetEntry[];
  onChange: (sets: SetEntry[]) => void;
  session: TrainingSession;
  onSession: (s: TrainingSession) => void;
}) {
  const change = (index: number, patch: Partial<SetEntry>) =>
    onChange(sets.map((s, i) => (i === index ? { ...s, ...patch, basisSource: 'manual' } : s)));
  return (
    <>
      <div className="field-grid">
        <label className="field">
          训练部位
          <select
            value={session.part}
            onChange={(e) => onSession({ ...session, part: e.target.value as TrainingSession['part'] })}
          >
            {Object.entries(PART_NAMES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          完成状态
          <select
            value={session.completion}
            onChange={(e) =>
              onSession({ ...session, completion: e.target.value as TrainingSession['completion'] })
            }
          >
            <option value="completed">已完成</option>
            <option value="planned">计划中</option>
            <option value="unknown">待确认</option>
          </select>
        </label>
      </div>
      {sets.map((raw, i) => {
        const s = normalizeSet(raw);
        return (
          <div className="training-edit-row" key={i}>
            <strong>{s.exercise}</strong>
            <div className="field-grid three">
              {(['kg', 'sets', 'reps'] as const).map((k) => (
                <label className="field" key={k}>
                  {k === 'kg' ? '报告重量 kg（未知留空）' : k === 'sets' ? '组数' : '每组次数'}
                  <input
                    type="number"
                    value={raw[k] ?? ''}
                    onChange={(e) =>
                      change(i, { [k]: k === 'kg' && !e.target.value ? null : Number(e.target.value) })
                    }
                  />
                </label>
              ))}
            </div>
            <div className="field-grid">
              <label className="field">
                计重口径
                <select
                  value={raw.loadBasis}
                  onChange={(e) =>
                    change(i, { loadBasis: e.target.value as SetEntry['loadBasis'], basisSource: 'manual' })
                  }
                >
                  <option value="unknown">待确认</option>
                  <option value="total">报告总重</option>
                  <option value="per_hand">单只重量</option>
                  <option value="machine">器械标重</option>
                  <option value="bodyweight">自重</option>
                </select>
              </label>
              <label className="field">
                组别
                <select
                  value={raw.setType ?? 'work'}
                  onChange={(e) => change(i, { setType: e.target.value as SetEntry['setType'] })}
                >
                  <option value="work">正式组</option>
                  <option value="warmup">热身组</option>
                  <option value="drop">递减组</option>
                  <option value="superset">超级组</option>
                </select>
              </label>
              <label className="field">
                器械标识（例如器械A）
                <input
                  value={raw.equipmentId ?? ''}
                  onChange={(e) => change(i, { equipmentId: e.target.value || undefined })}
                />
              </label>
              <label className="field">
                RIR（未报告留空）
                <input
                  type="number"
                  value={raw.rir ?? ''}
                  onChange={(e) => change(i, { rir: e.target.value ? Number(e.target.value) : undefined })}
                />
              </label>
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={raw.confirmed}
                onChange={(e) => change(i, { confirmed: e.target.checked })}
              />
              该行组次与计重口径已确认
            </label>
          </div>
        );
      })}
    </>
  );
}
export function ExerciseOrganizer({
  records,
  run,
  onClose,
  busy = false,
  rules = EMPTY_RULES,
  aliases = [],
}: {
  records: Pick<HealthRecord, 'analysis'>[];
  run: Run;
  onClose: () => void;
  busy?: boolean;
  rules?: ExerciseRules;
  aliases?: ExerciseAlias[];
}) {
  const current = new Map(
    records
      .flatMap((r) => r.analysis?.sets ?? [])
      .map((s) => [s.originalExercise ?? s.exercise, normalizeSet(s, aliases, { rules })]),
  );
  const partRank = (name: string) => EXERCISE_PART_ORDER.indexOf(exercisePart(name));
  const [order] = useState(() =>
    [...current.entries()]
      .sort(
        (a, b) =>
          Number(!!b[1].classificationNeeded) - Number(!!a[1].classificationNeeded) ||
          partRank(a[1].exercise) - partRank(b[1].exercise) ||
          a[1].exercise.localeCompare(b[1].exercise, 'zh-CN'),
      )
      .map(([raw]) => raw),
  );
  const items = [...order, ...[...current.keys()].filter((raw) => !order.includes(raw))]
    .filter((raw) => current.has(raw))
    .map((raw) => [raw, current.get(raw)!] as const);
  const [names, setNames] = useState<Record<string, string>>({}),
    [saving, setSaving] = useState(false),
    [saved, setSaved] = useState<Record<string, { name: string }>>({}),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [ruleBusy, setRuleBusy] = useState('');
  const [view, setView] = useState<'pending' | 'all'>('pending'),
    [search, setSearch] = useState('');
  const suggestions = [
    ...new Set([
      ...items.map(([, s]) => s.exercise),
      '杠铃平板卧推',
      '上斜哑铃卧推',
      '俯身哑铃反向飞鸟',
      '器械反向飞鸟',
      '杠铃反向飞鸟',
      '哑铃飞鸟',
      '哑铃肩推',
      '史密斯深蹲',
      '杠铃深蹲',
      '坐姿划船',
      '腿屈伸',
      '俯卧腿弯举',
    ]),
  ];
  const pending = items.flatMap(([raw, s]) => {
    const draft = names[raw],
      baseline = saved[raw]?.name ?? s.exercise;
    return draft !== undefined &&
      (draft.trim() !== baseline || (!s.exerciseManuallyClassified && s.classificationNeeded && !saved[raw]))
      ? [{ raw, name: draft.trim() }]
      : [];
  });
  const needsReview = (raw: string, s: SetEntry) =>
    !!s.classificationNeeded && !s.exerciseManuallyClassified && !saved[raw];
  const reviewCount = items.filter(([raw, s]) => needsReview(raw, s)).length,
    query = exerciseNameKey(search).toLocaleLowerCase();
  const visible = items.filter(
    ([raw, s]) =>
      (view === 'all' || needsReview(raw, s)) &&
      (!query ||
        exerciseNameKey(raw + ' ' + s.exercise)
          .toLocaleLowerCase()
          .includes(query)),
  );
  const save = async (changes: { raw: string; name: string }[], close = false) => {
    if (saving || busy) return;
    if (changes.some((c) => !c.name)) {
      setError('请先填写动作名称，再保存。');
      return;
    }
    if (!changes.length) {
      if (close) onClose();
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const result = await run<{ updatedRecords: number; changedAliases: number }>(
        'exercise:reclassifyMany',
        { changes },
      );
      setSaved((previous) => ({
        ...previous,
        ...Object.fromEntries(changes.map((c) => [c.raw, { name: c.name }])),
      }));
      setNames((previous) => ({ ...previous, ...Object.fromEntries(changes.map((c) => [c.raw, c.name])) }));
      setNotice(`已保存 ${changes.length} 项归类，更新 ${result.updatedRecords} 条记录。`);
      if (close) onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '归类未保存，请重试。');
    } finally {
      setSaving(false);
    }
  };
  const saveRules = async (next: ExerciseRules, key: string) => {
    if (ruleBusy || busy) return;
    setRuleBusy(key);
    setError('');
    setNotice('');
    try {
      const result = await run<{ updatedRecords: number }>('exercise:rules', next);
      setNotice(`规则已保存，更新 ${result.updatedRecords} 条记录。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '规则未保存，请重试。');
    } finally {
      setRuleBusy('');
    }
  };
  const isArchived = (name: string) =>
    rules.archived.some((raw) => exerciseRuleName(raw) === exerciseRuleName(name));
  const toggleArchive = (name: string) =>
    saveRules(
      {
        ...rules,
        archived: isArchived(name)
          ? rules.archived.filter((x) => exerciseRuleName(x) !== exerciseRuleName(name))
          : [...rules.archived, name],
      },
      `archive:${name}`,
    );
  const setBasis = (name: string, value: string) => {
    const overrides = Object.fromEntries(
      Object.entries(rules.overrides).filter(([raw]) => exerciseRuleName(raw) !== exerciseRuleName(name)),
    );
    if (value !== 'auto') overrides[name] = value as SetEntry['loadBasis'];
    saveRules({ ...rules, overrides }, `basis:${name}`);
  };
  const removeAlias = async (raw: string) => {
    if (ruleBusy || busy) return;
    setRuleBusy(`alias:${raw}`);
    setError('');
    setNotice('');
    try {
      const result = await run<{ updatedRecords: number }>('exercise:deleteAlias', { raw });
      setNames((previous) => {
        const next = { ...previous };
        delete next[raw];
        return next;
      });
      setSaved((previous) => {
        const next = { ...previous };
        delete next[raw];
        return next;
      });
      setNotice(`已删除“${raw}”的手动归类，按自动规则重新归类 ${result.updatedRecords} 条记录。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '归类未删除，请重试。');
    } finally {
      setRuleBusy('');
    }
  };
  return (
    <Modal
      title="整理动作名称"
      onClose={() => {
        if (!saving) onClose();
      }}
      wide
    >
      <div className="modal-body">
        <p className="muted small">常见叫法会自动合并，只需处理待确认的动作。计重口径与归档可按需展开。</p>
        <div className="exercise-organizer-toolbar">
          <div className="filter-tabs" role="group" aria-label="动作显示范围">
            <button
              className={view === 'pending' ? 'selected' : ''}
              aria-pressed={view === 'pending'}
              onClick={() => {
                setView('pending');
                setSearch('');
              }}
            >
              待确认 ({reviewCount})
            </button>
            <button
              className={view === 'all' ? 'selected' : ''}
              aria-pressed={view === 'all'}
              onClick={() => setView('all')}
            >
              全部动作 ({items.length})
            </button>
          </div>
          <label className="field">
            搜索动作
            <input
              aria-label="搜索动作"
              value={search}
              placeholder="动作名或原始叫法"
              onChange={(e) => {
                setSearch(e.target.value);
                if (e.target.value.trim()) setView('all');
              }}
            />
          </label>
        </div>
        {busy && (
          <p className="classification-busy" role="status">
            AI 分析进行中，可以先修改名称，分析结束后即可保存。
          </p>
        )}
        <datalist id="exercise-names">
          {suggestions.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
        {!visible.length && (
          <p className="exercise-organizer-empty">
            {query
              ? '没有找到这个动作。'
              : view === 'pending'
                ? '常见叫法已自动合并，目前没有待确认动作。'
                : '还没有已记录的动作。'}
          </p>
        )}
        {visible.map(([raw, s]) => {
          const name = names[raw] ?? saved[raw]?.name ?? s.exercise,
            isSaved =
              saved[raw]?.name === name.trim() ||
              (s.exerciseManuallyClassified && s.exercise === name.trim());
          const automatic = !s.classificationNeeded && !isSaved && name.trim() === s.exercise,
            empty = names[raw] !== undefined && !name.trim(),
            archived = isArchived(s.exercise),
            override = exerciseLoadOverride(s.exercise, rules, raw),
            hasAlias = aliases.some((a) => a.raw === raw);
          return (
            <div className="exercise-alias-row" key={raw}>
              <div>
                <strong>{raw}</strong>
                <small>
                  {EXERCISE_PART_NAMES[exercisePart(s.exercise)]} · {baselineLabel(s)}
                </small>
                {needsReview(raw, s) && <small>需要确认实际动作</small>}
                {automatic && raw !== s.exercise && (
                  <small className="classification-saved">自动归为 {s.exercise}</small>
                )}
                {isSaved && <small className="classification-saved">已保存为 {name.trim()}</small>}
                {archived && <small className="classification-saved">已归档，不参与统计</small>}
              </div>
              <label className="field">
                归为
                <input
                  list="exercise-names"
                  aria-label={`归类 ${raw}`}
                  aria-invalid={empty}
                  value={name}
                  disabled={saving}
                  onChange={(e) => {
                    setNames({ ...names, [raw]: e.target.value });
                    setError('');
                    setNotice('');
                  }}
                />
                {empty && <small className="classification-error">名称不能为空</small>}
              </label>
              <button
                className="button secondary"
                disabled={saving || busy || !name.trim() || !!isSaved || automatic}
                onClick={() => save([{ raw, name: name.trim() }])}
              >
                {saving ? '保存中' : isSaved ? '已保存' : automatic ? '已识别' : '保存此项'}
              </button>
              <details className="exercise-more">
                <summary>计重与归档</summary>
                <div className="exercise-more-controls">
                  <label className="field">
                    计重口径
                    <select
                      aria-label={`计重口径 ${s.exercise}`}
                      value={override ?? 'auto'}
                      disabled={!!ruleBusy || busy}
                      onChange={(e) => setBasis(s.exercise, e.target.value)}
                    >
                      <option value="auto">自动（按动作类型）</option>
                      <option value="per_hand">单只重量</option>
                      <option value="total">报告总重</option>
                      <option value="machine">器械标重</option>
                      <option value="bodyweight">自重</option>
                      <option value="unknown">待确认</option>
                    </select>
                  </label>
                  <button
                    className="button secondary"
                    disabled={!!ruleBusy || busy}
                    onClick={() => toggleArchive(s.exercise)}
                  >
                    {archived ? '取消归档' : '归档'}
                  </button>
                  {hasAlias && (
                    <button
                      className="button secondary"
                      disabled={!!ruleBusy || busy}
                      onClick={() => removeAlias(raw)}
                    >
                      删除归类
                    </button>
                  )}
                </div>
              </details>
            </div>
          );
        })}
      </div>
      <footer className="modal-footer classification-footer">
        <div className="classification-feedback">
          {error && (
            <p className="classification-error" role="alert">
              {error}
            </p>
          )}
          <p role="status">
            {pending.length ? `${pending.length} 项修改尚未保存。` : notice || '已识别的动作无需逐项保存。'}
          </p>
        </div>
        <div className="button-row">
          <button className="button secondary" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button
            className="button primary"
            disabled={saving || busy || pending.some((c) => !c.name)}
            onClick={() => save(pending, true)}
          >
            {saving ? '正在保存' : pending.length ? '保存全部并关闭' : '完成'}
          </button>
        </div>
      </footer>
    </Modal>
  );
}
