import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Disc,
  Download,
  Eye,
  FileSpreadsheet,
  History,
  MessageSquareText,
  MoreHorizontal,
  Phone,
  PhoneForwarded,
  PhoneIncoming,
  PhoneOutgoing,
  RefreshCw,
  Search,
  User,
  Volume2,
  X
} from 'lucide-react';
import {
  EmptyState,
  FriendlyErrorNotice,
  SkeletonTable,
  StatusNotice
} from '../../components/UI.jsx';
import CallHistoryDrawer, { INTEREST_BADGE } from './CallHistoryDrawer.jsx';
import RecordingsTabView from './RecordingsTabView.jsx';
import HumanTransfersTabView from './HumanTransfersTabView.jsx';
import { apiFetch, apiRawFetch, formatDateTime } from '../../lib/api.js';
import { formatHumanDuration, humanizeError, maskPhoneDisplay } from '../../lib/friendlyErrors.js';

const DELIVERY_STATUS_STYLE = {
  connecting: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800',
  ringing: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800',
  connected: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800',
  completed: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
  missed: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  no_answer: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  busy: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  declined: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
  unreachable: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  disconnected: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  failed: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
  cancelled: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
};

const DATE_OPTIONS = [
  { id: 'all', label: 'All Time' },
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7d', label: 'Last 7 Days' },
  { id: '30d', label: 'Last 30 Days' },
  { id: 'custom', label: 'Custom Range' }
];

function buildPageNumbers(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set([1, total, current, current - 1, current + 1]);
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i += 1) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push('...');
    out.push(sorted[i]);
  }
  return out;
}

