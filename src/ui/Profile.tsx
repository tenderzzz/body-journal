import { DeviceSettings } from './DeviceSync';
import { BackupRestoreModal, BackupSaveModal, StorageCleanupSection } from './BackupAndStorage';
import { MemoryAudit } from './MemoryAudit';
import { CoachEditor } from './CoachEditor';
import { EvaluationPanel } from './Evaluation';
import { useEffect, useContext, useState } from 'react';
import { Plus, Pencil, Undo2, Archive, Check, CalendarDays, Lightbulb, Leaf, Utensils } from 'lucide-react';
import type {
  FoodCandidate,
  Memory,
  Settings,
  Snapshot,
  CommonDish,
  DayMigrationReport,
} from '../shared/types';
import { GEMINI_FREE_MODELS } from '../shared/types';
import { validMemory } from '../shared/stats';
import { Modal, TimeZoneContext, inputInstant, localInput, useDateFormat, range } from './common';
import { foodServingLabel, foodCandidatePreset, FOOD_UNIT_NAMES } from '../shared/food';
import { FoodEditor } from './FoodEditor';
import { MealIngredientLine } from './MealIngredients';
import { organizeDishFoods } from '../shared/dish-foods';
export { FoodEditor } from './FoodEditor';
type Run = <T = unknown>(action: string, payload?: unknown) => Promise<T>;
export function MemoryEditor({
  value,
  run,
  onClose,
  onSource,
}: {
  value: Partial<Memory>;
  run: Run;
  onClose: () => void;
  onSource?: (id: string) => void;
}) {
  const zone = useContext(TimeZoneContext);
  const [kind, setKind] = useState<Memory['kind']>(value.kind ?? 'fact'),
    [text, setText] = useState(value.text ?? ''),
    [start, setStart] = useState(localInput(value.startsAt ? new Date(value.startsAt) : new Date(), zone)),
    [end, setEnd] = useState(value.expiresAt ? localInput(new Date(value.expiresAt), zone) : ''),
    [topicKey, setTopicKey] = useState(value.topicKey ?? '');
  const save = async () => {
    try {
      await run('memory:save', {
        id: value.id,
        memory: {
          kind,
          text,
          ...(topicKey.trim() ? { topicKey: topicKey.trim() } : {}),
          startsAt: inputInstant(start, zone),
          expiresAt: end ? inputInstant(end, zone) : null,
          sourceIds: value.sourceIds ?? [],
          sourceMessageIds: value.sourceMessageIds ?? [],
          active: true,
          confirmed: true,
        },
      });
      onClose();
    } catch {}
  };
  return (
    <Modal title={value.id ? '编辑这条记忆' : '记到我的档案'} onClose={onClose}>
      <div className="modal-body">
        <label className="field">
          这是什么信息
          <select value={kind} onChange={(e) => setKind(e.target.value as Memory['kind'])}>
            <option value="fact">长期事实或偏好</option>
            <option value="habit">长期习惯与训练参照</option>
            <option value="state">一段时间内的状态</option>
            <option value="hypothesis">待验证的判断</option>
          </select>
        </label>
        <label className="field">
          主题（可选，稳定键）
          <input
            list="memory-topic-options"
            value={topicKey}
            onChange={(e) => setTopicKey(e.target.value)}
            placeholder="例如 eating.environment"
          />
          <datalist id="memory-topic-options">
            {[
              'eating.environment',
              'eating.estimation',
              'recording.burden',
              'recording.conventions',
              'communication.language',
              'communication.training_format',
              'training.split',
              'health.constraint',
            ].map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </label>
        <label className="field">
          内容
          <textarea
            aria-label="内容"
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="例如：目前一周可以训练三次，周末更灵活。"
          />
        </label>
        <div className="field-grid">
          <label className="field">
            从什么时候开始
            <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="field">
            到什么时候结束（可选）
            <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
        {value.id && <MemoryAudit memory={value as Memory} run={run} />}{' '}
        {value.sourceMessageIds?.map((id) => (
          <button className="text-button" key={id} onClick={() => onSource?.(`message:${id}`)}>
            查看对话原话
          </button>
        ))}
        <p className="small muted">你可以随时修改或停用。待验证的判断会保留标记，不会当作已确认事实。</p>
      </div>
      <footer className="modal-footer">
        <button className="button secondary" onClick={onClose}>
          取消
        </button>
        <button className="button primary" disabled={!text.trim() || !start} onClick={save}>
          确认保存
        </button>
      </footer>
    </Modal>
  );
}

const FACT_DOMAIN_ORDER = ['eating', 'recording', 'communication', 'training', 'health', 'other'];
const FACT_DOMAIN_LABELS: Record<string, string> = {
  eating: '饮食与环境',
  recording: '记录习惯与记法',
  communication: '沟通偏好',
  training: '训练规则',
  health: '健康限制',
  other: '其他长期信息',
};
const factDomain = (m: Memory) => m.topicKey?.split('.')[0] ?? 'other';
function candidateToFood(c: FoodCandidate): Partial<Memory> {
  return { sourceIds: c.recordIds ?? [], food: foodCandidatePreset(c) };
}
function CommonDishEditor({ dish, run, onClose }: { dish: CommonDish; run: Run; onClose: () => void }) {
  const [name, setName] = useState(dish.name),
    [brand, setBrand] = useState(dish.brand ?? ''),
    [aliases, setAliases] = useState(dish.aliases.filter((item) => item !== dish.name).join('\n')),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(false);
  const save = async () => {
    if (!name.trim()) return;
    setSaving(true);
    setError('');
    try {
      const trimmed = name.trim();
      const nextAliases = [
        ...new Set([
          ...aliases
            .split('\n')
            .map((item) => item.trim())
            .filter(Boolean),
          ...(dish.name && dish.name !== trimmed ? [dish.name] : []),
        ]),
      ];
      await run('dish:save', {
        id: dish.id,
        active: dish.active,
        name: trimmed,
        brand: brand.trim(),
        aliases: nextAliases,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '没有保存，请重试。');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title="编辑常吃餐食" onClose={onClose}>
      <div className="modal-body">
        <label className="field">
          餐食名称
          <input aria-label="餐食名称" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          品牌 / 商家（可选）
          <input
            aria-label="餐食品牌"
            value={brand}
            maxLength={100}
            onChange={(e) => setBrand(e.target.value)}
            placeholder="例如：品牌、店名或食堂档口"
          />
        </label>
        <label className="field">
          其他称呼（每行一个）
          <textarea
            aria-label="餐食其他称呼"
            rows={4}
            value={aliases}
            onChange={(e) => setAliases(e.target.value)}
          />
        </label>
        <p className="small muted">名称和品牌用于识别同款；品牌可以留空或清除，每次营养仍按当餐记录保留。</p>
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="modal-footer">
        <button className="button secondary" onClick={onClose}>
          取消
        </button>
        <button className="button primary" disabled={!name.trim() || saving} onClick={save}>
          {saving ? '保存中' : '保存餐食信息'}
        </button>
      </footer>
    </Modal>
  );
}

function FoodMemoryRow({
  memory: m,
  run,
  onEdit,
  onSource,
}: {
  memory: Memory;
  run: Run;
  onEdit: (memory: Memory) => void;
  onSource: (id: string) => void;
}) {
  const f = m.food!;
  return (
    <div className={`memory-row ${!validMemory(m) ? 'inactive' : ''}`} key={m.id}>
      <div className="memory-copy">
        <p>
          <strong>{f.name}</strong>
          {f.brand ? `（${f.brand}）` : ''}
        </p>
        <div className="memory-meta">
          <span>每份 {foodServingLabel(f)}</span>
          <span>能量 {f.perServing.kcal} kcal</span>
          <span>蛋白质 {f.perServing.protein}g</span>
          <span>碳水 {f.perServing.carbs}g</span>
          <span>脂肪 {f.perServing.fat}g</span>
          {!m.active && <span>已停用</span>}
          {!m.confirmed && <span className="status needs_info">待确认</span>}
          {f.note && <span>{f.note}</span>}
          {m.sourceMessageIds?.map((id) => (
            <button className="text-button" key={id} onClick={() => onSource(`message:${id}`)}>
              查看对话原话
            </button>
          ))}
        </div>
      </div>
      <div className="button-row">
        <button className="icon-button" aria-label="编辑常用食物" title="编辑" onClick={() => onEdit(m)}>
          <Pencil size={15} />
        </button>
        <button
          className="icon-button"
          aria-label="撤销记忆修改"
          title="撤销修改"
          onClick={() => run('memory:undo', { id: m.id }).catch(() => {})}
        >
          <Undo2 size={15} />
        </button>
        <button
          className="icon-button"
          aria-label={m.active ? '停用常用食物' : '启用常用食物'}
          title={m.active ? '停用' : '启用'}
          onClick={() =>
            run('memory:save', { id: m.id, memory: { ...m, active: !m.active } }).catch(() => {})
          }
        >
          <Archive size={15} />
        </button>
      </div>
    </div>
  );
}
export function Profile({
  snapshot,
  run,
  onEdit,
  onSource,
}: {
  snapshot: Snapshot;
  run: Run;
  onEdit: (m: Partial<Memory>) => void;
  onSource: (id: string) => void;
}) {
  const fmtDate = useDateFormat();
  const [goals, setGoals] = useState(snapshot.settings.goals),
    [showArchived, setShowArchived] = useState(false),
    [foodEdit, setFoodEdit] = useState<Partial<Memory> | null>(null),
    [showAllHabit, setShowAllHabit] = useState(false),
    [tidyNotice, setTidyNotice] = useState(''),
    [dishEdit, setDishEdit] = useState<CommonDish | null>(null);
  useEffect(() => {
    setGoals(snapshot.settings.goals);
  }, [JSON.stringify(snapshot.settings.goals)]);
  const commonDishes = snapshot.commonDishes ?? [],
    visibleDishes = commonDishes.filter((d) => showArchived || d.active);
  const { nested, standalone } = organizeDishFoods(
      visibleDishes,
      snapshot.memories.filter((m) => showArchived || validMemory(m)),
    ),
    standaloneFoods = standalone;
  const renderMemoryRow = (m: Memory) => (
    <div className={`memory-row ${!validMemory(m) ? 'inactive' : ''}`} key={m.id}>
      <div className="memory-copy">
        <p>{m.text}</p>
        <div className="memory-meta">
          {m.autoKey && (
            <span className="status ready">
              {m.autoManaged === false
                ? '已手动管理'
                : m.autoCategory === 'preference'
                  ? '自动记住的偏好'
                  : '随记录自动更新'}
            </span>
          )}
          {!m.confirmed && m.kind !== 'habit' && <span className="status needs_info">待确认</span>}
          {m.topicKey && <span className="status ready">{m.topicKey}</span>}
          {m.stale && <span className="status needs_info">依据已修改</span>}
          {!m.active && <span>已停用</span>}
          {m.expiresAt && <span>适用至 {fmtDate(m.expiresAt)}</span>}
          {m.kind === 'state' && validMemory(m) && m.expiresAt && (
            <span>还剩 {Math.max(0, Math.ceil((Date.parse(m.expiresAt) - Date.now()) / 86400000))} 天</span>
          )}
          {m.sourceMessageIds?.map((id) => (
            <button className="text-button" key={id} onClick={() => onSource(`message:${id}`)}>
              查看对话原话
            </button>
          ))}
          {m.sourceIds.map((id) => (
            <button className="text-button" key={id} onClick={() => onSource(id)}>
              依据 {m.sourceIds.indexOf(id) + 1}
            </button>
          ))}
        </div>
        <MemoryAudit memory={m} run={run} />
      </div>
      <div className="button-row">
        <button className="icon-button" aria-label="编辑记忆" title="编辑或确认" onClick={() => onEdit(m)}>
          <Pencil size={15} />
        </button>
        <button
          className="icon-button"
          aria-label="撤销记忆修改"
          title="撤销修改"
          onClick={() => run('memory:undo', { id: m.id }).catch(() => {})}
        >
          <Undo2 size={15} />
        </button>
        {m.kind === 'state' && (
          <button
            className="text-button"
            onClick={() =>
              run('memory:save', {
                id: m.id,
                memory: { ...m, active: true, expiresAt: new Date(Date.now() + 7 * 86400000).toISOString() },
              }).catch(() => {})
            }
          >
            续期 7 天
          </button>
        )}
        <button
          className="icon-button"
          aria-label={m.active ? '停用记忆' : '启用记忆'}
          title={m.active ? '停用' : '启用'}
          onClick={() =>
            run('memory:save', { id: m.id, memory: { ...m, active: !m.active } }).catch(() => {})
          }
        >
          <Archive size={15} />
        </button>
      </div>
    </div>
  );
  return (
    <div className="page-scroll profile-page">
      <div className="page-heading">
        <div>
          <h1>我的档案</h1>
        </div>
        <div className="button-row">
          <button
            className="button secondary"
            onClick={async () => {
              if (
                !confirm(
                  '整理记忆会先自动完整备份，然后删除失效的自动训练参照、过期或失效的状态/判断，停用与常用食物重复的标签，并合并完全重复的记忆。继续？',
                )
              )
                return;
              try {
                const r = await run<{ removed: number; deactivated: number; merged: number }>('memory:tidy');
                setTidyNotice(
                  `已整理：删除 ${r.removed} 条失效记忆，停用 ${r.deactivated} 条重复项，合并 ${r.merged} 条。`,
                );
              } catch (e) {
                setTidyNotice(e instanceof Error ? e.message : '整理没有完成，请重试。');
              }
            }}
          >
            整理记忆
          </button>
          <button className="button secondary" onClick={() => onEdit({})}>
            <Plus size={16} />
            添加记忆
          </button>
        </div>
      </div>
      {tidyNotice && (
        <p className="small muted" role="status">
          {tidyNotice}
        </p>
      )}
      <section className="goal-panel">
        <div className="section-title">
          <Leaf size={19} />
          <h2>当前想靠近的状态</h2>
        </div>
        <p className="small muted">
          在这里描述长期方向。每日能量目标的维持、减脂、增肌模式与生效记录在“能量”页设置；这里手动修改热量或蛋白质，会从今天生效。
        </p>
        <label className="field">
          <textarea
            aria-label="当前目标"
            rows={2}
            value={goals.goal}
            onChange={(e) => setGoals({ ...goals, goal: e.target.value })}
          />
        </label>
        <div className="field-grid three">
          <label className="field">
            能量目标（kcal / 日，可选）
            <input
              type="number"
              value={goals.kcal ?? ''}
              onChange={(e) => setGoals({ ...goals, kcal: e.target.value ? Number(e.target.value) : null })}
              placeholder="暂不设定"
            />
          </label>
          <label className="field">
            蛋白质目标（g / 日，可选）
            <input
              type="number"
              value={goals.protein ?? ''}
              onChange={(e) =>
                setGoals({ ...goals, protein: e.target.value ? Number(e.target.value) : null })
              }
              placeholder="暂不设定"
            />
          </label>
          <label className="field">
            训练安排
            <input
              value={goals.training}
              onChange={(e) => setGoals({ ...goals, training: e.target.value })}
              placeholder="例如：每周三次力量训练"
            />
          </label>
        </div>
        <div className="button-row">
          <button
            className="button primary small-button"
            onClick={() => run('settings:save', { ...snapshot.settings, goals }).catch(() => {})}
          >
            <Check size={15} />
            保存目标
          </button>
          <span className="small muted">建议不会自动改写你的目标。</span>
        </div>
      </section>
      {snapshot.coachProfile && <CoachEditor profile={snapshot.coachProfile} run={run} />}
      <section className="memory-section" aria-label="常吃餐食">
        <div className="section-title">
          <Utensils size={18} />
          <h2>常吃餐食</h2>
          <span>{commonDishes.filter((d) => showArchived || d.active).length}</span>
        </div>
        <p className="muted small">
          同款餐食和食材放在一起；换一种说法、补充分量或少量错字，也会尽量识别。每次营养仍以当餐记录为准。
        </p>
        {visibleDishes.map((d) => (
          <article
            className={`common-dish-card memory-row ${!d.active ? 'inactive' : ''}`}
            key={d.id}
            aria-label={d.name}
          >
            <div className="common-dish-heading">
              <div className="memory-copy">
                <p className="common-dish-name">
                  <strong>{d.name}</strong>
                  {d.brand && (
                    <span className="dish-brand" aria-label="餐食品牌">
                      {d.brand}
                    </span>
                  )}
                </p>
                <div className="memory-meta">
                  <span>
                    出现 {d.recordIds.length} 餐 / {d.days} 天
                  </span>
                  <span>{d.auto ? '重复记录自动归档' : '同款餐食'}</span>
                  {!d.active && <span>已停用</span>}
                </div>
                {d.macros && (
                  <p className="small muted">
                    最近一餐估算：{range(d.macros.kcal)} kcal · 蛋白质 {range(d.macros.protein, 1)}g
                  </p>
                )}
              </div>
              <div className="button-row">
                <button className="text-button" onClick={() => onSource(d.latestRecordId)}>
                  查看最近记录
                </button>
                <button
                  className="icon-button"
                  aria-label="编辑常吃餐食"
                  title="编辑名称、品牌和其他称呼"
                  onClick={() => setDishEdit(d)}
                >
                  <Pencil size={15} />
                </button>
                <button
                  className="icon-button"
                  aria-label={d.active ? '停用常吃餐食' : '启用常吃餐食'}
                  title={d.active ? '停用' : '启用'}
                  onClick={() => run('dish:save', { id: d.id, active: !d.active }).catch(() => {})}
                >
                  <Archive size={15} />
                </button>
              </div>
            </div>
            <details className="common-dish-details">
              <summary>食材、分量与食物资料（{d.template.length}项食材）</summary>
              <div className="common-dish-ingredients" aria-label="餐食的食材信息">
                <p className="small-label">最近一餐的食材与分量</p>
                {d.template.map((item, i) => (
                  <MealIngredientLine key={i} item={item} />
                ))}
              </div>
              {!!nested.get(d.id)?.length && (
                <details className="dish-food-labels">
                  <summary>已保存的食物资料（{nested.get(d.id)!.length}项）</summary>
                  {nested.get(d.id)!.map((m) => (
                    <FoodMemoryRow key={m.id} memory={m} run={run} onEdit={setFoodEdit} onSource={onSource} />
                  ))}
                </details>
              )}
            </details>
            {d.aliases.filter((name) => name !== d.name).length > 0 && (
              <details>
                <summary className="small">其他名称</summary>
                <p className="small muted">{d.aliases.filter((name) => name !== d.name).join('、')}</p>
              </details>
            )}
          </article>
        ))}
        {!commonDishes.some((d) => showArchived || d.active) && (
          <p className="empty-inline">同款餐食在不同日期重复记录后，会自动出现在这里。</p>
        )}
      </section>
      <section className="memory-section" aria-label="常用食物与补剂">
        <div className="section-title">
          <Utensils size={18} />
          <h2>常用食物与补剂</h2>
          <span>{standaloneFoods.length}</span>
        </div>
        <p className="muted small">
          独立使用的食物与补剂放在这里；属于常吃餐食的食材资料显示在对应餐食下。已保存的营养资料继续用于后续计算。
        </p>
        {snapshot.foodCandidates && snapshot.foodCandidates.length > 0 && (
          <div role="status">
            <p className="small muted">发现反复记录的独立食物（确认后才会保存，不会自动加入）：</p>
            {snapshot.foodCandidates.map((c) => (
              <div className="memory-row" key={c.name}>
                <div className="memory-copy">
                  <p>
                    <strong>{c.name}</strong>
                  </p>
                  <div className="memory-meta">
                    <span>
                      出现 {c.meals} 餐 / {c.days} 天
                    </span>
                    <span>
                      最近分量 {c.latestAmount.low}
                      {c.latestAmount.high !== c.latestAmount.low ? `–${c.latestAmount.high}` : ''}{' '}
                      {FOOD_UNIT_NAMES[c.latestAmount.unit]}
                    </span>
                    <span>
                      {c.source === 'label'
                        ? '营养来自包装标签'
                        : c.source === 'catalog'
                          ? '营养来自食材库'
                          : '营养来自模型估算，建议核对包装'}
                    </span>
                  </div>
                </div>
                <div className="button-row">
                  <button className="button secondary" onClick={() => setFoodEdit(candidateToFood(c))}>
                    加入常用食物
                  </button>
                  <button
                    className="text-button"
                    onClick={() => run('food:candidateIgnore', { name: c.name }).catch(() => {})}
                  >
                    忽略
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {standaloneFoods.map((m) => (
          <FoodMemoryRow key={m.id} memory={m} run={run} onEdit={setFoodEdit} onSource={onSource} />
        ))}
        <button className="button secondary" onClick={() => setFoodEdit({})}>
          <Plus size={16} />
          添加常用食物
        </button>
      </section>
      {(['fact', 'habit', 'state', 'hypothesis'] as const).map((kind) => {
        const allItems = snapshot.memories.filter(
            (m) =>
              m.kind === kind &&
              (showArchived || validMemory(m)) &&
              !(
                m.autoCategory === 'meal' &&
                commonDishes.some(
                  (d) =>
                    d.active && m.sourceIds.length > 0 && m.sourceIds.every((id) => d.recordIds.includes(id)),
                )
              ),
          ),
          items = kind === 'habit' && !showAllHabit ? allItems.slice(0, 8) : allItems;
        const Icon = kind === 'fact' ? Leaf : kind === 'state' ? CalendarDays : Lightbulb;
        return (
          <section className="memory-section" key={kind}>
            <div className="section-title">
              <Icon size={18} />
              <h2>
                {kind === 'fact'
                  ? '长期信息'
                  : kind === 'habit'
                    ? '训练参照与常吃餐食'
                    : kind === 'state'
                      ? '最近的状态'
                      : '待验证的判断'}
              </h2>
              <span>{allItems.length}</span>
            </div>
            <p className="muted small">
              {kind === 'fact'
                ? '明确说过的现实条件与偏好会自动保存；可以修改或停用。'
                : kind === 'habit'
                  ? '训练重量、组次随记录更新；同一餐食在至少两天出现后自动记住。仅作参照，不是固定目标。'
                  : kind === 'state'
                    ? '只在适用的时间内参与回答。'
                    : '保留线索，等待更多记录支持。'}
            </p>
            {items.length ? (
              kind === 'fact' ? (
                (() => {
                  const ordered = [...items].sort(
                    (a, b) =>
                      FACT_DOMAIN_ORDER.indexOf(factDomain(a)) - FACT_DOMAIN_ORDER.indexOf(factDomain(b)),
                  );
                  return (
                    <>
                      {FACT_DOMAIN_ORDER.map((domain) => {
                        const group = ordered.filter((m) => factDomain(m) === domain);
                        return group.length ? (
                          <div key={domain}>
                            <div className="small-label">{FACT_DOMAIN_LABELS[domain]}</div>
                            {group.map((m) => renderMemoryRow(m))}
                          </div>
                        ) : null;
                      })}
                    </>
                  );
                })()
              ) : (
                items.map((m) => renderMemoryRow(m))
              )
            ) : (
              <p className="empty-inline">
                {kind === 'habit'
                  ? '保存明确的训练组次或分析重复餐食后，会自动出现在这里。'
                  : '这里还没有适用的记忆。记录明确偏好或分析随手记后，会自动更新。'}
              </p>
            )}
            {kind === 'habit' && allItems.length > 8 && (
              <button className="text-button" onClick={() => setShowAllHabit(!showAllHabit)}>
                {showAllHabit ? '收起训练参照' : `展开全部 ${allItems.length} 条训练参照`}
              </button>
            )}
          </section>
        );
      })}
      <label className="check muted">
        <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
        显示过期、停用和依据已变化的记忆
      </label>
      {foodEdit && <FoodEditor value={foodEdit} run={run} onClose={() => setFoodEdit(null)} />}{' '}
      {dishEdit && <CommonDishEditor dish={dishEdit} run={run} onClose={() => setDishEdit(null)} />}
    </div>
  );
}
export function SettingsPage({
  snapshot,
  run,
  onSource,
}: {
  snapshot: Snapshot;
  run: Run;
  onSource: (id: string) => void;
}) {
  const fmtDate = useDateFormat();
  const [report, setReport] = useState<DayMigrationReport | undefined>(snapshot.migration);
  const [s, setS] = useState(snapshot.settings),
    [key, setKey] = useState(''),
    [waiting, setWaiting] = useState(false),
    [test, setTest] = useState(''),
    [saved, setSaved] = useState(false),
    [backupModal, setBackupModal] = useState(false),
    [restorePicked, setRestorePicked] = useState<{ ticket: string; name: string; encrypted: boolean } | null>(
      null,
    ),
    [dataNotice, setDataNotice] = useState('');
  useEffect(() => {
    setS(snapshot.settings);
  }, [JSON.stringify(snapshot.settings)]);
  const save = async () => {
    await run('settings:save', s);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };
  const c = snapshot.connection;
  return (
    <div className="page-scroll settings-page">
      <div className="page-heading">
        <div>
          <h1>连接与数据</h1>
        </div>
      </div>
      <section className="settings-section">
        <h2>这次使用哪位助理</h2>
        <div className="provider-options">
          <button
            className={s.provider === 'chatgpt' ? 'selected' : ''}
            onClick={() => {
              setS({ ...s, provider: 'chatgpt' });
              setKey('');
              setTest('');
            }}
          >
            <strong>ChatGPT</strong>
            <span>优先使用已有订阅</span>
          </button>
          <button
            className={s.provider === 'gemini' ? 'selected' : ''}
            onClick={() => {
              setS({ ...s, provider: 'gemini' });
              setKey('');
              setTest('');
            }}
          >
            <strong>Gemini</strong>
            <span>免绑卡免费 API</span>
          </button>
          <button
            className={s.provider === 'deepseek' ? 'selected' : ''}
            onClick={() => {
              setS({ ...s, provider: 'deepseek' });
              setKey('');
              setTest('');
            }}
          >
            <strong>DeepSeek</strong>
            <span>独立 API，按用量计费</span>
          </button>
        </div>
        {s.provider !== 'deepseek' && <label className="field">
          <span><input type="checkbox" checked={s.brandSearch!==false}
            onChange={event=>setS({...s,brandSearch:event.target.checked})}/> 分析餐食时查询品牌营养资料</span>
          <small>匹配中国大陆品牌时，用当前服务单独查询单品名称和规格，可能消耗额外额度。可在本餐备注“不联网”跳过品牌查询。</small>
        </label>}
        {s.provider === 'chatgpt' ? (
          <div className="connection-section">
            <div className="connection-line">
              <span className={`connection-dot ${c.connected ? 'online' : ''}`} />
              <div>
                <strong>{c.connected ? (c.email ?? '已连接 ChatGPT') : '连接你的 ChatGPT 账号'}</strong>
                <p>
                  {c.sharing
                    ? '已授权使用 ChatGPT 订阅额度'
                    : c.connected
                      ? '已登录，尚未授权订阅额度'
                      : '授权后，本应用才会使用你的模型额度。'}
                </p>
              </div>
            </div>
            <div className="button-row">
              <button
                className="button chatgpt-button"
                disabled={waiting}
                onClick={async () => {
                  setWaiting(true);
                  try {
                    await run('auth:login');
                  } catch {
                  } finally {
                    setWaiting(false);
                  }
                }}
              >
                {waiting ? '请在浏览器完成登录…' : c.connected ? '重新连接 ChatGPT' : 'Continue with ChatGPT'}
              </button>
              {c.connected && (
                <>
                  <button className="button secondary" onClick={() => run('auth:models').catch(() => {})}>
                    刷新模型
                  </button>
                  <button className="text-button" onClick={() => run('auth:logout').catch(() => {})}>
                    退出连接
                  </button>
                </>
              )}
            </div>
            <label className="field">
              当前模型
              <select value={s.chatgptModel} onChange={(e) => setS({ ...s, chatgptModel: e.target.value })}>
                <option value="">登录并刷新后选择</option>
                {[...new Set([s.chatgptModel, ...c.models].filter(Boolean))].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
            <button className="text-button" onClick={() => run('auth:usage').catch(() => {})}>
              在 ChatGPT 中管理用量
            </button>
            {c.error && <p className="inline-error">{c.error}</p>}
          </div>
        ) : s.provider === 'gemini' ? (
          <div className="connection-section">
            <div className="connection-line">
              <span className={`connection-dot ${c.hasGemini ? 'online' : ''}`} />
              <div>
                <strong>{c.hasGemini ? '已保存 Gemini API 密钥' : '连接 Google AI Studio 免费密钥'}</strong>
                <p>无需绑定银行卡即可使用 Flash 系列日常免费额度，支持餐食照片与文字分析。</p>
              </div>
            </div>
            <label className="field">
              当前模型
              <select
                value={s.geminiModel || 'gemini-flash-latest'}
                onChange={(e) => setS({ ...s, geminiModel: e.target.value })}
              >
                {c.geminiModels?.length
                  ? [...new Set([s.geminiModel, ...c.geminiModels].filter(Boolean))].map((id) => {
                      const preset = GEMINI_FREE_MODELS.find((x) => x.id === id);
                      return (
                        <option key={id} value={id}>
                          {preset ? preset.label : id}
                        </option>
                      );
                    })
                  : [...new Set([s.geminiModel, ...GEMINI_FREE_MODELS.map((x) => x.id)].filter(Boolean))].map(
                      (id) => {
                        const preset = GEMINI_FREE_MODELS.find((x) => x.id === id);
                        return (
                          <option key={id} value={id}>
                            {preset ? preset.label : id}
                          </option>
                        );
                      },
                    )}
              </select>
            </label>
            <label className="field">
              API 密钥 {c.hasGemini ? '（已保存）' : ''}
              <input
                type="password"
                autoComplete="off"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={c.hasGemini ? '输入新密钥可以替换' : '粘贴以 AIza 开头的 Gemini API 密钥'}
              />
            </label>
            <div className="button-row">
              <button
                className="button secondary"
                disabled={!key.trim()}
                onClick={async () => {
                  try {
                    await run('gemini:save', { key });
                    setKey('');
                  } catch {}
                }}
              >
                保存密钥
              </button>
              {c.hasGemini && (
                <button className="button secondary" onClick={() => run('gemini:models').catch(() => {})}>
                  刷新模型
                </button>
              )}
              {c.hasGemini && (
                <button className="text-button" onClick={() => run('gemini:remove').catch(() => {})}>
                  移除密钥
                </button>
              )}
              <button className="text-button" onClick={() => run('gemini:aiStudio').catch(() => {})}>
                前往 Google AI Studio 免费获取密钥
              </button>
            </div>
            <p className="small muted">
              提示：使用代理时请避开香港等不支持地区（推荐美国、日本或新加坡节点）。Google
              免费档（未绑卡）按官方条款可能将请求用于改进服务。
            </p>
          </div>
        ) : (
          <div className="connection-section">
            <p className="muted">模型：deepseek-flash。仅在你选中此渠道并保存设置后使用。</p>
            <label className="field">
              API 密钥 {c.hasDeepSeek ? '（已保存）' : ''}
              <input
                type="password"
                autoComplete="off"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={c.hasDeepSeek ? '输入新密钥可以替换' : '输入 DeepSeek API 密钥'}
              />
            </label>
            <div className="button-row">
              <button
                className="button secondary"
                disabled={!key.trim()}
                onClick={async () => {
                  try {
                    await run('deepseek:save', { key });
                    setKey('');
                  } catch {}
                }}
              >
                保存密钥
              </button>
              {c.hasDeepSeek && (
                <button className="text-button" onClick={() => run('deepseek:remove').catch(() => {})}>
                  移除密钥
                </button>
              )}
            </div>
            <div className="field-grid three">
              <label className="field">
                <span>
                  <input
                    type="checkbox"
                    checked={!!s.deepseekUnlimited}
                    onChange={(e) => setS({ ...s, deepseekUnlimited: e.target.checked })}
                  />{' '}
                  本机不限额
                </span>
              </label>
              <label className="field">
                本月预算（美元）
                <input
                  type="number"
                  min="0"
                  step="1"
                  disabled={s.deepseekUnlimited}
                  value={s.deepseekBudget}
                  onChange={(e) => setS({ ...s, deepseekBudget: Number(e.target.value) })}
                />
              </label>
              <label className="field">
                输入单价 / 百万 token（美元）
                <input
                  type="number"
                  min="0"
                  step=".01"
                  value={s.deepseekInputPrice}
                  onChange={(e) => setS({ ...s, deepseekInputPrice: Number(e.target.value) })}
                />
              </label>
              <label className="field">
                输出单价 / 百万 token（美元）
                <input
                  type="number"
                  min="0"
                  step=".01"
                  value={s.deepseekOutputPrice}
                  onChange={(e) => setS({ ...s, deepseekOutputPrice: Number(e.target.value) })}
                />
              </label>
            </div>
            <div className="usage-line">
              <strong>${snapshot.usage.cost.toFixed(4)}</strong>
              <span>
                本月按设置单价估算的使用额{snapshot.usage.uncertain ? '（含未确认请求的预留额度）' : ''}
              </span>
            </div>
            <p className="small muted">
              默认单价取 2026-10-24
              官方美元高峰价格，不计缓存优惠；可自行更新。预算控制仅覆盖本应用，服务商账单为准。默认预算为
              0，填写后才会发出请求。
            </p>
          </div>
        )}
        <div className="button-row">
          <button className="button primary" onClick={() => save().catch(() => {})}>
            {saved ? '已保存' : '保存连接设置'}
          </button>
          <button
            className="button secondary"
            disabled={waiting}
            onClick={async () => {
              setWaiting(true);
              setTest('');
              try {
                await save();
                setTest(await run<string>('auth:test'));
              } catch {
              } finally {
                setWaiting(false);
              }
            }}
          >
            测试图文连接
          </button>
        </div>
        {test && <div className="success-box">{test}</div>}
        <p className="small muted">
          连接测试只发送应用自带的测试图，不包含健康记录。额度不足时不会自动切换渠道。
        </p>
      </section>
      <section className="settings-section">
        <h2>日期与历史归属</h2>
        <p>餐食、训练、身体和笔记每天凌晨四点换日，步数每天零点换日。当前档案时区为 {s.timezone}。</p>
        {report && (
          <details
            onToggle={(e) => {
              if (e.currentTarget.open)
                run<DayMigrationReport>('migration:get')
                  .then(setReport)
                  .catch(() => {});
            }}
          >
            <summary>
              升级核对清单 · {report.movedTotal ?? report.moved.length} 条记录重新归日 ·{' '}
              {report.reviewDays.length} 天待核对
            </summary>
            {report.moved.map((item) => (
              <p key={item.id} className="small">
                {item.from} → {item.to}{' '}
                <button className="text-button" onClick={() => onSource(item.id)}>
                  查看原记录
                </button>
              </p>
            ))}
            {report.reviewDays.map((item) => (
              <p key={item.date} className="small">
                {item.date} · {item.reasons.join('，')}
              </p>
            ))}
          </details>
        )}
      </section>
      <EvaluationPanel run={run} />
      <DeviceSettings version={snapshot.version} run={run} onSource={onSource} />
      <section className="settings-section">
        <h2>手机收件箱</h2>
        <p>在 iPhone 保存后，应用打开时会自动导入已同步完整的记录。</p>
        <div className="path-box">{s.inbox}</div>
        <div className="button-row">
          <button className="button secondary" onClick={() => run('inbox:prepare').catch(() => {})}>
            建立并打开收件箱
          </button>
          <button className="button secondary" onClick={() => run('inbox:choose').catch(() => {})}>
            选择其他文件夹
          </button>
          <button className="button secondary" onClick={() => run('sync').catch(() => {})}>
            重新检查与重试
          </button>
          <button className="button secondary" onClick={() => run('shortcuts:open').catch(() => {})}>
            安装手机快捷指令
          </button>
        </div>
        <p className="small muted">
          同步中的记录：{snapshot.sync.pending} 条。
          {snapshot.sync.at ? `上次检查 ${fmtDate(snapshot.sync.at, true)}` : ''}
        </p>
        {snapshot.sync.items && (
          <details>
            <summary>查看最近同步状态</summary>
            {snapshot.sync.items.map((item) => (
              <div key={item.file} className="small">
                <strong>{item.file}</strong> ·{' '}
                {item.state === 'imported'
                  ? '已导入'
                  : item.state === 'waiting'
                    ? '等待下载完整'
                    : '导入失败'}{' '}
                · 尝试 {item.attempts} 次{item.error && <p>{item.error}</p>}
                {item.nextAttempt && <p>下次重试 {fmtDate(item.nextAttempt, true)}</p>}
              </div>
            ))}
          </details>
        )}
        {snapshot.sync.errors.length > 0 && (
          <details>
            <summary>查看同步提示（{snapshot.sync.errors.length}）</summary>
            {snapshot.sync.errors.map((e, i) => (
              <p className="small" key={i}>
                {e}
              </p>
            ))}
          </details>
        )}
      </section>
      <StorageCleanupSection run={run} />
      <section className="settings-section">
        <h2>我的数据</h2>
        <p>
          主档案保存在这台
          Mac。导出包含记录和照片，完整备份还包含修改历史（可选加密码锁）；账号密钥不随备份导出。
        </p>
        <div className="button-row wrap">
          <button className="button secondary" onClick={() => run('vault:open').catch(() => {})}>
            打开我的档案
          </button>
          <button className="button secondary" onClick={() => run('export').catch(() => {})}>
            导出可读资料
          </button>
          <button
            className="button secondary"
            onClick={() => {
              setDataNotice('');
              setBackupModal(true);
            }}
          >
            保存完整备份
          </button>
          <button
            className="button secondary"
            onClick={async () => {
              setDataNotice('');
              try {
                const picked = await run<{ ticket: string; name: string; encrypted: boolean } | null>(
                  'backup:pickRestore',
                );
                if (picked) setRestorePicked(picked);
              } catch {}
            }}
          >
            恢复备份
          </button>
        </div>
        {dataNotice && (
          <div className="success-box" role="status">
            {dataNotice}
          </div>
        )}
        <p className="small muted">
          iCloud 中的收件箱会同步到 Apple 云端。分析时，只将本次相关内容发送给所选模型。当前版本{' '}
          {snapshot.version}。
        </p>
        <button className="text-button" onClick={() => run('docs:open').catch(() => {})}>
          查看使用说明
        </button>
      </section>
      {backupModal && (
        <BackupSaveModal run={run} onClose={() => setBackupModal(false)} onSaved={setDataNotice} />
      )}
      {restorePicked && (
        <BackupRestoreModal
          picked={restorePicked}
          run={run}
          onClose={() => setRestorePicked(null)}
          onRestored={setDataNotice}
        />
      )}
    </div>
  );
}
