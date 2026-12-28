import { isEstimatedNutrition } from '../shared/food';
import { calendarDay, journalDay, dateParts, atTime } from '../shared/dates';
import { Markdown } from './Markdown';
import { useEffect, useRef, createContext, useContext, type ReactNode } from 'react';
import { X, Utensils, Dumbbell, Scale, NotebookPen, ArrowUpRight } from 'lucide-react';
import type { HealthRecord, RecordKind, Ingredient } from '../shared/types';
export const kinds: Record<RecordKind, { label: string; Icon: typeof X; className: string }> = {
  meal: { label: '饮食', Icon: Utensils, className: 'meal' },
  training: { label: '训练', Icon: Dumbbell, className: 'training' },
  body: { label: '身体', Icon: Scale, className: 'body' },
  note: { label: '随手记', Icon: NotebookPen, className: 'note' },
};
export const kindNames = { meal: '记一餐', training: '记训练', body: '记身体', note: '随手记' };
export const TimeZoneContext = createContext('Asia/Shanghai');
export const useDateFormat = (override?: string) => {
  const zone = useContext(TimeZoneContext);
  return (iso: string, detail = false) => formatDate(iso, detail, override ?? zone);
};
export const formatDate = (iso: string, detail = false, zone = 'Asia/Shanghai') =>
  new Intl.DateTimeFormat('zh-CN', {
    timeZone: zone,
    month: 'numeric',
    day: 'numeric',
    ...(detail ? ({ hour: '2-digit', minute: '2-digit' } as const) : {}),
  }).format(new Date(iso));
