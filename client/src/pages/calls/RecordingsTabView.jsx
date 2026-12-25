import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Disc,
  Download,
  Eye,
  PhoneIncoming,
  PhoneOutgoing,
  Search,
  X
} from 'lucide-react';
import { EmptyState, FriendlyErrorNotice, SkeletonTable } from '../../components/UI.jsx';
import CallRecordingPlayer from './CallRecordingPlayer.jsx';
import { apiFetch, apiRawFetch, formatDateTime } from '../../lib/api.js';
import { formatHumanDuration, formatRecordingReason, humanizeError, maskPhoneDisplay } from '../../lib/friendlyErrors.js';

export default function RecordingsTabView({
  dateFilter,
  user,
  uiMode = 'simple',
  includeTests = false,
  refreshKey = 0,
  onOpenCallDrawer
}) {
  const isSalesExec = user?.role === 'agent';

  const [recordings, setRecordings] = useState([]);
  const [counts, setCounts] = useState({ total: 0, stored: 0, blocked: 0 });
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [direction, setDirection] = useState('all');
  const [availability, setAvailability] = useState('all');
  const [downloadingId, setDownloadingId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [dateFilter.preset, dateFilter.dateFrom, dateFilter.dateTo]);

  const abortRef = useRef(null);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(pageSize)
      });
      if (!includeTests && uiMode === 'simple') params.set('channel', 'telecom');
      if (debouncedQ) params.set('q', debouncedQ);
      if (direction !== 'all') params.set('direction', direction);
      if (availability !== 'all') params.set('status', availability);
      if (dateFilter.preset && dateFilter.preset !== 'all') {
        params.set('preset', dateFilter.preset);
        if (dateFilter.preset === 'custom') {
          if (dateFilter.dateFrom) params.set('dateFrom', dateFilter.dateFrom);
          if (dateFilter.dateTo) params.set('dateTo', dateFilter.dateTo);
        }
      }
      const res = await apiFetch(`/api/recordings?${params.toString()}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setRecordings(res.recordings || []);
      setTotal(Number(res.total ?? (res.recordings || []).length));
      setTotalPages(Math.max(1, Number(res.totalPages || 1)));
      if (res.counts) setCounts(res.counts);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      setError(humanizeError(err));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [page, pageSize, debouncedQ, direction, availability, dateFilter, includeTests, uiMode, refreshKey]);

  useEffect(() => {
    load();
    return () => abortRef.current?.abort();
  }, [load]);

  const handleDownload = async (rec) => {
    if (!rec.downloadUrl) return;
    setDownloadingId(rec.recordingId);
    setError(null);
    try {
      const res = await apiRawFetch(rec.downloadUrl);
      if (!res.ok) {
        const msg = await res.json().catch(() => ({}));
        throw new Error(msg.error || 'Could not download this recording.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `call-${rec.callId || rec.recordingId}.wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setDownloadingId('');
    }
  };

  return (
    <div className="space-y-4">
      {error && <FriendlyErrorNotice error={error} showAdvanced={uiMode === 'advanced'} onDismiss={() => setError(null)} />}

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
        {/* Toolbar */}
        <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            <div className="relative flex-1 min-w-[210px] max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search customer name or mobile number"
                className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs focus:border-teal-500 focus:outline-none"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              aria-label="Filter direction"
              value={direction}
              onChange={(e) => { setDirection(e.target.value); setPage(1); }}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
            >
              <option value="all">All Directions</option>
              <option value="inbound">Incoming</option>
              <option value="outbound">Outgoing</option>
            </select>

            <select
              aria-label="Filter recording status"
              value={availability}
              onChange={(e) => { setAvailability(e.target.value); setPage(1); }}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
            >
              <option value="all">All Recording Records ({counts.total})</option>
              <option value="playable">Playable Audio Only ({counts.stored})</option>
              <option value="blocked_no_consent">Skipped — Consent Not Confirmed ({counts.blocked})</option>
            </select>
          </div>
        </div>

        {loading ? (
          <div className="p-4"><SkeletonTable rows={6} cols={6} /></div>
        ) : recordings.length === 0 ? (
          <EmptyState
            icon={Disc}
            title="No recordings match these filters"
            description={
              availability === 'playable' && counts.blocked > 0
                ? 'Audio files are only stored when customer recording consent is confirmed. Switch to "All Recording Records" to review consent-skipped records.'
                : 'Try broadening your search or date range.'
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50/90 dark:bg-slate-950/60 text-slate-500 uppercase text-[10px] tracking-wide border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Phone Number</th>
                  <th className="px-4 py-3">Direction</th>
                  <th className="px-4 py-3">Recording Date (IST)</th>
                  <th className="px-4 py-3">Duration</th>
                  <th className="px-4 py-3">Playback</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {recordings.map((rec) => {
                  const isIncoming = rec.direction === 'inbound';
                  const phoneDisplay = rec.phone ? (isSalesExec ? maskPhoneDisplay(rec.phone) : rec.phone) : '—';
                  return (
                    <tr key={rec.recordingId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white">
                        {rec.customerName || 'Caller'}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {phoneDisplay}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                          isIncoming
                            ? 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800'
                            : 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800'
                        }`}>
                          {isIncoming ? <PhoneIncoming className="w-3 h-3" /> : <PhoneOutgoing className="w-3 h-3" />}
                          {isIncoming ? 'Incoming' : 'Outgoing'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {formatDateTime(rec.startedAt)}
                      </td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {formatHumanDuration(rec.durationSeconds)}
                      </td>
                      <td className="px-4 py-3 min-w-[260px]">
                        {rec.hasAudio ? (
                          <CallRecordingPlayer
                            url={rec.playbackUrl}
                            downloadUrl={rec.downloadUrl}
                            filename={`call-${rec.callId}.wav`}
                            knownDuration={rec.durationSeconds}
                            canDownload={false}
                            compact
                          />
                        ) : (
                          <span className="text-[11px] text-slate-500">
                            {formatRecordingReason(rec)}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={!rec.hasAudio || downloadingId === rec.recordingId}
                            onClick={() => handleDownload(rec)}
                            title={rec.hasAudio ? 'Download Recording' : 'Audio file unavailable'}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50 disabled:opacity-30"
                          >
                            <Download className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenCallDrawer?.(rec.callId, 'recording')}
                            title="View Call Details"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {total > 0 && (
          <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
            <div className="flex items-center gap-2">
              <span>Show</span>
              <select
                value={pageSize}
                onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-semibold"
              >
                {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              <span>of <strong>{total}</strong> recordings · Showing <strong>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)}</strong></span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold disabled:opacity-40"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Prev
              </button>
              <span className="px-2 font-semibold">Page {page} of {totalPages}</span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold disabled:opacity-40"
              >
                Next <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
