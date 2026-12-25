import type { HealthRecord, Message, Memory, CommonDish } from '../shared/types';
import { useJournalData } from './useJournalData';
import { journalDay as localDay } from '../shared/dates';
import { AnalysisBatchNotice, type AnalysisProgress } from './AnalysisBatch';
import { MessageMemories } from './MemoryAudit';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MessageCircle,
  BookOpen,
  ChartNoAxesCombined,
  UserRound,
  Settings2,
  Plus,
  ArrowUp,
  Sparkles,
  RefreshCw,
  FileInput,
  Search,
  X,
  CircleHelp,
  ArrowUpRight,
  Square,
  Leaf,
  PanelRightClose,
  NotebookPen,
  Check,
  History,
  Flame,
} from 'lucide-react';
import type { RecordKind, Snapshot, BatchAnalysisResult } from '../shared/types';
import { JournalCalendar, readCalendarState, type CalendarState } from './Calendar';
import { Modal, TimeZoneContext } from './common';
import { computeStats, needsAnalysis, recentRecordDays } from '../shared/stats';
import { IconBadge, RecordRow, RichText, kinds, kindNames, useDateFormat } from './common';
import { AddRecord, HistoryImport, RecordDetail } from './Records';
import { Profile, MemoryEditor, SettingsPage } from './Profile';
import { Trends } from './Trends';
import { TodayCard } from './TodayCard';
import { StepsEntry } from './StepsEntry';
import { EnergyDashboard } from './EnergyOverview';
import { Energy, type EnergySection } from './Energy';

type FullSnapshot = Snapshot & { demo?: boolean; conversationStart?: string };
const navigation = [
  { id: 'assistant', label: '助理', Icon: MessageCircle },
  { id: 'records', label: '记录', Icon: BookOpen },
  { id: 'energy', label: '能量', Icon: Flame },
  { id: 'trends', label: '趋势', Icon: ChartNoAxesCombined },
  { id: 'profile', label: '我的档案', Icon: UserRound },
];
function Brand() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" rx="13" fill="#235e50" />
      <path d="M12 27c0-9 7-16 16-16 0 9-7 16-16 16Z" fill="#c2e0cc" />
      <path d="m12 28 13-13M17 24v-7m4 3h6" stroke="#235e50" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
