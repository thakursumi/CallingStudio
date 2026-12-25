import { useMemo, useState } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight, Clock, PhoneForwarded } from 'lucide-react';
import { Card } from '../../components/UI.jsx';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function parseDateKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0));
}

function toKey(dateObj) {
  const y = dateObj.getUTCFullYear();
  const m = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(key, days) {
  const d = parseDateKey(key);
  d.setUTCDate(d.getUTCDate() + days);
  return toKey(d);
}

function eventColorClass(ev) {
  if (ev.status === 'completed') {
    return 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-800';
  }
  if (ev.schedulingState === 'overdue') {
    return 'bg-rose-50 text-rose-800 border-rose-300 dark:bg-rose-950/60 dark:text-rose-200 dark:border-rose-800';
  }
  if (ev.isSeniorExecutive) {
    return 'bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-200 dark:border-indigo-800';
  }
  if (ev.priority === 'high') {
    return 'bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800';
  }
  return 'bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/50 dark:text-teal-200 dark:border-teal-800';
}

export default function FollowupCalendarView({
  todayIst = '',
  timedEvents = [],
  dateOnlyEvents = [],
  unscheduledQueue = [],
  onOpenTask,
  onReschedule
}) {
  const [calMode, setCalMode] = useState('week'); // 'day' | 'week' | 'month'
  const [anchorDate, setAnchorDate] = useState(() => todayIst || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()));

  const timedByDay = useMemo(() => {
    const map = new Map();
    for (const ev of timedEvents) {
      const list = map.get(ev.scheduledDateIso) || [];
      list.push(ev);
      map.set(ev.scheduledDateIso, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => String(a.scheduledTime || '').localeCompare(String(b.scheduledTime || '')));
    }
    return map;
  }, [timedEvents]);

  const dateOnlyByDay = useMemo(() => {
    const map = new Map();
    for (const ev of dateOnlyEvents) {
      const list = map.get(ev.scheduledDateIso) || [];
      list.push(ev);
      map.set(ev.scheduledDateIso, list);
    }
    return map;
  }, [dateOnlyEvents]);

  const anchorObj = parseDateKey(anchorDate);
  const anchorDow = anchorObj.getUTCDay();

  const visibleDays = useMemo(() => {
    if (calMode === 'day') return [anchorDate];
    if (calMode === 'week') {
      const start = addDays(anchorDate, -anchorDow);
      return Array.from({ length: 7 }, (_, i) => addDays(start, i));
    }
    // Month grid (35 or 42 days)
    const firstOfMonth = `${anchorDate.slice(0, 7)}-01`;
    const firstDow = parseDateKey(firstOfMonth).getUTCDay();
    const gridStart = addDays(firstOfMonth, -firstDow);
    return Array.from({ length: 35 }, (_, i) => addDays(gridStart, i));
  }, [calMode, anchorDate, anchorDow]);

  const stepCalendar = (dir) => {
    if (calMode === 'day') setAnchorDate(addDays(anchorDate, dir));
    else if (calMode === 'week') setAnchorDate(addDays(anchorDate, dir * 7));
    else {
      const d = parseDateKey(`${anchorDate.slice(0, 7)}-15`);
      d.setUTCMonth(d.getUTCMonth() + dir);
      setAnchorDate(toKey(d));
    }
  };

  const titleLabel = calMode === 'day'
    ? `${WEEKDAYS[anchorDow]}, ${Number(anchorDate.slice(8, 10))} ${MONTHS[anchorObj.getUTCMonth()]} ${anchorObj.getUTCFullYear()}`
    : `${MONTHS[anchorObj.getUTCMonth()]} ${anchorObj.getUTCFullYear()}`;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <div className="xl:col-span-9 space-y-3">
        <Card className="p-4 space-y-4">
          {/* Calendar Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => stepCalendar(-1)}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                aria-label="Previous"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setAnchorDate(todayIst || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()))}
                className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => stepCalendar(1)}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                aria-label="Next"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white ml-1">{titleLabel}</h3>
              <span className="text-[11px] text-slate-400 hidden sm:inline">Asia/Kolkata (IST)</span>
            </div>

            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-0.5 text-xs">
              {[
                { id: 'day', label: 'Day' },
                { id: 'week', label: 'Week' },
                { id: 'month', label: 'Month' }
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setCalMode(m.id)}
                  className={`px-3 py-1 rounded-md font-semibold transition ${
                    calMode === m.id ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-xs' : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Legend */}
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-teal-500" /> Scheduled</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> Overdue</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-amber-500" /> High Priority</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-indigo-500" /> Senior Executive</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> Completed</span>
          </div>

          {/* Day / Week / Month Grid */}
          {calMode === 'day' ? (
            <div className="space-y-3">
              {/* Date-only tasks for this day */}
              {(dateOnlyByDay.get(anchorDate) || []).length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900 space-y-2">
                  <div className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                    Date Only — Time Not Confirmed ({(dateOnlyByDay.get(anchorDate) || []).length})
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {(dateOnlyByDay.get(anchorDate) || []).map((ev) => (
                      <div key={ev.followUpId} className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 text-xs ${eventColorClass(ev)}`}>
                        <button type="button" onClick={() => onOpenTask?.(ev)} className="text-left min-w-0 flex-1">
                          <div className="font-semibold truncate">{ev.customerName}</div>
                          <div className="text-[11px] opacity-80 truncate">{ev.reason || ev.followUpTypeLabel}</div>
                        </button>
                        <button
                          type="button"
                          onClick={() => onReschedule?.(ev)}
                          title="Set confirmed time"
                          className="p-1 rounded hover:bg-black/5 shrink-0"
                        >
                          <CalendarClock className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Confirmed Time Entries */}
              <div className="space-y-2">
                <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Confirmed Time Slots</div>
                {(timedByDay.get(anchorDate) || []).length === 0 ? (
                  <div className="p-6 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                    No follow-ups with confirmed times on this day.
                  </div>
                ) : (
                  (timedByDay.get(anchorDate) || []).map((ev) => (
                    <div key={ev.followUpId} className={`p-3 rounded-xl border flex items-center justify-between gap-3 text-xs ${eventColorClass(ev)}`}>
                      <button type="button" onClick={() => onOpenTask?.(ev)} className="text-left min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-bold font-mono">{ev.scheduledTimeDisplay}</span>
                          <span className="font-semibold truncate">{ev.customerName}</span>
                          {ev.isSeniorExecutive && <PhoneForwarded className="w-3 h-3 shrink-0" />}
                        </div>
                        <div className="text-[11px] opacity-85 truncate">{ev.reason || ev.followUpTypeLabel} · {ev.assignedExecutive}</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onReschedule?.(ev)}
                        className="px-2.5 py-1 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-current/20 text-[11px] font-semibold shrink-0"
                      >
                        Reschedule
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-7 gap-1.5">
              {WEEKDAYS.map((wd) => (
                <div key={wd} className="text-center text-[11px] font-bold text-slate-500 py-1">{wd}</div>
              ))}
              {visibleDays.map((dayKey) => {
                const isToday = dayKey === todayIst;
                const isOtherMonth = calMode === 'month' && dayKey.slice(0, 7) !== anchorDate.slice(0, 7);
                const timed = timedByDay.get(dayKey) || [];
                const dateOnly = dateOnlyByDay.get(dayKey) || [];
                return (
                  <div
                    key={dayKey}
                    className={`min-h-[112px] p-1.5 rounded-xl border text-[11px] flex flex-col gap-1 ${
                      isToday
                        ? 'border-teal-500 bg-teal-50/30 dark:bg-teal-950/20'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                    } ${isOtherMonth ? 'opacity-45' : ''}`}
                  >
                    <button
                      type="button"
                      onClick={() => { setAnchorDate(dayKey); setCalMode('day'); }}
                      className={`self-start px-1.5 py-0.5 rounded-md font-bold text-[11px] ${
                        isToday ? 'bg-teal-600 text-white' : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {Number(dayKey.slice(8, 10))}
                    </button>

                    <div className="space-y-1 flex-1 overflow-y-auto max-h-36">
                      {timed.map((ev) => (
                        <button
                          key={ev.followUpId}
                          type="button"
                          onClick={() => onOpenTask?.(ev)}
                          className={`w-full text-left px-1.5 py-1 rounded-md border text-[10px] leading-tight truncate ${eventColorClass(ev)}`}
                          title={`${ev.scheduledTimeDisplay} · ${ev.customerName} — ${ev.reason || ev.followUpTypeLabel}`}
                        >
                          <span className="font-bold">{ev.scheduledTimeDisplay}</span> {ev.customerName}
                        </button>
                      ))}
                      {dateOnly.map((ev) => (
                        <button
                          key={ev.followUpId}
                          type="button"
                          onClick={() => onOpenTask?.(ev)}
                          className={`w-full text-left px-1.5 py-1 rounded-md border border-dashed text-[10px] leading-tight truncate ${eventColorClass(ev)}`}
                          title={`Time not confirmed · ${ev.customerName} — ${ev.reason || ev.followUpTypeLabel}`}
                        >
                          <Clock className="w-2.5 h-2.5 inline mr-0.5" />
                          {ev.customerName}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      {/* Unscheduled Requests Sidebar Queue */}
      <div className="xl:col-span-3">
        <Card className="p-4 space-y-3 h-full">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Unscheduled Queue</h3>
              <p className="text-[11px] text-slate-500">Requests awaiting confirmed date &amp; time</p>
            </div>
            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold">
              {unscheduledQueue.length}
            </span>
          </div>

          {unscheduledQueue.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
              All open requests have scheduled dates.
            </div>
          ) : (
            <div className="space-y-2 max-h-[540px] overflow-y-auto pr-0.5">
              {unscheduledQueue.map((ev) => (
                <div key={ev.followUpId} className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-1.5 text-xs">
                  <button type="button" onClick={() => onOpenTask?.(ev)} className="text-left w-full">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">{ev.customerName}</div>
                    <div className="text-[11px] text-slate-500 line-clamp-2">{ev.reason || ev.followUpTypeLabel}</div>
                  </button>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[10px] font-medium text-amber-700 dark:text-amber-300">Time not confirmed</span>
                    <button
                      type="button"
                      onClick={() => onReschedule?.(ev)}
                      className="text-[11px] font-semibold text-teal-700 dark:text-teal-400 hover:underline inline-flex items-center gap-1"
                    >
                      <CalendarClock className="w-3 h-3" /> Set Date
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