export const localInput = (date = new Date(), zone = 'Asia/Shanghai') => {
  const p = dateParts(date.toISOString(), zone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};
export function inputInstant(value: string, zone: string) {
  const [day, time] = value.split('T'),
    [hour, minute] = (time ?? '').split(':').map(Number);
  const iso = atTime(day, hour, minute, zone);
  if (!iso) throw new Error('发生时间无效或处于时区跳时，请选择其他时刻');
  return iso;
}
export const range = (v: { low: number; high: number } | null | undefined, precision = 0) =>
  v ? `${v.low.toFixed(precision)}–${v.high.toFixed(precision)}` : '未估算';
export const nutritionSource = (i: Ingredient) =>
  i.excludedFromTotal
    ? '已在整道菜中计入'
    : i.nutrition
      ? i.nutrition.reference ? '品牌资料估算' : !isEstimatedNutrition(i.nutrition)
        ? '包装标示'
        : '同类食物估算'
      : i.foodId
        ? `食材库 FDC ${i.foodId}`
        : '待补全估算';
export function IconBadge({ kind }: { kind: RecordKind }) {
  const { Icon, className } = kinds[kind];
  return (
    <span className={`icon-badge ${className}`}>
      <Icon size={18} />
    </span>
  );
}
export function Status({ record: r }: { record: HealthRecord }) {
  const pending = !!r.analysisPending;
  return (
    <span
      title={r.analysisError}
      className={`status ${r.deleted ? 'muted' : pending ? (r.analysisError ? 'needs_info' : 'pending') : r.status}`}
    >
      {r.deleted
        ? '已移除'
        : pending
          ? r.analysisError
            ? '分析未完成'
            : '待分析'
          : r.status === 'pending'
            ? '待分析'
            : r.status === 'needs_info'
              ? '待补充'
              : '已整理'}
    </span>
  );
}
export function Modal({
  title,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null),
    closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const prior = document.activeElement as HTMLElement;
    const node = ref.current!;
    if (!node.contains(document.activeElement)) {
      const focus =
        node.querySelector<HTMLElement>(
          '[autofocus],.modal-body input,.modal-body textarea,.modal-body select,.modal-body button',
        ) ?? node.querySelector<HTMLElement>('input,textarea,select,button');
      focus?.focus();
    }
    const key = (e: KeyboardEvent) => {
      const modals = document.querySelectorAll('.modal');
      if (modals.length && modals[modals.length - 1] !== node) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
      }
      if (e.key === 'Tab') {
        const items = [
          ...node.querySelectorAll<HTMLElement>(
            'button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex="0"]',
          ),
        ].filter((e) => e.offsetParent !== null);
        const first = items[0],
          last = items.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      prior?.focus();
    };
  }, []);
  return (
    <div
      className="modal-shade"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className={`modal ${wide ? 'wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <h2>{title}</h2>
          <button className="icon-button modal-close" onClick={onClose} aria-label="关闭" title="关闭（Esc）">
            <X size={20} />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}
export function RecordRow({ record: r, onClick }: { record: HealthRecord; onClick: () => void }) {
  const zone = useContext(TimeZoneContext);
  const fmtDate = useDateFormat();
  return (
    <button className="record-row" onClick={onClick}>
      <IconBadge kind={r.kind} />
      <span className="record-copy">
        <span className="record-title">
          {r.kind === 'body' && r.body
            ? [
                r.body.weightKg ? `${r.body.weightKg} kg` : '',
                r.body.waistCm ? `腰围 ${r.body.waistCm} cm` : '',
                r.body.bodyFatPercent !== undefined ? `体脂率 ${r.body.bodyFatPercent}%` : '',
              ]
                .filter(Boolean)
                .join(' / ')
            : r.text.split('\n')[0] || '照片记录'}
        </span>
        <span className="record-meta">
          {fmtDate(r.occurredAt, true)}
          {calendarDay(r.occurredAt, zone) !== journalDay(r.occurredAt, zone)
            ? ` · 归入 ${journalDay(r.occurredAt, zone)}`
            : ''}
          {r.timeSource ? ' · 时间待确认' : r.dateResolution ? ' · 按原文日期' : ''}　{kinds[r.kind].label}　
          {r.attachments.length > 0 ? `${r.attachments.length} 张照片` : ''}
          {r.source === '示例数据' ? '　示例' : ''}
        </span>
        {r.status === 'needs_info' && (
          <span className="record-question">
            {r.analysis?.questions[0] ?? '请补充这次测量的体重、腰围或体脂率'}
          </span>
        )}
      </span>
      {r.status === 'needs_info' && !r.analysisPending && !r.analysisError && !r.deleted ? (
        <span className="record-followup">
          补充信息 <ArrowUpRight size={14} />
        </span>
      ) : (
        <Status record={r} />
      )}
      <ArrowUpRight size={15} className="row-arrow" />
    </button>
  );
}
export function RichText({ text, onSource }: { text: string; onSource: (id: string) => void }) {
  return <Markdown text={text} onSource={onSource} />;
}
export function SparkChart({
  points,
  unit,
  label,
}: {
  points: { date: string; value: number; id?: string }[];
  unit: string;
  label: string;
}) {
  const fmtDate = useDateFormat();
  if (!points.length) return <div className="chart-empty">记录后，这里会出现{label}趋势。</div>;
  const values = points.map((x) => x.value),
    lo = Math.min(...values),
    hi = Math.max(...values),
    pad = Math.max((hi - lo) * 0.25, unit === 'kg' ? 0.3 : 1);
  const min = lo - pad,
    max = hi + pad;
  const W = 700,
    H = 195,
    L = 48,
    R = 18,
    T = 20,
    B = 30;
  const start = Date.parse(points[0].date),
    end = Date.parse(points.at(-1)!.date);
  const px = (date: string) =>
    L + (end === start ? 0.5 : (Date.parse(date) - start) / (end - start)) * (W - L - R);
  const py = (v: number) => T + ((max - v) / (max - min)) * (H - T - B);
  const line = points.map((p, i) => `${i ? 'L' : 'M'} ${px(p.date)} ${py(p.value)}`).join(' ');
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="spark-chart"
      role="img"
      aria-label={`${label}，${points.length} 次记录，最早 ${values[0]} ${unit}，最近 ${values.at(-1)} ${unit}`}
    >
      <defs>
        <linearGradient id={`fill-${label}`} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#3e8575" stopOpacity=".14" />
          <stop offset="1" stopColor="#3e8575" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0, 0.5, 1].map((t) => {
        const v = min + (max - min) * t,
          y = py(v);
        return (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y} y2={y} stroke="#e3ebe7" strokeDasharray="3 5" />
            <text x={L - 10} y={y + 4} textAnchor="end" fill="#71857d" fontSize="11">
              {v.toFixed(unit === 'kg' ? 1 : 0)}
            </text>
          </g>
        );
      })}
      {points.length > 1 && (
        <path
          d={`${line} L ${px(points.at(-1)!.date)} ${H - B} L ${px(points[0].date)} ${H - B} Z`}
          fill={`url(#fill-${label})`}
        />
      )}
      <path d={line} fill="none" stroke="#2c7564" strokeWidth="2.5" strokeLinejoin="round" />
      {points.map((p, i) => (
        <circle
          key={i}
          cx={px(p.date)}
          cy={py(p.value)}
          r={i === points.length - 1 ? 4.5 : 3}
          fill="#fff"
          stroke="#2c7564"
          strokeWidth="2"
        >
          <title>
            {p.date}：{p.value} {unit}
          </title>
        </circle>
      ))}
      <text x={L} y={H - 4} fill="#71857d" fontSize="11">
        {fmtDate(points[0].date)}
      </text>
      <text x={W - R} y={H - 4} textAnchor="end" fill="#71857d" fontSize="11">
        {fmtDate(points.at(-1)!.date)}
      </text>
    </svg>
  );
}
