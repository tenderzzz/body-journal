import { useEffect, useState } from 'react';
import { groupedSets, workSetCount } from '../shared/exercises';
import type { SetEntry } from '../shared/types';
import type { StrengthPlan } from '../../electron/core/strength-journal';
import type { ReviewItem } from '../../electron/core/strength-review';
import './journal-tools.css';

function detail(s: SetEntry) {
  const load = s.loadBasis === 'bodyweight' ? '自重' : s.kg === null ? '重量待补' : s.kg + ' kg';
  const basis =
    s.loadBasis === 'per_hand'
      ? '单只 '
      : s.loadBasis === 'total'
        ? '总重 '
        : s.loadBasis === 'unknown'
          ? '口径待定 '
          : '';
  return basis + load + ' · ' + s.sets + ' × ' + s.reps + (s.setType === 'warmup' ? ' 热身' : '');
}
export function StrengthRows({ sets }: { sets: SetEntry[] }) {
  return (
    <div className="strength-rows">
      {groupedSets(sets).map((g) => {
        const drops = g.filter((s) => s.setType === 'drop' && s.round && s.dropStage);
        const rounds = [...new Set(drops.map((s) => s.round!))];
        const first = drops.filter((s) => s.round === rounds[0]);
        const same =
          drops.length === g.length &&
          new Set(drops.map((s) => s.groupId)).size === 1 &&
          first.length > 0 &&
          first.every((s) => s.kg !== null) &&
          rounds.every((n) => {
            const rows = drops.filter((s) => s.round === n);
            return (
              rows.length === first.length &&
              rows.every(
                (s, i) =>
                  s.kg === first[i].kg &&
                  s.loadBasis === first[0].loadBasis &&
                  s.reps === rows[0].reps &&
                  s.sets === 1 &&
                  s.confirmed,
              )
            );
          });
        return (
          <div key={g[0].exerciseId}>
            <b>
              {g[0].exercise}
              {g.some((s) => s.classificationNeeded) ? '（待归类）' : ''}
            </b>
            {same ? (
              <>
                <span>
                  {first[0].loadBasis === 'per_hand' ? '单只 ' : first[0].loadBasis === 'total' ? '总重 ' : ''}
                  {first.map((s) => s.kg).join(' → ')} kg
                </span>
                <small>
                  {rounds.length} 轮递减 ·{' '}
                  {rounds
                    .map((n) => '第' + n + '轮各 ' + drops.find((s) => s.round === n)!.reps + ' 次')
                    .join('，')}
                </small>
              </>
            ) : (
              g.map((s, n) => (
                <span key={n}>
                  {s.round ? '第 ' + s.round + ' 轮 · ' : ''}
                  {s.dropStage ? '第 ' + s.dropStage + ' 档 · ' : ''}
                  {detail(s)}
                  {!s.confirmed ? ' · 待确认' : ''}
                </span>
              ))
            )}
            {g.some((s) => s.effort || s.pain || s.notes || s.rir !== undefined || s.side) && (
              <small>
                {[
                  ...new Set(
                    g
                      .flatMap((s) => [
                        s.side ? { left: '左侧', right: '右侧', both: '双侧', each: '每侧' }[s.side] : '',
                        s.effort,
                        s.pain,
                        s.notes,
                        s.rir !== undefined ? 'RIR ' + s.rir : '',
                      ])
                      .filter(Boolean),
                  ),
                ].join(' · ')}
              </small>
            )}
          </div>
        );
      })}
    </div>
  );
}
export function StrengthPreview({
  text,
  load,
  append,
  photos = false,
}: {
  text: string;
  load: () => Promise<StrengthPlan>;
  append: (text: string) => void;
  photos?: boolean;
}) {
  const [value, set] = useState<StrengthPlan>();
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      load()
        .then((v) => {
          if (live) set(v);
        })
        .catch(() => {
          if (live) set(undefined);
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [load, text]);
  if (!value) return null;
  const { rules, local } = value;
  const tips = [
    rules.dumbbell === 'per_hand' ? '哑铃按单只重量' : rules.dumbbell === 'total' ? '哑铃按两只合计' : '',
    rules.dropRounds === true
      ? '递减组按轮记录，每轮各档同次数'
      : rules.dropRounds === false
        ? '递减组按档记录'
        : '',
    rules.lateral ||
    (rules.lateral !== false && rules.aliases?.some((a) => a.raw === '飞鸟' && a.name === '哑铃飞鸟'))
      ? '练肩时「飞鸟」按哑铃侧平举'
      : '',
    rules.setsFirst === false ? '次数 × 组数' : '组数 × 次数',
    rules.singleNumberIsReps ? '单个数字表示一组的次数' : '',
  ].filter(Boolean);
  const questions = local?.questions ?? [];
  const visible = !!text.trim() && !!(local?.sets?.length || questions.length);
  return (
    <section className="journal-tool strength-preview" aria-label="训练记法与预览">
      {visible && (
        <>
          <div className="journal-line">
            <strong>本机预览</strong>
            <small>
              {local?.sets?.length ? workSetCount(local.sets) + ' 个非热身组' : ''}
              {photos ? ' · 仅看文字' : ''}
            </small>
          </div>
          {local?.sets?.length ? <StrengthRows sets={local.sets} /> : null}
          {local?.run && (
            <small>
              {local.run.activity === 'incline' ? '爬坡' : '有氧'}{' '}
              {local.run.minutes ? local.run.minutes + ' 分钟 ' : ''}
              {local.run.km ? local.run.km + ' km' : ''}
            </small>
          )}
          {questions.length > 0 && <p className="strength-question">{questions[0]}</p>}
          {local?.assumptions.some((s) => s.startsWith('上次')) && (
            <details>
              <summary>对照上次训练</summary>
              {local.assumptions
                .filter((s) => s.startsWith('上次'))
                .map((s) => (
                  <small key={s}>{s}</small>
                ))}
            </details>
          )}
        </>
      )}
      {text.includes('哑铃') && !rules.dumbbell && rules.suggestedDumbbell && (
        <button
          type="button"
          onClick={() =>
            append(
              text.trimEnd() +
                '\n\n补充：以后哑铃默认按' +
                (rules.suggestedDumbbell === 'total' ? '两只合计' : '单只') +
                '重量记录',
            )
          }
        >
          最近两次都选了{rules.suggestedDumbbell === 'total' ? '两只合计' : '单只'}，设为默认
        </button>
      )}
      <details open={questions.some((q) => q.includes('按轮记录') || q.includes('具体指')) || undefined}>
        <summary>我的训练记法</summary>
        {tips.map((s) => (
          <small key={s}>{s}</small>
        ))}
        <p>点选后会写进补充，随这条训练保存。临时例外可以直接在动作旁写「总重」或「单只」。</p>
        <div className="workout-choices">
          {[
            ['哑铃按单只', '以后哑铃默认按单只重量记录'],
            ['哑铃按合计', '以后哑铃默认按两只合计重量记录'],
            ['递减按轮', '以后递减组按轮记录，每轮各档同次数'],
            ['递减按档', '以后递减组次数按重量逐档记录'],
            ['飞鸟指侧平举', '肩部训练中飞鸟指哑铃侧平举'],
            ['推肩用哑铃', '肩部训练中推肩指哑铃肩推'],
            ['单个数字记次数', '单个数字表示次数'],
            ['组数 × 次数', '我的记法是组数×次数'],
            ['次数 × 组数', '我的记法是次数×组数'],
          ].map(([label, phrase]) => (
            <button
              key={phrase}
              disabled={!text.trim() || text.trim().endsWith(phrase)}
              type="button"
              onClick={() => append(text.trimEnd() + '\n\n补充：' + phrase)}
            >
              {label}
            </button>
          ))}
        </div>
      </details>
    </section>
  );
}
type Run = <T = unknown>(action: string, payload?: unknown) => Promise<T>;
export function StrengthReview({ run }: { run: Run }) {
  const [items, show] = useState<ReviewItem[]>(),
    [selected, pick] = useState<string[]>([]);
  const [busy, work] = useState(false),
    [status, say] = useState(''),
    [confirm, ask] = useState(false);
  const refresh = async () => {
    work(true);
    say('');
    pick([]);
    ask(false);
    try {
      show(await run<ReviewItem[]>('training:review'));
    } catch (e) {
      say((e as Error).message);
    } finally {
      work(false);
    }
  };
  const apply = async () => {
    if (!confirm) {
      ask(true);
      return;
    }
    work(true);
    try {
      const batch = items?.filter((i) => selected.includes(i.id));
      await run('training:correct', { items: batch });
      show(items?.filter((i) => !selected.includes(i.id)));
      say('已备份并修正 ' + selected.length + ' 条。可在对应记录中撤销上次修改。');
      pick([]);
    } catch (e) {
      say((e as Error).message);
    } finally {
      work(false);
      ask(false);
    }
  };
  return (
    <details
      className="journal-tool strength-review"
      onToggle={(e) => {
        if (e.currentTarget.open && !items && !busy) void refresh();
      }}
    >
      <summary>核对历史组次{items?.length ? '（' + items.length + '）' : ''}</summary>
      <small>只列出能从原文核对的递减组错位和漏组。确认前不会修改，应用前会自动备份。</small>
      {items?.map((i) => (
        <label key={i.id}>
          <input
            type="checkbox"
            checked={selected.includes(i.id)}
            disabled={busy}
            onChange={(e) => {
              ask(false);
              pick(e.target.checked ? [...selected, i.id] : selected.filter((v) => v !== i.id));
            }}
          />
          <span>
            <b>
              {i.day}　{i.exercise}
            </b>
            <small>{i.line}</small>
            <small>原记录　{i.before}</small>
            <small className="strength-new">修正后　{i.after}</small>
          </span>
        </label>
      ))}
      {items && !items.length && !status && <p>没有找到可直接核对的差异。</p>}
      {status && <p role="status">{status}</p>}
      {confirm && <p>将修正所选 {selected.length} 条并按现有设置同步。保留原文和修改历史。</p>}
      <div className="journal-line">
        <button type="button" disabled={busy} onClick={() => void refresh()}>
          {busy ? '处理中…' : '重新检查'}
        </button>
        {!!items?.length && (
          <button
            type="button"
            className="journal-primary"
            disabled={busy || !selected.length || selected.length > 100}
            onClick={() => void apply()}
          >
            {confirm ? '确认备份并修正' : '修正所选 ' + selected.length + ' 条'}
          </button>
        )}
      </div>
    </details>
  );
}