export function App() {
  const [page, setPage] = useState('assistant'),
    [toast, setToast] = useState(''),
    [busy, setBusy] = useState(false),
    [analysisId, setAnalysisId] = useState(''),
    [queuedAnalysisIds, setQueuedAnalysisIds] = useState<string[]>([]);
  const [add, setAdd] = useState<RecordKind | null>(null),
    [selected, setSelected] = useState<string | null>(null),
    [memory, setMemory] = useState<Partial<Memory> | null>(null),
    [historyImport, setHistoryImport] = useState(false),
    [filter, setFilter] = useState('all'),
    [search, setSearch] = useState(''),
    [showDeleted, setShowDeleted] = useState(false),
    [calendar, setCalendar] = useState<CalendarState>(() => readCalendarState('Asia/Shanghai')),
    [selectedMessage, setSelectedMessage] = useState<string | null>(null),
    [draftText, setDraftText] = useState(''),
    [recordDate, setRecordDate] = useState('');
  const [analysisProgress, setAnalysisProgress] = useState<AnalysisProgress | null>(null),
    [analysisReceipt, setAnalysisReceipt] = useState<BatchAnalysisResult | null>(null);
  const [question, setQuestion] = useState(''),
    [stream, setStream] = useState<Record<string, string>>({}),
    [showHistory, setShowHistory] = useState(false);
  const followChat = useRef(false),
    end = useRef<HTMLDivElement>(null),
    input = useRef<HTMLTextAreaElement>(null),
    sourceSequence = useRef(0);
  const [energySection, setEnergySection] = useState<EnergySection | null>(null),
    [editTarget, setEditTarget] = useState(false);
  const [energyDate, setEnergyDate] = useState(''),
    [stepsDate, setStepsDate] = useState<string | null>(null);
  const detailPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (page === 'energy' && energySection) detailPanel.current?.scrollIntoView({ block: 'start' });
  }, [page, energySection]);
  const {
    snapshot,
    today: maintenance,
    energyOverview,
    energyError,
    fatal,
    refresh,
    records: recordPage,
    messages: messagePage,
    counts: calendarCounts,
    loadMoreRecords,
    loadMoreMessages,
  } = useJournalData({
    page,
    date: recordDate,
    energyDate,
    kind: filter,
    search,
    includeDeleted: showDeleted,
    history: showHistory,
    anchor: calendar.anchor,
  });
  const fmtDate = useDateFormat(snapshot?.settings.timezone);
  const [detailRecord, setDetailRecord] = useState<HealthRecord | null>(null),
    [detailMessage, setDetailMessage] = useState<Message | null>(null);
  const [detailDishes, setDetailDishes] = useState<CommonDish[]>([]);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;
  const run = useCallback(async function run<T = unknown>(action: string, payload?: unknown): Promise<T> {
    try {
      const value = await window.health.invoke<T>(action, payload);
      if (
        [
          'record:create',
          'record:update',
          'record:undo',
          'memory:save',
          'settings:save',
          'deepseek:save',
          'gemini:save',
          'backup:save',
          'backup:restore',
          'export',
        ].includes(action) &&
        value != null
      )
        setToast(
          (
            {
              'record:create': '记录已保存',
              'record:update': '记录已更新',
              'record:undo': '已撤销上次修改',
              'memory:save': '档案已更新',
              'settings:save': '设置已保存',
              'deepseek:save': '密钥已保存在系统保护的存储中',
              'gemini:save': '密钥已保存在系统保护的存储中',
              'backup:save': '备份操作完成',
              'backup:restore': '恢复操作完成',
              export: '导出操作完成',
            } as Record<string, string>
          )[action],
        );
      return value;
    } catch (e) {
      setToast(e instanceof Error ? e.message : '操作未完成，请重试');
      throw e;
    }
  }, []);
  useEffect(() => {
    if (!window.health) {
      return;
    }
    return window.health.onEvent((e) => {
      if (e.type === 'changed') {
        refresh(e.scopes as string[] | undefined);
        if (selected && (!e.scopes || (e.scopes as string[]).includes('records'))) {
          const targetId = selected;
          window.health
            .invoke<HealthRecord>('record:get', { id: targetId })
            .then((r) => {
              if (selectedRef.current === targetId) setDetailRecord(r);
            })
            .catch(() => {
              if (selectedRef.current === targetId) setDetailRecord(null);
            });
        }
      }
      if (e.type === 'busy') {
        setBusy(!!e.value);
        if (e.value) setAnalysisProgress(null);
        else setAnalysisId('');
      }
      if (e.type === 'chat-delta') setStream((s) => ({ ...s, [String(e.id)]: String(e.text) }));
      if (e.type === 'analysis-start') {
        setAnalysisReceipt(null);
        setAnalysisProgress({ index: 0, total: Number(e.total), completed: 0, failed: 0 });
      }
      if (e.type === 'analysis-queued') {
        setQueuedAnalysisIds(e.ids as string[]);
        setAnalysisProgress((p) => ({
          ...p,
          id: e.activeId ? String(e.activeId) : undefined,
          index: Number(e.index),
          total: Number(e.total),
          completed: Number(e.completed),
          failed: Number(e.failed),
          queued: Number(e.queued),
        }));
      }
      if (e.type === 'analysis-progress') {
        setAnalysisId(String(e.id));
        setQueuedAnalysisIds((ids) => ids.filter((id) => id !== String(e.id)));
        setAnalysisProgress({
          id: String(e.id),
          index: Number(e.index),
          total: Number(e.total),
          completed: Number(e.completed),
          failed: Number(e.failed),
          queued: Number(e.queued),
        });
      }
      if (e.type === 'analysis-result')
        setAnalysisProgress((p) =>
          p
            ? {
                ...p,
                completed: Number(e.completed),
                failed: Number(e.failed),
                total: Number(e.total),
                queued: Number(e.queued),
              }
            : p,
        );
      if (e.type === 'analysis-complete') {
        setAnalysisReceipt(e.result as BatchAnalysisResult);
        setQueuedAnalysisIds([]);
      }
      if (e.type === 'new-chat') {
        setShowHistory(false);
        refresh();
      }
    });
  }, [selected, refresh]);
  useEffect(() => {
    if (page !== 'assistant') {
      followChat.current = false;
      return;
    }
    if (followChat.current) end.current?.scrollIntoView({ behavior: 'instant', block: 'end' });
  }, [snapshot?.messages.length, stream, page]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 8000);
    return () => clearTimeout(timer);
  }, [toast]);
  const send = async (text = question) => {
    if (!text.trim() || busy) return;
    followChat.current = true;
    setQuestion('');
    try {
      await run('chat:send', { text });
    } catch {
      setQuestion(text);
    }
  };
  const source = async (id: string) => {
    const seq = ++sourceSequence.current;
    try {
      if (id.startsWith('message:')) {
        const value = await window.health.invoke<Message>('message:get', { id: id.slice(8) });
        if (seq !== sourceSequence.current) return;
        setDetailMessage(value);
        setSelectedMessage(value.id);
        return;
      }
      if (id.startsWith('memory:')) {
        const value = await window.health.invoke<Memory>('memory:get', { id: id.slice(7) });
        if (seq !== sourceSequence.current) return;
        setMemory(value);
        return;
      }
      const record = await window.health.invoke<HealthRecord>('record:get', { id });
      if (seq !== sourceSequence.current) return;
      setDetailDishes([]);
      setDetailRecord(record);
      setSelected(record.id);
      const dishes = await window.health.invoke<CommonDish[]>('dish:forRecord', { id });
      if (seq === sourceSequence.current) setDetailDishes(dishes);
    } catch (e) {
      setToast(e instanceof Error ? e.message : '这条依据当前不可用');
    }
  };
  if (!snapshot)
    return (
      <div className="boot-screen">
        <Brand />
        <h1>身体手记</h1>
        <p role={fatal ? 'alert' : undefined}>{fatal || '正在打开你的本地档案…'}</p>
        {fatal && (
          <button className="button secondary" onClick={() => refresh()}>
            重试
          </button>
        )}
      </div>
    );
  const todayCard = (
    <TodayCard
      data={maintenance}
      onSource={source}
      onAddTraining={() => setAdd('training')}
      onAddWeight={() => setAdd('body')}
      onMeals={() => {
        setRecordDate(maintenance?.date ?? '');
        setFilter('meal');
        setSearch('');
        setShowDeleted(false);
        setPage('records');
      }}
      onTarget={() => {
        setEnergyDate('');
        setPage('energy');
        setEnergySection('targets');
        setEditTarget(true);
      }}
      onRest={async (rest) => {
        if (!maintenance) return;
        try {
          await run('today:rest', { date: maintenance.date, timezone: maintenance.timezone, rest });
        } catch {
          await refresh(['today']);
        }
      }}
    />
  );
  const active = snapshot.records.filter((r) => !r.deleted),
    stats = computeStats(active, snapshot.settings.timezone),
    pending = snapshot.summary?.pending ?? active.filter(needsAnalysis).length;
  const zone = snapshot.settings.timezone,
    today = localDay(new Date().toISOString(), zone);
  const visible = active.filter((r) => localDay(r.occurredAt, zone) === today);
  const allRecords = () => {
    setRecordDate('');
    setFilter('all');
    setSearch('');
    setShowDeleted(false);
    setPage('records');
  };
  const current = selected ? detailRecord : null;
  const uncertainTimes = active.filter((r) => r.timeSource === 'file_modified'),
    needsInfo = active.filter((r) => r.status === 'needs_info' && !needsAnalysis(r)),
    needsInfoCount = snapshot.summary?.needsInfo ?? needsInfo.length,
    needsInfoTargetId = snapshot.summary?.needsInfoId ?? needsInfo[0]?.id;
  const analyzePending = async () => {
    try {
      setAnalysisReceipt(await run<BatchAnalysisResult>('record:analyzePending'));
    } catch {}
  };
  const connected =
    snapshot.settings.provider === 'chatgpt'
      ? snapshot.connection.sharing && !!snapshot.settings.chatgptModel
      : snapshot.settings.provider === 'gemini'
        ? snapshot.connection.hasGemini && !!snapshot.settings.geminiModel
        : snapshot.connection.hasDeepSeek && snapshot.settings.deepseekBudget > 0;
  const listedRecords = recordPage.items;
  const messages = snapshot.messages.filter(
    (m) => showHistory || !snapshot.conversationStart || m.createdAt >= snapshot.conversationStart,
  );
  const latestWeight =
    snapshot.summary?.latestWeight ?? [...stats.measurements].reverse().find((m) => m.weightKg);
  const week = snapshot.summary?.week ?? recentRecordDays(active, zone);
  return (
    <TimeZoneContext.Provider value={zone}>
      <div className="app-shell">
        <aside className="sidebar">
          <div className="drag-region" />
          <div className="brand">
            <Brand />
            <div>
              <strong>身体手记</strong>
              <span>一点一滴，了解自己</span>
            </div>
          </div>
          <nav aria-label="主导航">
            {navigation.map(({ id, label, Icon }) => (
              <button key={id} className={page === id ? 'active' : ''} onClick={() => setPage(id)}>
                <Icon size={19} />
                <span>{label}</span>
                {id === 'records' && pending + needsInfoCount > 0 && (
                  <small>{pending + needsInfoCount}</small>
                )}
              </button>
            ))}
          </nav>
          <div className="sidebar-note">
            <div className="small-label">随手留下今天</div>
            <div className="capture-grid">
              {(Object.keys(kinds) as RecordKind[]).map((k) => {
                const Icon = kinds[k].Icon;
                return (
                  <button key={k} onClick={() => setAdd(k)}>
                    <Icon size={17} />
                    {kindNames[k]}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="sidebar-bottom">
            {snapshot.demo && <div className="demo-label">示例档案 · 与真实数据隔离</div>}
            <button className={page === 'settings' ? 'active' : ''} onClick={() => setPage('settings')}>
              <Settings2 size={18} />
              连接与数据
            </button>
            <button onClick={() => run('docs:open').catch(() => {})}>
              <CircleHelp size={18} />
              使用说明
            </button>
            <div className="local-status">
              <span />
              档案保存在这台 Mac
            </div>
          </div>
        </aside>
        <div className="workspace">
          <header className="topbar">
            <span>
              {new Intl.DateTimeFormat('zh-CN', {
                timeZone: zone,
                month: 'long',
                day: 'numeric',
                weekday: 'long',
              }).format(new Date())}{' '}
              · 手记 {today}（04:00换日）
            </span>
            <div>
              <button
                className="icon-button"
                aria-label="检查手机同步"
                title="检查手机同步"
                onClick={() =>
                  run<Snapshot['sync']>('sync')
                    .then((r) =>
                      setToast(
                        r.errors.length
                          ? `有 ${r.errors.length} 条导入问题，已在页面上方列出；原文件保留。`
                          : `同步检查完成，新增 ${r.imported} 条，${r.pending} 条等待附件。`,
                      ),
                    )
                    .catch(() => {})
                }
              >
                <RefreshCw size={17} />
              </button>
              <button className="button primary small-button" onClick={() => setAdd('note')}>
                <Plus size={16} />
                记一笔
              </button>
            </div>
          </header>
          {fatal && (
            <div className="sync-notice" role="alert">
              {fatal}
              <button className="text-button" onClick={() => refresh()}>
                重新读取
              </button>
            </div>
          )}
          {snapshot.sync.errors.length > 0 && (
            <div className="sync-notice" role="alert">
              <strong>手机记录尚未全部导入</strong>
              <span>原始文件仍在收件箱。修正后会自动重试。</span>
              <details>
                <summary>查看 {snapshot.sync.errors.length} 项原因</summary>
                {snapshot.sync.errors.map((error, i) => (
                  <p key={i}>{error}</p>
                ))}
              </details>
              <button className="text-button" onClick={() => setPage('settings')}>
                查看收件箱设置
              </button>
            </div>
          )}
          {(snapshot.summary?.uncertain ?? uncertainTimes.length) > 0 && (
            <div className="sync-notice time-notice">
              <strong>
                {snapshot.summary?.uncertain ?? uncertainTimes.length} 条旧记录已恢复，发生时间待确认
              </strong>
              <span>旧版快捷指令漏存了时间，暂用文件保存时间；趋势中的日期也为暂定。</span>
              <button
                className="text-button"
                onClick={() => source(snapshot.summary?.uncertainId ?? uncertainTimes[0].id)}
              >
                核对记录时间
              </button>
            </div>
          )}
          {page === 'assistant' && (
            <div className="assistant-layout">
              <section className="chat-pane">
                <div className="chat-scroll assistant-scroll">
                  {todayCard}
                  <JournalCalendar
                    records={snapshot.records}
                    counts={calendarCounts}
                    zone={zone}
                    value={calendar}
                    onChange={setCalendar}
                    onSelect={(date) => {
                      setRecordDate(date);
                      setFilter('all');
                      setSearch('');
                      setShowDeleted(false);
                      setPage('records');
                    }}
                  />
                  <div className="assistant-heading">
                    <div>
                      <span className="leaf-mark">
                        <Leaf size={19} />
                      </span>
                      <h1>{messages.length ? '一起理清最近的状态' : '今天，给身体留一点线索。'}</h1>
                      <p>训练、饮食和感受，慢慢拼出属于你的答案。</p>
                    </div>
                    <button
                      className="icon-button"
                      title="新对话"
                      aria-label="新对话"
                      onClick={() => run('chat:new').catch(() => {})}
                    >
                      <NotebookPen size={18} />
                    </button>
                  </div>

                  {!messages.length && (
                    <>
                      <div className="conversation-starters">
                        <p>可以从一个具体的问题开始</p>
                        {[
                          '最近几周，我的训练表现有什么变化？',
                          '结合已有的饮食记录，有什么值得调整？',
                          '把我的近期状态和目标一起梳理一下。',
                        ].map((q, i) => (
                          <button
                            key={q}
                            onClick={() => {
                              setQuestion(q);
                              input.current?.focus();
                            }}
                          >
                            <span>{q}</span>
                            <ArrowUpRight size={17} />
                          </button>
                        ))}
                      </div>
                      {!active.length && (
                        <div className="first-step">
                          <BookOpen size={22} />
                          <div>
                            <strong>先放进第一条记录</strong>
                            <p>已有的训练笔记可以直接粘贴进来。先记下一些真实信息，回答才会逐渐具体。</p>
                            <button className="text-button" onClick={() => setHistoryImport(true)}>
                              导入训练笔记
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  {messagePage.before && (
                    <button className="text-button" onClick={() => loadMoreMessages()}>
                      加载更早对话
                    </button>
                  )}
                  {messages.map((m, i) => (
                    <article key={m.id} className={`message ${m.role}`}>
                      <div className="message-author">
                        {m.role === 'assistant' ? (
                          <>
                            <Brand />
                            <strong>身体手记</strong>
                            <span>
                              {m.provider === 'local'
                                ? '本地'
                                : m.provider === 'deepseek'
                                  ? 'DeepSeek'
                                  : m.provider === 'gemini'
                                    ? 'Gemini'
                                    : 'ChatGPT'}
                              {m.modelRun
                                ? ' · ' + m.modelRun.model + ' · ' + m.modelRun.promptVersion
                                : m.provider === 'local'
                                  ? ''
                                  : ' · 提示词版本未知'}
                            </span>
                          </>
                        ) : (
                          <>
                            <strong>你</strong>
                            <button
                              className="text-button"
                              onClick={() =>
                                run<Partial<Memory>>('chat:remember', { id: m.id })
                                  .then(setMemory)
                                  .catch(() => {})
                              }
                            >
                              记到档案
                            </button>
                          </>
                        )}
                      </div>
                      {m.stale && (
                        <div className="stale-label">记录或记忆依据已变化或过期，这份回答需要重新分析。</div>
                      )}
                      {m.status === 'failed' ? (
                        <div className="failed-answer">
                          <p>{m.error || '这次回答没有完成。'}</p>
                          <button
                            className="text-button"
                            disabled={busy}
                            onClick={() => {
                              const q = messages
                                .slice(0, i)
                                .reverse()
                                .find((x) => x.role === 'user');
                              if (q) send(q.text);
                            }}
                          >
                            重新提问
                          </button>
                        </div>
                      ) : m.status === 'streaming' && !stream[m.id] ? (
                        <div className="thinking">
                          <span />
                          <span />
                          <span />
                          正在结合你的记录
                        </div>
                      ) : (
                        <RichText
                          text={m.status === 'streaming' ? (stream[m.id] ?? '') : m.text}
                          onSource={source}
                        />
                      )}
                      {m.role === 'assistant' &&
                        m.status === 'complete' &&
                        m.memoryWarnings?.map((warning, i) => (
                          <p key={i} className="small muted" role="status">
                            {warning}
                          </p>
                        ))}
                      {m.role === 'assistant' && m.status === 'complete' && (
                        <MessageMemories message={m} onSource={source} />
                      )}{' '}
                      {m.status === 'complete' && m.memoryReceipt && (
                        <div className="memory-receipt" role="status">
                          <strong>
                            {m.memoryReceipt.undone
                              ? '本次记忆更新已撤销'
                              : `已${m.memoryReceipt.changed.every((c) => !c.after.active) ? '停用' : m.memoryReceipt.changed.some((c) => c.before) ? '更新' : '记住'} ${m.memoryReceipt.changed.length} 条记忆`}
                          </strong>
                          <details>
                            <summary>查看内容</summary>
                            {m.memoryReceipt.changed.map((c) => (
                              <p key={c.id}>{c.after.text}</p>
                            ))}
                          </details>
                          {!m.memoryReceipt.undone && (
                            <button
                              className="text-button"
                              onClick={() => run('chat:undoMemory', { id: m.id }).catch(() => {})}
                            >
                              撤销本次更新
                            </button>
                          )}
                        </div>
                      )}
                      {m.status === 'complete' && m.goalProposalId && (
                        <div className="memory-receipt">
                          <p>这份回答附有饮食目标调整草案，采纳后才会生效。</p>
                          <button
                            className="text-button"
                            onClick={() => {
                              setEditTarget(false);
                              setEnergySection('targets');
                              setPage('energy');
                            }}
                          >
                            查看目标调整建议
                          </button>
                        </div>
                      )}
                      {m.status === 'complete' && m.trainingDraft && (
                        <div className="training-draft-link">
                          <p>这段训练尚未由首页对话入档。</p>
                          <button
                            className="button secondary"
                            onClick={() => {
                              setDraftText(m.trainingDraft!);
                              setAdd('training');
                            }}
                          >
                            去记训练
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                  <div ref={end} />
                </div>
                <div className="composer-area">
                  {!connected && (
                    <button className="connection-prompt" onClick={() => setPage('settings')}>
                      <span className="connection-dot" />
                      <span>先连接 AI，记录可以照常保存。</span>
                      <ArrowUpRight size={15} />
                    </button>
                  )}
                  <div className="composer">
                    <textarea
                      ref={input}
                      aria-label="向健康助理提问"
                      rows={2}
                      placeholder="最近练得怎么样？今天这种状态适合怎么安排？"
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          send();
                        }
                      }}
                    />
                    <div className="composer-bottom">
                      <span>
                        {snapshot.settings.provider === 'chatgpt'
                          ? 'ChatGPT 订阅'
                          : snapshot.settings.provider === 'gemini'
                            ? 'Gemini 免费 API'
                            : 'DeepSeek API'}
                        {busy && analysisId ? ' · 正在整理记录' : ''}
                      </span>
                      {busy ? (
                        <button
                          className="send-button"
                          aria-label="取消分析"
                          onClick={() => run('chat:cancel').catch(() => {})}
                        >
                          <Square size={16} />
                        </button>
                      ) : (
                        <button
                          className="send-button"
                          aria-label="发送问题"
                          disabled={!question.trim()}
                          onClick={() => send()}
                        >
                          <ArrowUp size={19} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="composer-caption">
                    <span>只使用相关记录；信息不足时会继续问你。</span>
                    {snapshot.conversationStart && (
                      <button className="text-button" onClick={() => setShowHistory(!showHistory)}>
                        {showHistory ? '回到当前对话' : '查看历史对话'}
                      </button>
                    )}
                  </div>
                </div>
              </section>
              <aside className="today-panel">
                <div className="today-heading">
                  <h2>最近的线索</h2>
                  <span>{snapshot.summary?.total ?? active.length} 条记录</span>
                </div>
                <div className="today-number">
                  <span>最近一次体重</span>
                  <strong>
                    {latestWeight?.weightKg ?? '—'}
                    <small> kg</small>
                  </strong>
                  <span>{latestWeight ? `${fmtDate(latestWeight.time)} 测量` : '还没有体重记录'}</span>
                </div>
                <div className="analysis-shortcut">
                  <button
                    className="button secondary weekly-review"
                    disabled={busy}
                    onClick={() =>
                      send('请做本周复盘。列出已完成的训练和记录缺口，给出下周滚动计划及三至五项调整。')
                    }
                  >
                    本周复盘
                  </button>
                  <div>
                    <Sparkles size={18} />
                    <strong>{pending} 条等待分析</strong>
                  </div>
                  <p>点击下方按钮整理新记录，也会补全旧餐食中尚未计入的营养估算。</p>
                  <button className="button secondary" disabled={!pending || busy} onClick={analyzePending}>
                    {busy
                      ? analysisProgress
                        ? `正在分析 ${analysisProgress.index}／${analysisProgress.total}`
                        : '分析进行中'
                      : `分析 ${pending} 条新记录`}
                  </button>
                </div>
                <AnalysisBatchNotice
                  busy={busy}
                  progress={analysisProgress}
                  result={analysisReceipt}
                  records={snapshot.records}
                  onSource={source}
                  onCancel={() => run('chat:cancel').catch(() => {})}
                  onRetry={analyzePending}
                />
                <>
                  {needsInfoCount > 0 && (
                    <div className="followup-shortcut">
                      <strong>{needsInfoCount} 条记录等你补充</strong>
                      <p>
                        {needsInfo[0]?.analysis?.questions[0] ?? '打开待补充记录回答问题后即可计入统计。'}
                      </p>
                      {needsInfoTargetId && (
                        <button className="button primary" onClick={() => source(needsInfoTargetId)}>
                          回答待补充问题
                        </button>
                      )}
                      <button
                        className="text-button"
                        onClick={() => {
                          setPage('records');
                          setRecordDate('');
                          setFilter('needs_info');
                        }}
                      >
                        查看全部待补充
                      </button>
                    </div>
                  )}
                </>
                <div className="timeline-heading">
                  <span>今天</span>
                  <small>{visible.length} 条</small>
                </div>
                <div className="mini-timeline">
                  {(visible.length ? visible : active.slice(0, 4)).slice(0, 5).map((r) => (
                    <button key={r.id} onClick={() => source(r.id)}>
                      <IconBadge kind={r.kind} />
                      <div>
                        <strong>
                          {r.kind === 'body' && r.body?.weightKg
                            ? `${r.body.weightKg} kg`
                            : r.text.split('\n')[0] || '照片记录'}
                        </strong>
                        <small>{fmtDate(r.occurredAt, true)}</small>
                      </div>
                    </button>
                  ))}
                  {!active.length && <p>一顿饭、一次训练，或者一句“今天有点累”。都可以从这里开始。</p>}
                </div>
                <button className="text-button" onClick={allRecords}>
                  查看全部记录 <ArrowUpRight size={14} />
                </button>
                <div className="today-footnote">
                  不需要一次记录完所有事。
                  <br />
                  先留下你最在意的变化。
                </div>
              </aside>
            </div>
          )}
          {page === 'records' && (
            <div className="page-scroll records-page">
              <div className="page-heading">
                <div>
                  <h1>记录</h1>
                </div>
                <div className="button-row">
                  <button className="button secondary" onClick={() => setHistoryImport(true)}>
                    <FileInput size={16} />
                    导入笔记
                  </button>
                  <button
                    className="button secondary"
                    onClick={() =>
                      run('record:importFiles')
                        .then((n) => setToast(`已导入 ${n} 条记录`))
                        .catch(() => {})
                    }
                  >
                    导入文件
                  </button>
                </div>
              </div>
              <div className="date-filter">
                <label className="field">
                  按日期查看
                  <input
                    type="date"
                    aria-label="记录日期"
                    value={recordDate}
                    onChange={(e) => setRecordDate(e.target.value)}
                  />
                </label>
                {recordDate && (
                  <>
                    <strong>
                      {recordDate} · {listedRecords.length} 条记录
                    </strong>
                    <button className="text-button" onClick={() => setRecordDate('')}>
                      查看所有日期
                    </button>
                  </>
                )}
              </div>
              <div className="records-toolbar">
                <div className="filter-tabs">
                  {[
                    ['all', '全部'],
                    ...Object.entries(kinds).map(([k, v]) => [k, v.label]),
                    ['needs_info', `待补充 ${needsInfoCount}`],
                  ].map(([k, label]) => (
                    <button key={k} className={filter === k ? 'selected' : ''} onClick={() => setFilter(k)}>
                      {label}
                    </button>
                  ))}
                </div>
                <label className="search">
                  <Search size={16} />
                  <input
                    aria-label="搜索记录"
                    placeholder="搜索动作、菜名或一句话"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
              </div>
              <div className="records-list">
                {listedRecords.map((r) => (
                  <RecordRow key={r.id} record={r} onClick={() => source(r.id)} />
                ))}
                {snapshot.records.length > 0 && !listedRecords.length && (
                  <div className="empty-state">
                    <Check size={30} />
                    <h3>
                      {recordDate
                        ? `${recordDate} 没有符合条件的记录`
                        : filter === 'needs_info'
                          ? '目前没有待补充的记录'
                          : '没有找到符合条件的记录'}
                    </h3>
                    <button className="text-button" onClick={allRecords}>
                      查看全部记录
                    </button>
                  </div>
                )}
                {!snapshot.records.length && (
                  <div className="empty-state">
                    <BookOpen size={36} />
                    <h3>每一条记录，都会让建议更具体。</h3>
                    <p>拍照、粘贴训练笔记，或者记下今天的感受。</p>
                    <button className="button primary" onClick={() => setAdd('training')}>
                      添加第一条记录
                    </button>
                  </div>
                )}
                {recordPage.next && (
                  <button className="button secondary" onClick={() => loadMoreRecords()}>
                    加载更多记录
                  </button>
                )}
              </div>
              <label className="check muted small">
                <input
                  type="checkbox"
                  checked={showDeleted}
                  onChange={(e) => setShowDeleted(e.target.checked)}
                />
                显示已移除的记录
              </label>
            </div>
          )}
          {page === 'energy' && (
            <div className="page-scroll energy-page">
              <EnergyDashboard
                overview={energyOverview}
                date={energyDate}
                onAddSteps={setStepsDate}
                section={energySection}
                error={energyError}
                onRetry={() => refresh(['energy'])}
                onCalibration={async (action) => {
                  await run(action === 'apply' ? 'energy:calibrationApply' : 'energy:calibrationReset');
                  await refresh(['energy']);
                }}
                onDay={(day) => {
                  setEnergyDate(day);
                  setEditTarget(false);
                }}
                onSection={(section) => {
                  setEditTarget(false);
                  setEnergySection(energySection === section ? null : section);
                }}
              />
              {energySection && (
                <div id="energy-detail-panel" className="dashboard-detail" ref={detailPanel}>
                  <Energy
                    section={energySection}
                    date={energyDate}
                    setDate={setEnergyDate}
                    onOpenDay={() => setEnergySection('check')}
                    editTarget={editTarget}
                    onTargetHandled={() => setEditTarget(false)}
                    snapshot={snapshot}
                    run={run}
                    busy={busy}
                    onSource={source}
                    onAsk={(text) => {
                      setPage('assistant');
                      send(text);
                    }}
                  />
                </div>
              )}
            </div>
          )}
          {page === 'trends' && (
            <Trends
              records={active}
              onSource={source}
              run={run}
              busy={busy}
              timezone={zone}
              rules={snapshot.exerciseRules ?? undefined}
              aliases={snapshot.exerciseAliases ?? undefined}
            />
          )}
          {page === 'profile' && (
            <Profile snapshot={snapshot} run={run} onEdit={setMemory} onSource={source} />
          )}
          {page === 'settings' && <SettingsPage snapshot={snapshot} run={run} onSource={source} />}
        </div>
        {stepsDate && energyOverview && (
          <StepsEntry
            date={stepsDate}
            overview={energyOverview}
            timezone={zone}
            run={run}
            onClose={() => setStepsDate(null)}
          />
        )}{' '}
        {toast && (
          <div className="toast" role="status">
            <span>{toast}</span>
            <button aria-label="关闭提示" className="icon-button" onClick={() => setToast('')}>
              <X size={16} />
            </button>
          </div>
        )}
        {add && (
          <AddRecord
            kind={add}
            run={run}
            initialText={draftText}
            onClose={() => {
              setAdd(null);
              setDraftText('');
            }}
          />
        )}{' '}
        {current && (
          <RecordDetail
            key={current.id}
            record={current}
            commonDishes={detailDishes}
            run={run}
            onClose={() => {
              sourceSequence.current++;
              setSelected(null);
            }}
            busy={busy}
            analysisState={
              queuedAnalysisIds.includes(current.id)
                ? 'queued'
                : analysisId === current.id
                  ? 'running'
                  : undefined
            }
            onFeedback={(id) => {
              setSelected(null);
              setPage('assistant');
              send(
                `请针对[记录:${id}]给训练后的即时反馈：用表格整理、给关键指标和同部位可比记录的对比，提出下次调整并说明下一次力量训练部位。`,
              );
            }}
          />
        )}{' '}
        {memory && (
          <MemoryEditor value={memory} run={run} onSource={source} onClose={() => setMemory(null)} />
        )}{' '}
        {selectedMessage && (
          <Modal title="对话依据" onClose={() => setSelectedMessage(null)}>
            <div className="modal-body">
              {detailMessage ? (
                <>
                  <p className="small muted">{fmtDate(detailMessage!.createdAt, true)}</p>
                  <div className="original-text">{detailMessage!.text}</div>
                </>
              ) : (
                <p>这条对话依据当前不可用。</p>
              )}
            </div>
          </Modal>
        )}
        {historyImport && <HistoryImport run={run} onClose={() => setHistoryImport(false)} />}
      </div>
    </TimeZoneContext.Provider>
  );
}
