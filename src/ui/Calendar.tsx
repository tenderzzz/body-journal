import { useLayoutEffect, useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight, ChevronDown, ChevronUp } from 'lucide-react';
import type { HealthRecord } from '../shared/types';
import { journalDay as localDay } from '../shared/dates';
export type CalendarState = { anchor: string; expanded: boolean };
export const shiftDay = (day: string, offset: number) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
export function monday(day: string) {
  const d = new Date(`${day}T12:00:00Z`);
  return shiftDay(day, -((d.getUTCDay() + 6) % 7));
}
export function monthDays(anchor: string) {
  const first = anchor.slice(0, 7) + '-01',
    start = monday(first);
  return Array.from({ length: 42 }, (_, i) => shiftDay(start, i));
}
export function readCalendarState(zone: string): CalendarState {
  try {
    const value = JSON.parse(localStorage.getItem('bodyjournal.calendar') ?? 'null');
    if (value && /^\d{4}-\d{2}-\d{2}$/.test(value.anchor) && Number.isFinite(Date.parse(value.anchor)))
      return { anchor: value.anchor, expanded: !!value.expanded };
  } catch {}
  return { anchor: localDay(new Date().toISOString(), zone), expanded: false };
}
export function JournalCalendar({
  records,
  zone,
  value,
  onChange,
  onSelect,
  counts: providedCounts,
}: {
  counts?: Record<string, number>;
  records: HealthRecord[];
  zone: string;
  value: CalendarState;
  onChange: (v: CalendarState) => void;
  onSelect: (date: string) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null),
    today = localDay(new Date().toISOString(), zone),
    start = monday(value.anchor);
  const counts = useMemo(() => {
    const map = new Map<string, number>(Object.entries(providedCounts ?? {}));
    if (providedCounts) return map;
    for (const r of records)
      if (!r.deleted) {
        const day = localDay(r.occurredAt, zone);
        map.set(day, (map.get(day) ?? 0) + 1);
      }
    return map;
  }, [records, zone, providedCounts]);
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollLeft = viewport.current.clientWidth * 3;
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [start, value.expanded]);
  const update = (anchor: string, expanded = value.expanded) => {
    const next = { anchor, expanded };
    onChange(next);
    try {
      localStorage.setItem('bodyjournal.calendar', JSON.stringify(next));
    } catch {}
  };
  const month = (delta: number) => {
    const d = new Date(value.anchor.slice(0, 7) + '-01T12:00:00Z');
    d.setUTCMonth(d.getUTCMonth() + delta);
    update(d.toISOString().slice(0, 10));
  };
  const dayButton = (date: string, compact = false) => {
    const count = counts.get(date) ?? 0;
    return (
      <button
        key={date}
        aria-label={`查看 ${date} 的 ${count} 条记录`}
        className={`calendar-day ${date === today ? 'today' : ''} ${date.slice(0, 7) !== value.anchor.slice(0, 7) && !compact ? 'outside' : ''}`}
        onClick={() => {
          update(date);
          onSelect(date);
        }}
      >
        <strong>{Number(date.slice(8))}</strong>
        {count ? <small>{count} 条</small> : <small className="empty-day">暂无记录</small>}
      </button>
    );
  };
  return (
    <section className="journal-calendar" aria-label="记录日历">
      <div className="calendar-controls">
        <strong>
          {value.anchor.slice(0, 4)}年{Number(value.anchor.slice(5, 7))}月
        </strong>
        <div>
          <button
            className="icon-button"
            aria-label={value.expanded ? '上个月' : '上一周'}
            onClick={() => (value.expanded ? month(-1) : update(shiftDay(value.anchor, -7)))}
          >
            <ChevronLeft size={16} />
          </button>
          <button className="text-button" onClick={() => update(today)}>
            回到今天
          </button>
          <button
            className="icon-button"
            aria-label={value.expanded ? '下个月' : '下一周'}
            onClick={() => (value.expanded ? month(1) : update(shiftDay(value.anchor, 7)))}
          >
            <ChevronRight size={16} />
          </button>
          <button
            className="text-button calendar-expand"
            aria-expanded={value.expanded}
            onClick={() => update(value.anchor, !value.expanded)}
          >
            {value.expanded ? '收起月历' : '展开月历'}
            {value.expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>
      </div>
      <div className="calendar-weekdays">
        {['一', '二', '三', '四', '五', '六', '日'].map((x) => (
          <span key={x}>{x}</span>
        ))}
      </div>
      {value.expanded ? (
        <div className="calendar-month">{monthDays(value.anchor).map((d) => dayButton(d))}</div>
      ) : (
        <div
          ref={viewport}
          className="calendar-weeks"
          aria-label="左右滚动浏览各周"
          onScroll={() => {
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => {
              const node = viewport.current;
              if (!node?.clientWidth) return;
              const page = Math.round(node.scrollLeft / node.clientWidth);
              if (page !== 3) update(shiftDay(start, (page - 3) * 7));
            }, 160);
          }}
        >
          {Array.from({ length: 7 }, (_, week) => (
            <div className="calendar-week" key={shiftDay(start, (week - 3) * 7)}>
              {Array.from({ length: 7 }, (_, day) => dayButton(shiftDay(start, (week - 3) * 7 + day), true))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