export default function CallHistoryPage({ uiMode = 'simple', user, company = null, onRefreshNotifications }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isAdmin = user?.role === 'admin';
  const isSalesExec = user?.role === 'agent';
  const isAdvanced = isAdmin && uiMode === 'advanced';
  const activeCompanyId = company?.companyId || '';
  const activeCompanyIdRef = useRef(activeCompanyId);
  activeCompanyIdRef.current = activeCompanyId;

  const [viewTab, setViewTab] = useState(() => {
    if (searchParams.get('tab') === 'recordings') return 'recordings';
    if (searchParams.get('tab') === 'transfers' || searchParams.get('transferredOnly') === 'true') return 'transfers';
    if (searchParams.get('direction') === 'inbound') return 'inbound';
    if (searchParams.get('direction') === 'outbound') return 'outbound';
    return 'all';
  });

  // Search & filters
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [statusFilter, setStatusFilter] = useState(() => searchParams.get('status') || '');
  const [interestFilter, setInterestFilter] = useState(() => searchParams.get('callInterest') || searchParams.get('classification') || '');
  const [recordingFilter, setRecordingFilter] = useState('');
  const [transferFilter, setTransferFilter] = useState('');
  const [followupOnly, setFollowupOnly] = useState(false);
  const [appointmentOnly, setAppointmentOnly] = useState(false);
  const [includeTests, setIncludeTests] = useState(false);
  const [dateFilter, setDateFilter] = useState({ preset: 'all', dateFrom: '', dateTo: '' });

  // Sorting & server-side pagination (default 10)
  const [sortBy, setSortBy] = useState('date');
  const [sortOrder, setSortOrder] = useState('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Data
  const [calls, setCalls] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState({
    totalCalls: 0,
    incomingCalls: 0,
    outgoingCalls: 0,
    completedCalls: 0,
    recordingsCount: 0,
    allRecordingRecordsCount: 0,
    transfersCount: 0,
    lastSyncedAt: ''
  });
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [refreshKey, setRefreshKey] = useState(0);

  // UI state
  const [busy, setBusy] = useState(true);
  const [syncBusy, setSyncBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [openRowMenuId, setOpenRowMenuId] = useState('');
  const [copiedPhoneId, setCopiedPhoneId] = useState('');
  const [notice, setNotice] = useState('');
  const [errorObj, setErrorObj] = useState(null);

  // Right-side Call Details Drawer
  const [drawer, setDrawer] = useState({ open: false, callId: '', tab: 'overview', snapshot: null });

  const exportRef = useRef(null);
  const rowMenuRef = useRef(null);
  const previousCompanyIdRef = useRef(activeCompanyId);
  const callsAbortRef = useRef(null);

  // Close menus on outside click
  useEffect(() => {
    const onDocClick = (e) => {
      if (exportRef.current && !exportRef.current.contains(e.target)) setExportMenuOpen(false);
      if (rowMenuRef.current && !rowMenuRef.current.contains(e.target)) setOpenRowMenuId('');
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Debounced search
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  // React to deep-link URL query changes (e.g. from Dashboard cards)
  useEffect(() => {
    const dir = searchParams.get('direction') || '';
    const st = searchParams.get('status') || '';
    const tr = searchParams.get('transferredOnly') === 'true';
    const tb = searchParams.get('tab') || '';
    if (tb === 'recordings') setViewTab('recordings');
    else if (tb === 'transfers' || tr) setViewTab('transfers');
    else if (dir === 'inbound') setViewTab('inbound');
    else if (dir === 'outbound') setViewTab('outbound');
    if (st) setStatusFilter(st);
  }, [searchParams]);

  const buildFilterParams = useCallback((overrides = {}) => {
    const params = new URLSearchParams();
    const effectiveTab = overrides.tab ?? viewTab;
    if (debouncedQ) params.set('q', debouncedQ);
    if (effectiveTab === 'inbound') params.set('direction', 'inbound');
    if (effectiveTab === 'outbound') params.set('direction', 'outbound');
    if (!includeTests || !isAdvanced) params.set('channel', 'telecom');
    if (statusFilter) params.set('status', statusFilter);
    if (interestFilter) params.set('callInterest', interestFilter);
    if (recordingFilter) params.set('recording', recordingFilter);
    if (transferFilter) params.set('transferStatus', transferFilter);
    if (followupOnly) params.set('followupRequired', 'true');
    if (appointmentOnly) params.set('siteVisitRequested', 'true');
    if (dateFilter.preset && dateFilter.preset !== 'all') {
      params.set('preset', dateFilter.preset);
      if (dateFilter.preset === 'custom') {
        if (dateFilter.dateFrom) params.set('dateFrom', dateFilter.dateFrom);
        if (dateFilter.dateTo) params.set('dateTo', dateFilter.dateTo);
      }
    }
    params.set('sortBy', sortBy);
    params.set('sortOrder', sortOrder);
    return params;
  }, [
    viewTab,
    debouncedQ,
    includeTests,
    isAdvanced,
    statusFilter,
    interestFilter,
    recordingFilter,
    transferFilter,
    followupOnly,
    appointmentOnly,
    dateFilter,
    sortBy,
    sortOrder
  ]);

  const loadCalls = useCallback(async ({ silent = false } = {}) => {
    callsAbortRef.current?.abort();
    const controller = new AbortController();
    callsAbortRef.current = controller;
    const companyChanged = previousCompanyIdRef.current !== activeCompanyId;
    if (companyChanged) {
      previousCompanyIdRef.current = activeCompanyId;
      setCalls([]);
      setTotal(0);
      setTotalPages(1);
      setSummary({ totalCalls: 0, incomingCalls: 0, outgoingCalls: 0, completedCalls: 0, recordingsCount: 0, allRecordingRecordsCount: 0, transfersCount: 0, lastSyncedAt: '' });
      setSelectedIds(new Set());
      setDrawer({ open: false, callId: '', tab: 'overview', snapshot: null });
      setPage(1);
    }
    if (!silent) setBusy(true);
    setErrorObj(null);
    try {
      const params = buildFilterParams();
      params.set('page', String(companyChanged ? 1 : page));
      params.set('limit', String(pageSize));
      const res = await apiFetch(`/api/calls?${params.toString()}`, {
        companyId: activeCompanyId || undefined,
        signal: controller.signal
      });
      if (controller.signal.aborted || activeCompanyIdRef.current !== activeCompanyId) return;
      setCalls(res.calls || []);
      setTotal(Number(res.total ?? (res.calls || []).length));
      setTotalPages(Math.max(1, Number(res.totalPages || 1)));
      if (res.summary) setSummary(res.summary);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (activeCompanyIdRef.current === activeCompanyId) setErrorObj(humanizeError(err));
    } finally {
      if (!silent && !controller.signal.aborted && activeCompanyIdRef.current === activeCompanyId) setBusy(false);
    }
  }, [buildFilterParams, page, pageSize, activeCompanyId]);

  useEffect(() => {
    loadCalls();
    return () => callsAbortRef.current?.abort();
  }, [loadCalls]);

  const handleTabChange = (nextTab) => {
    setViewTab(nextTab);
    setPage(1);
    setSelectedIds(new Set());
    const nextParams = new URLSearchParams();
    if (nextTab === 'inbound' || nextTab === 'outbound') nextParams.set('direction', nextTab);
    if (nextTab === 'recordings') nextParams.set('tab', 'recordings');
    if (nextTab === 'transfers') nextParams.set('tab', 'transfers');
    setSearchParams(nextParams, { replace: true });
  };

  const handleSync = async () => {
    setSyncBusy(true);
    setNotice('');
    setErrorObj(null);
    try {
      const [res, attemptsRes] = await Promise.all([
        apiFetch('/api/integrations/samvaad/sync', {
          method: 'POST',
          body: JSON.stringify({ limit: 100, paginate_all: true, include_transcript: true, include_recordings: false, include_debug: false })
        }),
        apiFetch('/api/integrations/samvaad/sync-attempts', {
          method: 'POST',
          body: JSON.stringify({ limit: 100, paginate_all: true, include_debug: false })
        }).catch(() => null)
      ]);
      setPage(1);
      await loadCalls({ silent: true });
      setRefreshKey((k) => k + 1);
      onRefreshNotifications?.();
      const added = (res.imported || 0) + (attemptsRes?.imported || 0);
      setNotice(added > 0 ? `Updated ${added} new call record(s).` : 'Call history is up to date.');
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSyncBusy(false);
    }
  };

  const handleExport = async ({ format = 'csv', scope = 'filtered' }) => {
    setExportMenuOpen(false);
    setExportBusy(true);
    setErrorObj(null);
    setNotice('');
    try {
      const params = buildFilterParams();
      params.set('format', format);
      params.set('scope', scope);
      if (scope === 'selected' && selectedIds.size > 0) {
        params.set('callIds', [...selectedIds].join(','));
      }
      const res = await apiRawFetch(`/api/calls/export?${params.toString()}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Could not export call history.');
      }
      const blob = await res.blob();
      const ext = format === 'xlsx' ? 'xlsx' : 'csv';
      const dateTag = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `call-history-${dateTag}.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setNotice(`Exported call history as ${format === 'xlsx' ? 'Excel (.xlsx)' : 'CSV'}.`);
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setExportBusy(false);
    }
  };

  const handleDownloadRecording = async (call) => {
    if (!call.playbackUrl) return;
    setOpenRowMenuId('');
    setErrorObj(null);
    try {
      const res = await apiRawFetch(`${call.playbackUrl}?download=1`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Unable to download recording.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `call-${call.callId}.wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorObj(humanizeError(err));
    }
  };

  const handleCopyPhone = async (call) => {
    const raw = call.userPhoneNumber || '';
    if (!raw || raw.includes('*')) return;
    setOpenRowMenuId('');
    try {
      await navigator.clipboard.writeText(raw);
      setCopiedPhoneId(call.callId);
      setTimeout(() => setCopiedPhoneId(''), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCallAgain = useCallback(({ leadId = '', phone = '' }) => {
    const target = leadId
      ? `/outbound?leadId=${encodeURIComponent(leadId)}`
      : `/outbound?phone=${encodeURIComponent(phone)}`;
    navigate(target);
  }, [navigate]);

  const handleViewCustomer = useCallback(({ leadId = '', phone = '', name = '' }) => {
    const q = leadId ? `leadId=${encodeURIComponent(leadId)}` : `q=${encodeURIComponent(phone || name || '')}`;
    navigate(`/leads?${q}`);
  }, [navigate]);

  const openDrawer = useCallback((callId, tab = 'overview', snapshot = null) => {
    setOpenRowMenuId('');
    setDrawer({ open: true, callId, tab, snapshot });
  }, []);

  const toggleSort = (col) => {
    if (sortBy === col) {
      setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(col);
      setSortOrder('desc');
    }
    setPage(1);
  };

  const hasActiveFilters = Boolean(
    debouncedQ ||
    statusFilter ||
    interestFilter ||
    recordingFilter ||
    transferFilter ||
    followupOnly ||
    appointmentOnly ||
    dateFilter.preset !== 'all' ||
    includeTests
  );

  const clearFilters = () => {
    setSearchInput('');
    setDebouncedQ('');
    setStatusFilter('');
    setInterestFilter('');
    setRecordingFilter('');
    setTransferFilter('');
    setFollowupOnly(false);
    setAppointmentOnly(false);
    setIncludeTests(false);
    setDateFilter({ preset: 'all', dateFrom: '', dateTo: '' });
    setPage(1);
  };

  const allOnPageSelected = calls.length > 0 && calls.every((c) => selectedIds.has(c.callId));
  const toggleSelectAllOnPage = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) {
        calls.forEach((c) => next.delete(c.callId));
      } else {
        calls.forEach((c) => next.add(c.callId));
      }
      return next;
    });
  };
  const toggleRowSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const pageNumbers = useMemo(() => buildPageNumbers(page, totalPages), [page, totalPages]);

  const overviewCards = [
    {
      label: 'Total Calls',
      value: summary.totalCalls,
      icon: Phone,
      active: viewTab === 'all' && !statusFilter,
      onClick: () => { handleTabChange('all'); setStatusFilter(''); setPage(1); }
    },
    {
      label: 'Incoming Calls',
      value: summary.incomingCalls,
      icon: PhoneIncoming,
      active: viewTab === 'inbound' && !statusFilter,
      onClick: () => { handleTabChange('inbound'); setStatusFilter(''); setPage(1); }
    },
    {
      label: 'Outgoing Calls',
      value: summary.outgoingCalls,
      icon: PhoneOutgoing,
      active: viewTab === 'outbound' && !statusFilter,
      onClick: () => { handleTabChange('outbound'); setStatusFilter(''); setPage(1); }
    },
    {
      label: 'Completed Calls',
      value: summary.completedCalls,
      icon: CheckCircle2,
      active: statusFilter === 'completed' && ['all', 'inbound', 'outbound'].includes(viewTab),
      onClick: () => {
        if (!['all', 'inbound', 'outbound'].includes(viewTab)) handleTabChange('all');
        setStatusFilter('completed');
        setPage(1);
      }
    }
  ];

  const tabs = [
    { id: 'all', label: 'All Calls', count: summary.totalCalls, icon: History },
    { id: 'inbound', label: 'Incoming', count: summary.incomingCalls, icon: PhoneIncoming },
    { id: 'outbound', label: 'Outgoing', count: summary.outgoingCalls, icon: PhoneOutgoing },
    { id: 'recordings', label: 'Recordings', count: summary.allRecordingRecordsCount, icon: Disc },
    { id: 'transfers', label: 'Human Transfers', count: summary.transfersCount, icon: PhoneForwarded }
  ];

  const showCallsTable = ['all', 'inbound', 'outbound'].includes(viewTab);

  return (
    <div className="space-y-5">
      {/* Compact Professional Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Call History</h1>
          <p className="text-xs text-slate-500 mt-1">
            Review customer calls, listen to recordings, inspect customer requirements, and schedule follow-ups.
            {summary.lastSyncedAt && (
              <span className="ml-2 text-slate-400">· Last updated {formatDateTime(summary.lastSyncedAt)}</span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleSync}
            disabled={syncBusy}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 px-3.5 py-2 transition disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncBusy ? 'animate-spin' : ''}`} />
            {syncBusy ? 'Refreshing…' : 'Refresh'}
          </button>

          {/* Export Calls Dropdown */}
          <div className="relative" ref={exportRef}>
            <button
              type="button"
              disabled={exportBusy}
              onClick={() => setExportMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold px-3.5 py-2 shadow-xs transition disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              {exportBusy ? 'Exporting…' : 'Export Calls'}
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>
            {exportMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-60 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1.5 z-30 text-xs">
                <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                  Current Filtered ({total})
                </div>
                <button
                  type="button"
                  onClick={() => handleExport({ format: 'csv', scope: 'filtered' })}
                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium flex items-center gap-2"
                >
                  <Download className="w-3.5 h-3.5 text-teal-600" /> Export Filtered as CSV
                </button>
                <button
                  type="button"
                  onClick={() => handleExport({ format: 'xlsx', scope: 'filtered' })}
                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium flex items-center gap-2"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" /> Export Filtered as Excel (.xlsx)
                </button>

                {selectedIds.size > 0 && (
                  <>
                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                    <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                      Selected Calls ({selectedIds.size})
                    </div>
                    <button
                      type="button"
                      onClick={() => handleExport({ format: 'csv', scope: 'selected' })}
                      className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium flex items-center gap-2"
                    >
                      <Download className="w-3.5 h-3.5 text-teal-600" /> Export Selected as CSV
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExport({ format: 'xlsx', scope: 'selected' })}
                      className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium flex items-center gap-2"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" /> Export Selected as Excel (.xlsx)
                    </button>
                  </>
                )}

                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                  All Authorised ({summary.totalCalls})
                </div>
                <button
                  type="button"
                  onClick={() => handleExport({ format: 'csv', scope: 'all' })}
                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium flex items-center gap-2"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500" /> Export All as CSV
                </button>
                <button
                  type="button"
                  onClick={() => handleExport({ format: 'xlsx', scope: 'all' })}
                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium flex items-center gap-2"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-slate-500" /> Export All as Excel (.xlsx)
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {errorObj && <FriendlyErrorNotice error={errorObj} showAdvanced={isAdvanced} onDismiss={() => setErrorObj(null)} />}
      {notice && <StatusNotice type="success">{notice}</StatusNotice>}

      {/* 4 Compact Clickable Overview Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {overviewCards.map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={card.onClick}
            className={`text-left rounded-2xl border px-4 py-3.5 bg-white dark:bg-slate-900 shadow-xs transition flex items-center justify-between gap-3 ${
              card.active
                ? 'border-teal-500 ring-1 ring-teal-500/30 bg-teal-50/30 dark:bg-teal-950/20'
                : 'border-slate-200/80 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div>
              <div className="text-xs font-medium text-slate-500">{card.label}</div>
              <div className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">{card.value}</div>
            </div>
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              card.active
                ? 'bg-teal-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300'
            }`}>
              <card.icon className="w-4 h-4" />
            </div>
          </button>
        ))}
      </div>

      {/* 5 Organised Tabs + Global Date Range Control */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {tabs.map((t) => {
            const active = viewTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => handleTabChange(t.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-semibold transition ${
                  active
                    ? 'bg-teal-600 text-white shadow-xs'
                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <t.icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
                <span className={`ml-0.5 rounded-full px-1.5 py-0.2 text-[10px] font-bold ${
                  active
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                }`}>
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Date Range Selector (shared across tabs and overview cards) */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Date range"
            value={dateFilter.preset}
            onChange={(e) => {
              setDateFilter((prev) => ({ ...prev, preset: e.target.value }));
              setPage(1);
            }}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold text-slate-700 dark:text-slate-200"
          >
            {DATE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>{opt.label}</option>
            ))}
          </select>
          {dateFilter.preset === 'custom' && (
            <>
              <input
                type="date"
                aria-label="Start date"
                value={dateFilter.dateFrom}
                onChange={(e) => { setDateFilter((p) => ({ ...p, dateFrom: e.target.value })); setPage(1); }}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
              <span className="text-slate-400">to</span>
              <input
                type="date"
                aria-label="End date"
                value={dateFilter.dateTo}
                onChange={(e) => { setDateFilter((p) => ({ ...p, dateTo: e.target.value })); setPage(1); }}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </>
          )}
        </div>
      </div>

      {/* TAB CONTENT: RECORDINGS LIBRARY */}
      {viewTab === 'recordings' && (
        <RecordingsTabView
          dateFilter={dateFilter}
          user={user}
          uiMode={uiMode}
          includeTests={includeTests && isAdvanced}
          refreshKey={refreshKey}
          onOpenCallDrawer={(id, tab) => openDrawer(id, tab)}
        />
      )}

      {/* TAB CONTENT: HUMAN TRANSFERS */}
      {viewTab === 'transfers' && (
        <HumanTransfersTabView
          dateFilter={dateFilter}
          user={user}
          uiMode={uiMode}
          refreshKey={refreshKey}
          onOpenCallDrawer={(id, tab) => openDrawer(id, tab)}
          onCallAgain={handleCallAgain}
          onRefreshParent={() => { loadCalls({ silent: true }); onRefreshNotifications?.(); }}
        />
      )}

      {/* TAB CONTENT: ALL CALLS / INCOMING / OUTGOING */}
      {showCallsTable && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
          {/* Search & Simple Filters Bar */}
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 space-y-3 text-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              {/* Prominent Debounced Search Bar */}
              <div className="relative flex-1 min-w-[240px] max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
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

              {/* Call Direction */}
              <select
                aria-label="Call direction"
                value={viewTab}
                onChange={(e) => handleTabChange(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
              >
                <option value="all">All Directions</option>
                <option value="inbound">Incoming</option>
                <option value="outbound">Outgoing</option>
              </select>

              {/* Call Status (Telephony Outcome ONLY) */}
              <select
                aria-label="Call status"
                value={statusFilter}
                onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
              >
                <option value="">All Call Statuses</option>
                <option value="completed">Completed</option>
                <option value="connected">Connected</option>
                <option value="connecting">Connecting</option>
                <option value="ringing">Ringing</option>
                <option value="missed">Missed</option>
                <option value="no_answer">No Answer</option>
                <option value="busy">Line Busy</option>
                <option value="failed">Failed</option>
                <option value="cancelled">Cancelled</option>
              </select>

              {/* Customer Interest (Separate Attribute ONLY) */}
              <select
                aria-label="Customer interest"
                value={interestFilter}
                onChange={(e) => { setInterestFilter(e.target.value); setPage(1); }}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
              >
                <option value="">All Customer Interests</option>
                <option value="HOT">Highly Interested</option>
                <option value="WARM">Interested</option>
                <option value="FOLLOW_UP">Follow-up Required</option>
                <option value="NOT_INTERESTED">Not Interested</option>
                <option value="NOT_YET_CONTACTED">Not Yet Contacted</option>
                <option value="UNKNOWN">Unknown</option>
                <option value="DO_NOT_CALL">Do Not Call</option>
              </select>

              {/* Recording Availability */}
              <select
                aria-label="Recording availability"
                value={recordingFilter}
                onChange={(e) => { setRecordingFilter(e.target.value); setPage(1); }}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
              >
                <option value="">Recording: Any</option>
                <option value="available">Recording Available</option>
                <option value="unavailable">No Recording</option>
              </select>

              {/* Human Transfer Status */}
              <select
                aria-label="Human transfer status"
                value={transferFilter}
                onChange={(e) => { setTransferFilter(e.target.value); setPage(1); }}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
              >
                <option value="">Transfer: Any</option>
                <option value="not_requested">Not Requested</option>
                <option value="requested">Requested</option>
                <option value="connecting">Connecting</option>
                <option value="connected">Connected</option>
                <option value="unanswered">Unanswered</option>
                <option value="failed">Failed</option>
                <option value="outcome_not_confirmed">Outcome Not Confirmed</option>
              </select>
            </div>

            {/* Quick Toggle Filters + Advanced-Only Test Calls + Clear Filters */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => { setFollowupOnly((v) => !v); setPage(1); }}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition ${
                    followupOnly
                      ? 'bg-teal-50 dark:bg-teal-950/50 border-teal-400 text-teal-800 dark:text-teal-200'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Follow-up Required
                </button>
                <button
                  type="button"
                  onClick={() => { setAppointmentOnly((v) => !v); setPage(1); }}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition ${
                    appointmentOnly
                      ? 'bg-teal-50 dark:bg-teal-950/50 border-teal-400 text-teal-800 dark:text-teal-200'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Appointment Requested
                </button>
                {isAdvanced && (
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 cursor-pointer ml-1">
                    <input
                      type="checkbox"
                      checked={includeTests}
                      onChange={(e) => { setIncludeTests(e.target.checked); setPage(1); }}
                    />
                    Include browser / imported test calls
                  </label>
                )}
              </div>

              <div className="flex items-center gap-3">
                {selectedIds.size > 0 && (
                  <span className="text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                    {selectedIds.size} selected
                  </span>
                )}
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline"
                  >
                    Clear Filters
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Compact Sortable Call History Table */}
          {busy && calls.length === 0 ? (
            <div className="p-4"><SkeletonTable rows={8} cols={7} /></div>
          ) : calls.length === 0 ? (
            <EmptyState
              icon={History}
              title="No calls match your filters"
              description="Try clearing filters or selecting a wider date range."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50/95 dark:bg-slate-950/90 text-slate-500 uppercase text-[10px] tracking-wide border-b border-slate-100 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-3 w-9">
                      <input
                        type="checkbox"
                        aria-label="Select all calls on this page"
                        checked={allOnPageSelected}
                        onChange={toggleSelectAllOnPage}
                      />
                    </th>
                    <th className="px-3 py-3">Customer &amp; Mobile</th>
                    <th className="px-3 py-3">Call Direction</th>
                    <th className="px-3 py-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('date')}
                        className="inline-flex items-center gap-1 uppercase hover:text-slate-900 dark:hover:text-white"
                      >
                        Date &amp; Time
                        {sortBy === 'date' && (sortOrder === 'desc' ? <ArrowDown className="w-3 h-3" /> : <ArrowUp className="w-3 h-3" />)}
                      </button>
                    </th>
                    <th className="px-3 py-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('duration')}
                        className="inline-flex items-center gap-1 uppercase hover:text-slate-900 dark:hover:text-white"
                      >
                        Duration
                        {sortBy === 'duration' && (sortOrder === 'desc' ? <ArrowDown className="w-3 h-3" /> : <ArrowUp className="w-3 h-3" />)}
                      </button>
                    </th>
                    <th className="px-3 py-3">Call Status</th>
                    <th className="px-3 py-3">Customer Interest</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {calls.map((c) => {
                    const rawPhone = c.userPhoneNumber || c.callerNumber || '';
                    const phoneDisplay = rawPhone ? (isSalesExec ? maskPhoneDisplay(rawPhone) : rawPhone) : '—';
                    const isIncoming = c.direction === 'inbound';
                    const deliveryCls = DELIVERY_STATUS_STYLE[c.callDeliveryStatus] || DELIVERY_STATUS_STYLE.completed;
                    const interestMeta = INTEREST_BADGE[c.callInterest] || INTEREST_BADGE.UNKNOWN;
                    const canCallBack = !c.doNotCall && Boolean(c.leadId || (rawPhone && !rawPhone.includes('*'))) && c.channel !== 'browser_mic';
                    const canCopyPhone = Boolean(rawPhone && !rawPhone.includes('*'));
                    const menuOpen = openRowMenuId === c.callId;

                    return (
                      <tr
                        key={c.callId}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition"
                      >
                        <td className="px-3 py-2.5">
                          <input
                            type="checkbox"
                            aria-label={`Select call for ${c.customerName || 'Caller'}`}
                            checked={selectedIds.has(c.callId)}
                            onChange={() => toggleRowSelect(c.callId)}
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <button
                            type="button"
                            onClick={() => openDrawer(c.callId, 'overview', c)}
                            className="font-semibold text-slate-900 dark:text-white hover:text-teal-700 dark:hover:text-teal-300 text-left block truncate max-w-[200px]"
                          >
                            {c.customerName || 'Caller'}
                          </button>
                          <div className="font-mono text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5">
                            <span>{phoneDisplay}</span>
                            {copiedPhoneId === c.callId && (
                              <span className="text-[10px] text-emerald-600 font-sans font-semibold inline-flex items-center gap-0.5">
                                <Check className="w-3 h-3" /> Copied
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                            c.channel === 'browser_mic'
                              ? 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                              : isIncoming
                                ? 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800'
                                : 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800'
                          }`}>
                            {isIncoming ? <PhoneIncoming className="w-3 h-3" /> : <PhoneOutgoing className="w-3 h-3" />}
                            {c.channel === 'browser_mic' ? 'Browser Test' : (isIncoming ? 'Incoming' : 'Outgoing')}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {formatDateTime(c.startedAt)}
                        </td>
                        <td className="px-3 py-2.5 text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {formatHumanDuration(c.durationSeconds)}
                        </td>
                        {/* Call Status: Delivery Outcome ONLY (no interest or duplicate transfer badges) */}
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${deliveryCls}`}>
                            {c.callDeliveryLabel || 'Completed'}
                          </span>
                        </td>
                        {/* Customer Interest: Strictly Separate Attribute */}
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${interestMeta.cls}`}>
                            {c.callInterestLabel || interestMeta.label}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1 relative">
                            <button
                              type="button"
                              onClick={() => openDrawer(c.callId, 'overview', c)}
                              title="View Details"
                              aria-label="View Details"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50 transition"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              disabled={!c.hasRecording}
                              onClick={() => openDrawer(c.callId, 'recording', c)}
                              title={c.hasRecording ? 'Listen to Recording' : 'Recording unavailable for this call'}
                              aria-label="Listen to Recording"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50 disabled:opacity-30 transition"
                            >
                              <Volume2 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              disabled={!canCallBack}
                              onClick={() => handleCallAgain({ leadId: c.leadId, phone: rawPhone })}
                              title={c.doNotCall ? 'Customer marked Do Not Call' : 'Call Again'}
                              aria-label="Call Again"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50 disabled:opacity-30 transition"
                            >
                              <PhoneOutgoing className="w-4 h-4" />
                            </button>
                            <div className="relative" ref={menuOpen ? rowMenuRef : null}>
                              <button
                                type="button"
                                onClick={() => setOpenRowMenuId(menuOpen ? '' : c.callId)}
                                title="More Actions"
                                aria-label="More Actions"
                                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                              >
                                <MoreHorizontal className="w-4 h-4" />
                              </button>
                              {menuOpen && (
                                <div className="absolute right-0 mt-1 w-48 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1 z-30 text-left text-xs">
                                  <button
                                    type="button"
                                    onClick={() => openDrawer(c.callId, 'transcript', c)}
                                    className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium"
                                  >
                                    <MessageSquareText className="w-3.5 h-3.5 text-slate-500" /> View Transcript
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!c.leadId && !rawPhone}
                                    onClick={() => { setOpenRowMenuId(''); handleViewCustomer({ leadId: c.leadId, phone: rawPhone, name: c.customerName }); }}
                                    className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium disabled:opacity-40"
                                  >
                                    <User className="w-3.5 h-3.5 text-slate-500" /> View Customer Profile
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openDrawer(c.callId, 'followup', c)}
                                    className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium"
                                  >
                                    <CalendarClock className="w-3.5 h-3.5 text-slate-500" /> Schedule Follow-up
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!c.hasRecording}
                                    onClick={() => handleDownloadRecording(c)}
                                    className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium disabled:opacity-40"
                                  >
                                    <Download className="w-3.5 h-3.5 text-slate-500" /> Download Recording
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!canCopyPhone}
                                    onClick={() => handleCopyPhone(c)}
                                    className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium disabled:opacity-40"
                                  >
                                    <Copy className="w-3.5 h-3.5 text-slate-500" /> Copy Mobile Number
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Server-Side Pagination Footer (10 / 25 / 50 / 100 + Numbered Pages) */}
          {total > 0 && (
            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
              <div className="flex flex-wrap items-center gap-2">
                <span>Rows per page:</span>
                <select
                  aria-label="Records per page"
                  value={pageSize}
                  onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-semibold"
                >
                  {[10, 25, 50, 100].map((size) => (
                    <option key={size} value={size}>{size}</option>
                  ))}
                </select>
                <span>
                  Showing <strong>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)}</strong> of <strong>{total}</strong> calls
                </span>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold hover:bg-slate-50 disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Prev
                </button>
                {pageNumbers.map((num, idx) =>
                  num === '...' ? (
                    <span key={`gap-${idx}`} className="px-1.5 text-slate-400">…</span>
                  ) : (
                    <button
                      key={num}
                      type="button"
                      onClick={() => setPage(num)}
                      className={`min-w-[30px] h-[30px] rounded-lg font-semibold transition ${
                        num === page
                          ? 'bg-teal-600 text-white'
                          : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {num}
                    </button>
                  )
                )}
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold hover:bg-slate-50 disabled:opacity-40"
                >
                  Next <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Right-Side 5-Tab Call Details Drawer */}
      <CallHistoryDrawer
        company={company}
        callId={drawer.callId}
        rowSnapshot={drawer.snapshot}
        initialTab={drawer.tab}
        open={drawer.open}
        uiMode={uiMode}
        user={user}
        onClose={() => setDrawer((prev) => ({ ...prev, open: false }))}
        onCallAgain={handleCallAgain}
        onViewCustomer={handleViewCustomer}
        onUpdated={() => {
          loadCalls({ silent: true });
          setRefreshKey((k) => k + 1);
          onRefreshNotifications?.();
        }}
      />
    </div>
  );
}
