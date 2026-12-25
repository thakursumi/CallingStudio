import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  PhoneForwarded,
  PhoneOutgoing,
  Search,
  X
} from 'lucide-react';
import { EmptyState, FriendlyErrorNotice, SkeletonTable, StatusNotice } from '../../components/UI.jsx';
import { HUMAN_TRANSFER_BADGE } from './CallHistoryDrawer.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { formatHumanDuration, humanizeError, maskPhoneDisplay } from '../../lib/friendlyErrors.js';

function mapTransferBadge(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'connected_to_executive') return HUMAN_TRANSFER_BADGE.connected;
  if (s === 'transfer_attempted') return HUMAN_TRANSFER_BADGE.connecting;
  if (s === 'requested') return HUMAN_TRANSFER_BADGE.requested;
  if (s === 'no_answer') return HUMAN_TRANSFER_BADGE.unanswered;
  if (s === 'failed') return HUMAN_TRANSFER_BADGE.failed;
  return HUMAN_TRANSFER_BADGE.outcome_not_confirmed;
}

export default function HumanTransfersTabView({
  dateFilter,
  user,
  uiMode = 'simple',
  refreshKey = 0,
  onOpenCallDrawer,
  onCallAgain,
  onRefreshParent
}) {
  const role = user?.role || 'agent';
  const isSalesExec = role === 'agent';
  const canManage = role === 'admin' || role === 'manager';

  const [transfers, setTransfers] = useState([]);
  const [summary, setSummary] = useState({
    totalRequests: 0,
    connected: 0,
    failedOrUnanswered: 0,
    pendingConfirmation: 0,
    callbacksRequired: 0
  });
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [callbackOnly, setCallbackOnly] = useState(false);

  const [loading, setLoading] = useState(true);
  const [actionId, setActionId] = useState('');
  const [notice, setNotice] = useState('');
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

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(pageSize)
      });
      if (debouncedQ) params.set('q', debouncedQ);
      if (statusFilter && statusFilter !== 'all') params.set('transferStatus', statusFilter);
      if (callbackOnly) params.set('callbackRequired', 'true');
      if (dateFilter.preset && dateFilter.preset !== 'all') {
        params.set('preset', dateFilter.preset);
        if (dateFilter.preset === 'custom') {
          if (dateFilter.dateFrom) params.set('dateFrom', dateFilter.dateFrom);
          if (dateFilter.dateTo) params.set('dateTo', dateFilter.dateTo);
        }
      }
      const res = await apiFetch(`/api/transfers?${params.toString()}`);
      setTransfers(res.transfers || []);
      setTotal(Number(res.total ?? (res.transfers || []).length));
      setTotalPages(Math.max(1, Number(res.totalPages || 1)));
      if (res.summary) setSummary(res.summary);
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, debouncedQ, statusFilter, callbackOnly, dateFilter, refreshKey]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCompleteCallback = async (tr) => {
    setActionId(tr.transferId);
    setError(null);
    setNotice('');
    try {
      await apiFetch(`/api/transfers/${tr.transferId}`, {
        method: 'PATCH',
        body: JSON.stringify({ callbackStatus: 'completed', callbackRequired: false })
      });
      setNotice(`Marked callback for ${tr.customerName || 'customer'} as completed.`);
      await load();
      onRefreshParent?.();
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setActionId('');
    }
  };

  const summaryCards = [
    {
      label: 'Total Transfer Requests',
      value: summary.totalRequests,
      active: statusFilter === 'all' && !callbackOnly,
      onClick: () => { setStatusFilter('all'); setCallbackOnly(false); setPage(1); },
      tone: 'text-slate-900 dark:text-white'
    },
    {
      label: 'Successfully Connected',
      value: summary.connected,
      active: statusFilter === 'connected_to_executive',
      onClick: () => { setStatusFilter('connected_to_executive'); setCallbackOnly(false); setPage(1); },
      tone: 'text-emerald-700 dark:text-emerald-300'
    },
    {
      label: 'Failed or Unanswered',
      value: summary.failedOrUnanswered,
      active: statusFilter === 'failed_or_unanswered',
      onClick: () => { setStatusFilter('failed_or_unanswered'); setCallbackOnly(false); setPage(1); },
      tone: 'text-rose-700 dark:text-rose-300'
    },
    {
      label: 'Pending Confirmation',
      value: summary.pendingConfirmation,
      active: statusFilter === 'pending_confirmation',
      onClick: () => { setStatusFilter('pending_confirmation'); setCallbackOnly(false); setPage(1); },
      tone: 'text-amber-700 dark:text-amber-300'
    },
    {
      label: 'Callbacks Required',
      value: summary.callbacksRequired,
      active: callbackOnly,
      onClick: () => { setStatusFilter('all'); setCallbackOnly((v) => !v); setPage(1); },
      tone: 'text-teal-700 dark:text-teal-300'
    }
  ];

  return (
    <div className="space-y-4">
      {error && <FriendlyErrorNotice error={error} showAdvanced={uiMode === 'advanced'} onDismiss={() => setError(null)} />}
      {notice && <StatusNotice type="success">{notice}</StatusNotice>}

      {/* 5 Compact Transfer Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {summaryCards.map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={card.onClick}
            className={`text-left rounded-xl border px-3.5 py-3 transition ${
              card.active
                ? 'border-teal-500 bg-teal-50/50 dark:bg-teal-950/30 ring-1 ring-teal-500/30'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300'
            }`}
          >
            <div className="text-[11px] font-medium text-slate-500 truncate">{card.label}</div>
            <div className={`mt-1 text-xl font-bold ${card.tone}`}>{card.value}</div>
          </button>
        ))}
      </div>

      {/* Filters & Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-wrap items-center gap-2.5 text-xs">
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
            aria-label="Filter by transfer status"
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
          >
            <option value="all">All Transfer Statuses</option>
            <option value="connected_to_executive">Connected</option>
            <option value="requested">Requested</option>
            <option value="transfer_attempted">Connecting</option>
            <option value="failed_or_unanswered">Failed or Unanswered</option>
            <option value="pending_confirmation">Pending Confirmation</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 cursor-pointer px-1">
            <input
              type="checkbox"
              checked={callbackOnly}
              onChange={(e) => { setCallbackOnly(e.target.checked); setPage(1); }}
            />
            Callbacks required only
          </label>
        </div>

        {loading ? (
          <div className="p-4"><SkeletonTable rows={5} cols={7} /></div>
        ) : transfers.length === 0 ? (
          <EmptyState
            icon={PhoneForwarded}
            title="No human transfer records found"
            description="Transfer requests to your senior sales executives will appear here with confirmed outcomes."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50/90 dark:bg-slate-950/60 text-slate-500 uppercase text-[10px] tracking-wide border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Mobile Number</th>
                  <th className="px-4 py-3">Transfer Requested</th>
                  <th className="px-4 py-3">Assigned Executive</th>
                  <th className="px-4 py-3">Transfer Status</th>
                  <th className="px-4 py-3">Duration</th>
                  <th className="px-4 py-3">Callback Required</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {transfers.map((tr) => {
                  const badge = mapTransferBadge(tr.transferStatus);
                  const pendingCb = Boolean(tr.callbackRequired) && tr.callbackStatus !== 'completed';
                  const phoneText = tr.customerPhone ? (isSalesExec ? maskPhoneDisplay(tr.customerPhone) : tr.customerPhone) : '—';
                  return (
                    <tr key={tr.transferId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white">
                        {tr.customerName || 'Caller'}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {phoneText}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {formatDateTime(tr.transferAttemptedAt || tr.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-200">
                        {tr.executiveName || 'Senior Sales Executive'}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {tr.transferDurationSeconds ? formatHumanDuration(tr.transferDurationSeconds) : '—'}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {pendingCb ? (
                          <span className="inline-flex rounded-md bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-2 py-0.5 text-[11px] font-semibold">
                            Yes — Pending
                          </span>
                        ) : tr.callbackStatus === 'completed' ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-semibold">Completed</span>
                        ) : (
                          <span className="text-slate-400">No</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {tr.callId && (
                            <button
                              type="button"
                              onClick={() => onOpenCallDrawer?.(tr.callId, 'transfer')}
                              title="View Transfer Details"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                          )}
                          {tr.customerPhone && !String(tr.customerPhone).includes('*') && (
                            <button
                              type="button"
                              onClick={() => onCallAgain?.({ leadId: tr.leadId || '', phone: tr.customerPhone, customerName: tr.customerName })}
                              title="Call Customer Again"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50"
                            >
                              <PhoneOutgoing className="w-4 h-4" />
                            </button>
                          )}
                          {pendingCb && canManage && (
                            <button
                              type="button"
                              disabled={actionId === tr.transferId}
                              onClick={() => handleCompleteCallback(tr)}
                              title="Mark Callback Completed"
                              className="inline-flex items-center gap-1 rounded-lg bg-teal-600 hover:bg-teal-700 text-white px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Done
                            </button>
                          )}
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
              <span>of <strong>{total}</strong> transfers</span>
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
