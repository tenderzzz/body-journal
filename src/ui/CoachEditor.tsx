import { useState } from 'react';
import type { CoachProfile } from '../shared/types';
type Run = <T = unknown>(action: string, payload?: unknown) => Promise<T>;
export function CoachEditor({ profile, run }: { profile: CoachProfile; run: Run }) {
  const [draft, setDraft] = useState(profile),
    [editing, setEditing] = useState(false),
    [saved, setSaved] = useState(false);
  return (
    <section className="coach-panel">
      <div className="section-title">
        <h2>个人执行规则</h2>
        <button
          className="text-button"
          onClick={() => {
            setDraft(profile);
            setEditing(!editing);
            setSaved(false);
          }}
        >
          {editing ? '收起' : '查看 / 编辑'}
        </button>
      </div>
      <p className="small muted">
        身体历史、训练原则和反馈方式保存在这里。对话中明确更新的偏好优先；历史参考值不会自动当作当前测量。
      </p>
      {editing && (
        <>
          <div>
            {(
              [
                ['profile', '个人档案与历史参考'],
                ['trainingRules', '训练与恢复规则'],
                ['feedbackRules', '即时反馈与沟通'],
                ['weeklyRules', '手动周复盘'],
              ] as const
            ).map(([key, label]) => (
              <label className="field" key={key}>
                {label}
                <textarea
                  rows={key === 'trainingRules' ? 10 : 6}
                  value={draft[key]}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
          <button
            className="button primary"
            onClick={async () => {
              try {
                await run('coach:save', { ...draft, reportedAt: new Date().toISOString() });
                setSaved(true);
              } catch {}
            }}
          >
            {saved ? '规则已保存' : '保存执行规则'}
          </button>
          {profile.originalText && (
            <details>
              <summary>最初提供的完整规则</summary>
              <pre className="original-text">{profile.originalText}</pre>
            </details>
          )}
        </>
      )}
    </section>
  );
}
