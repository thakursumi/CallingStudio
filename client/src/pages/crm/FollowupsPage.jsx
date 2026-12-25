import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Bot,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Eye,
  Filter,
  List,
  MessageSquarePlus,
  MoreHorizontal,
  PhoneForwarded,
  PhoneOutgoing,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  User,
  UserCheck,
  X,
  XCircle
} from 'lucide-react';
import {
  Card,
  EmptyState,
  FriendlyErrorNotice,
  PageHeader,
  SkeletonTable,
  StatusNotice
} from '../../components/UI.jsx';
import FollowupScheduleModal, { FOLLOWUP_TYPE_OPTIONS } from './FollowupScheduleModal.jsx';
import {
  AddFollowupNoteModal,
  BulkFollowupModal,
  CancelFollowupModal,
  CompleteFollowupModal,
  RescheduleFollowupModal
} from './FollowupActionModals.jsx';
import FollowupDetailsDrawer from './FollowupDetailsDrawer.jsx';
import FollowupCalendarView from './FollowupCalendarView.jsx';
import { apiFetch, apiRawFetch } from '../../lib/api.js';
import { humanizeError, maskPhoneDisplay } from '../../lib/friendlyErrors.js';

const FILTER_STORAGE_KEY = 'm2w_followups_filters_v1';
const scopedFilterKey = (companyId = '') => (companyId ? `${FILTER_STORAGE_KEY}:${companyId}` : FILTER_STORAGE_KEY);

const DEFAULT_FILTERS = {
  tab: 'needs_attention',
  q: '',
  preset: 'all',
  dateFrom: '',
  dateTo: '',
  status: 'all',
  followUpType: 'all',
  priority: 'all',
  interestLevel: 'ALL',
  assignedExecutive: 'all',
  serviceInterest: 'all',
  method: 'all',
  source: 'all',
  humanRequestedOnly: false
};

function loadSavedFilters(companyId = '') {
  try {
    const raw = sessionStorage.getItem(scopedFilterKey(companyId));
    if (!raw) return DEFAULT_FILTERS;
    return { ...DEFAULT_FILTERS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_FILTERS;
  }
}

const PRIORITY_STYLE = {
  high: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
  normal: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800',
  low: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
};

const STATUS_STYLE = {
  pending: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800',
  scheduled: 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-200 dark:border-sky-800',
  in_progress: 'bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-200 dark:border-indigo-800',
  completed: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-800',
  cancelled: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
};

const INTEREST_STYLE = {
  HOT: 'bg-rose-50 text-rose-700 border-rose-200',
  WARM: 'bg-teal-50 text-teal-700 border-teal-200',
  NOT_INTERESTED: 'bg-slate-100 text-slate-600 border-slate-200',
  DO_NOT_CALL: 'bg-red-100 text-red-800 border-red-300',
  UNKNOWN: 'bg-slate-50 text-slate-500 border-slate-200'
};

export default function FollowupsPage({ uiMode = 'simple', user, company = null, onRefreshNotifications }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isSalesExec = user?.role === 'agent';
  const activeCompanyId = company?.companyId || '';
  const activeCompanyIdRef = useRef(activeCompanyId);
  activeCompanyIdRef.current = activeCompanyId;

  const [viewMode, setViewMode] = useState('list'); // 'list' | 'calendar'
  const [filters, setFilters] = useState(() => {
    const saved = loadSavedFilters(activeCompanyId);
    const urlTab = searchParams.get('tab');
    return urlTab ? { ...saved, tab: urlTab } : saved;
  });
  const [searchInput, setSearchInput] = useState(() => loadSavedFilters(activeCompanyId).q || '');
  const [showFilters, setShowFilters] = useState(false);

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);

  const [tasks, setTasks] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState({
    dueToday: 0,
    overdue: 0,
    upcoming: 0,
    completed: 0,
    cancelled: 0,
    seniorExecutive: 0,
    unscheduled: 0,
    needsAttention: 0,
    all: 0
  });
  const [filterOptions, setFilterOptions] = useState({ executives: [], services: [] });
  const [duplicateGroupsCount, setDuplicateGroupsCount] = useState(0);

  // Calendar feed
  const [calendarData, setCalendarData] = useState({ todayIst: '', timedEvents: [], dateOnlyEvents: [], unscheduledQueue: [] });

  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [errorObj, setErrorObj] = useState(null);

  // Selection & Bulk Actions
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkAction, setBulkAction] = useState('');

  // Modals & Drawer
  const [scheduleOpen, setScheduleOpen] = useState(() => searchParams.get('action') === 'new');
  const [drawerFollowUpId, setDrawerFollowUpId] = useState(() => searchParams.get('open') || '');
  const [rescheduleTarget, setRescheduleTarget] = useState(null);
  const [completeTarget, setCompleteTarget] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [noteTarget, setNoteTarget] = useState(null);
  const [openMenuId, setOpenMenuId] = useState('');
  const menuRef = useRef(null);
  const previousCompanyIdRef = useRef(activeCompanyId);
  const followupsAbortRef = useRef(null);

  // Persist filters per company across navigation & opening/closing drawers
  useEffect(() => {
    try {
      sessionStorage.setItem(scopedFilterKey(activeCompanyId), JSON.stringify(filters));
    } catch {
      // ignore storage errors
    }
  }, [filters, activeCompanyId]);

  // Debounce search input
  useEffect(() => {
    const t = setTimeout(() => {
      setFilters((prev) => (prev.q === searchInput.trim() ? prev : { ...prev, q: searchInput.trim() }));
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    const onOutside = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setOpenMenuId('');
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, []);

  useEffect(() => {
    if (searchParams.get('action') === 'new') setScheduleOpen(true);
    const openId = searchParams.get('open');
    if (openId) setDrawerFollowUpId(openId);
  }, [searchParams]);

  const buildQueryParams = useCallback((forCalendar = false) => {
    const qs = new URLSearchParams();
    if (!forCalendar) {
      qs.set('tab', filters.tab || 'needs_attention');
      qs.set('page', String(page));
      qs.set('limit', String(limit));
    }
    if (filters.q) qs.set('q', filters.q);
    if (filters.preset && filters.preset !== 'all') {
      qs.set('preset', filters.preset);
      if (filters.preset === 'custom') {
        if (filters.dateFrom) qs.set('dateFrom', filters.dateFrom);
        if (filters.dateTo) qs.set('dateTo', filters.dateTo);
      }
    }
    if (filters.status && filters.status !== 'all') qs.set('status', filters.status);
    if (filters.followUpType && filters.followUpType !== 'all') qs.set('followUpType', filters.followUpType);
    if (filters.priority && filters.priority !== 'all') qs.set('priority', filters.priority);
    if (filters.interestLevel && filters.interestLevel !== 'ALL') qs.set('interestLevel', filters.interestLevel);
    if (filters.assignedExecutive && filters.assignedExecutive !== 'all') qs.set('assignedExecutive', filters.assignedExecutive);
    if (filters.serviceInterest && filters.serviceInterest !== 'all') qs.set('serviceInterest', filters.serviceInterest);
    if (filters.method && filters.method !== 'all') qs.set('method', filters.method);
    if (filters.source && filters.source !== 'all') qs.set('source', filters.source);
    if (filters.humanRequestedOnly) qs.set('humanRequestedOnly', 'true');
    return qs;
  }, [filters, page, limit]);

  const load = useCallback(async ({ silent = false } = {}) => {
    followupsAbortRef.current?.abort();
    const controller = new AbortController();
    followupsAbortRef.current = controller;
    const companyChanged = previousCompanyIdRef.current !== activeCompanyId;
    if (companyChanged) {
      previousCompanyIdRef.current = activeCompanyId;
      const saved = loadSavedFilters(activeCompanyId);
      setFilters(saved);
      setSearchInput(saved.q || '');
      setTasks([]);
      setTotal(0);
      setTotalPages(1);
      setSelectedIds([]);
      setDrawerFollowUpId('');
      setCalendarData({ todayIst: '', timedEvents: [], dateOnlyEvents: [], unscheduledQueue: [] });
      setPage(1);
    }
    if (!silent) setBusy(true);
    setErrorObj(null);
    try {
      const qs = buildQueryParams(false);
      const reqs = [apiFetch(`/api/followups?${qs.toString()}`, { companyId: activeCompanyId || undefined, signal: controller.signal })];
      if (viewMode === 'calendar') {
        reqs.push(apiFetch(`/api/followups/calendar?${buildQueryParams(true).toString()}`, { companyId: activeCompanyId || undefined, signal: controller.signal }));
      }
      const [listRes, calRes] = await Promise.all(reqs);
      if (controller.signal.aborted || activeCompanyIdRef.current !== activeCompanyId) return;
      setTasks(listRes.followUps || []);
      setTotal(Number(listRes.total || 0));
      setTotalPages(Math.max(1, Number(listRes.totalPages || 1)));
      if (listRes.summary) setSummary(listRes.summary);
      if (listRes.filterOptions) setFilterOptions(listRes.filterOptions);
      setDuplicateGroupsCount(Number(listRes.duplicateGroupsCount || 0));
      if (calRes) setCalendarData(calRes);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (activeCompanyIdRef.current === activeCompanyId) setErrorObj(humanizeError(err));
    } finally {
      if (!silent && !controller.signal.aborted && activeCompanyIdRef.current === activeCompanyId) setBusy(false);
    }
  }, [buildQueryParams, viewMode, activeCompanyId]);

  useEffect(() => {
    load();
    return () => followupsAbortRef.current?.abort();
  }, [load]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filters.q) count += 1;
    if (filters.preset !== 'all') count += 1;
    if (filters.status !== 'all') count += 1;
    if (filters.followUpType !== 'all') count += 1;
    if (filters.priority !== 'all') count += 1;
    if (filters.interestLevel !== 'ALL') count += 1;
    if (filters.assignedExecutive !== 'all') count += 1;
    if (filters.serviceInterest !== 'all') count += 1;
    if (filters.method !== 'all') count += 1;
    if (filters.source !== 'all') count += 1;
    if (filters.humanRequestedOnly) count += 1;
    return count;
  }, [filters]);

  const updateFilter = (patch) => {
    setFilters((prev) => ({ ...prev, ...patch }));
    setPage(1);
    setSelectedIds([]);
  };

  const clearFilters = () => {
    setSearchInput('');
    setFilters({ ...DEFAULT_FILTERS, tab: filters.tab });
    setPage(1);
    setSelectedIds([]);
  };

  const handleCallNow = (task) => {
    const params = new URLSearchParams();
    if (task.leadId) params.set('leadId', task.leadId);
    else if (task.phone) params.set('phone', task.phone);
    params.set('followUpId', task.followUpId);
    navigate(`/outbound?${params.toString()}`);
  };

  const handleQuickPatch = async (task, patch, msg) => {
    setOpenMenuId('');
    setErrorObj(null);
    try {
      await apiFetch(`/api/followups/${task.followUpId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch)
      });
      setNotice(msg);
      await load({ silent: true });
      onRefreshNotifications?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    }
  };

  const handleReopen = async (task) => {
    setOpenMenuId('');
    setErrorObj(null);
    try {
      await apiFetch(`/api/followups/${task.followUpId}/reopen`, {
        method: 'POST',
        body: JSON.stringify({ reopenReason: 'Reopened from Follow-ups list' })
      });
      setNotice(`Reopened follow-up for ${task.customerName}.`);
      await load({ silent: true });
      onRefreshNotifications?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    }
  };

  const handleBulkConfirm = async (payload) => {
    setErrorObj(null);
    try {
      const res = await apiFetch('/api/followups/bulk', {
        method: 'POST',
        body: JSON.stringify({ followUpIds: selectedIds, ...payload })
      });
      const skipNote = res.skippedAgreedCount > 0
        ? ` (${res.skippedAgreedCount} skipped to protect customer-agreed callback times)`
        : '';
      setNotice(`Updated ${res.updatedCount} follow-up task(s)${skipNote}.`);
      setSelectedIds([]);
      await load({ silent: true });
      onRefreshNotifications?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    }
  };

  const handleExportSelected = async () => {
    try {
      const qs = selectedIds.length > 0
        ? new URLSearchParams({ ids: selectedIds.join(',') })
        : buildQueryParams(true);
      const res = await apiRawFetch(`/api/followups/export?${qs.toString()}`);
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `followups-${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(`Exported ${selectedIds.length > 0 ? `${selectedIds.length} selected` : 'filtered'} follow-ups as CSV.`);
    } catch (err) {
      setErrorObj(humanizeError(err));
    }
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === tasks.length && tasks.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(tasks.map((t) => t.followUpId));
    }
  };

  const toggleSelectOne = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const overviewCards = [
    {
      id: 'today',
      label: 'Due Today',
      count: summary.dueToday,
      tone: 'border-teal-200 dark:border-teal-900 text-teal-700 dark:text-teal-300',
      activeBg: 'bg-teal-50 dark:bg-teal-950/40 ring-2 ring-teal-500/40',
      onClick: () => { setViewMode('list'); updateFilter({ tab: 'today', humanRequestedOnly: false }); }
    },
    {
      id: 'overdue',
      label: 'Overdue',
      count: summary.overdue,
      tone: summary.overdue > 0 ? 'border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300' : 'border-slate-200 dark:border-slate-800 text-slate-600',
      activeBg: 'bg-rose-50 dark:bg-rose-950/40 ring-2 ring-rose-500/40',
      onClick: () => { setViewMode('list'); updateFilter({ tab: 'overdue', humanRequestedOnly: false }); }
    },
    {
      id: 'upcoming',
      label: 'Upcoming',
      count: summary.upcoming,
      tone: 'border-sky-200 dark:border-sky-900 text-sky-700 dark:text-sky-300',
      activeBg: 'bg-sky-50 dark:bg-sky-950/40 ring-2 ring-sky-500/40',
      onClick: () => { setViewMode('list'); updateFilter({ tab: 'upcoming', humanRequestedOnly: false }); }
    },
    {
      id: 'completed',
      label: 'Completed',
      count: summary.completed,
      tone: 'border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300',
      activeBg: 'bg-emerald-50 dark:bg-emerald-950/40 ring-2 ring-emerald-500/40',
      onClick: () => { setViewMode('list'); updateFilter({ tab: 'completed', humanRequestedOnly: false }); }
    },
    {
      id: 'senior_executive',
      label: 'Senior Executive Callbacks',
      count: summary.seniorExecutive,
      tone: 'border-indigo-200 dark:border-indigo-900 text-indigo-700 dark:text-indigo-300',
      activeBg: 'bg-indigo-50 dark:bg-indigo-950/40 ring-2 ring-indigo-500/40',
      onClick: () => { setViewMode('list'); updateFilter({ tab: 'senior_executive', humanRequestedOnly: false }); }
    },
    {
      id: 'unscheduled',
      label: 'Unscheduled Requests',
      count: summary.unscheduled,
      tone: 'border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300',
      activeBg: 'bg-amber-50 dark:bg-amber-950/40 ring-2 ring-amber-500/40',
      onClick: () => { setViewMode('list'); updateFilter({ tab: 'unscheduled', humanRequestedOnly: false }); }
    }
  ];

  const tabs = [
    { id: 'needs_attention', label: 'Needs Attention', count: summary.needsAttention },
    { id: 'today', label: 'Today', count: summary.dueToday },
    { id: 'overdue', label: 'Overdue', count: summary.overdue },
    { id: 'upcoming', label: 'Upcoming', count: summary.upcoming },
    { id: 'completed', label: 'Completed', count: summary.completed },
    { id: 'cancelled', label: 'Cancelled', count: summary.cancelled },
    { id: 'all', label: 'All Follow-ups', count: summary.all }
  ];

  return (
    <div className="space-y-5">
      {/* 1. Compact Professional Page Header */}
      <PageHeader
        title="Follow-ups"
        subtitle="Manage daily customer callbacks, overdue requests, reminders, and senior executive handoffs."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => load()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => setScheduleOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold shadow-xs"
            >
              <Plus className="w-4 h-4" />
              Schedule Follow-up
            </button>
          </div>
        }
      />

      {errorObj && <FriendlyErrorNotice error={errorObj} showAdvanced={uiMode === 'advanced'} onDismiss={() => setErrorObj(null)} />}
      {notice && <StatusNotice type="success">{notice}</StatusNotice>}

      {/* 2. Follow-up Overview Dashboard (6 Clickable Cards) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {overviewCards.map((c) => {
          const active = viewMode === 'list' && filters.tab === c.id;
          return (
            <button
              key={c.id}
              type="button"
              onClick={c.onClick}
              className={`p-3.5 rounded-xl border text-left transition bg-white dark:bg-slate-900 hover:shadow-xs ${c.tone} ${active ? c.activeBg : ''}`}
            >
              <div className="text-[11px] font-semibold opacity-80 truncate">{c.label}</div>
              <div className="text-2xl font-bold mt-1 tabular-nums">{c.count}</div>
            </button>
          );
        })}
      </div>

      {/* Prominent Overdue Banner when overdue tasks exist */}
      {summary.overdue > 0 && filters.tab !== 'overdue' && viewMode === 'list' && (
        <div className="px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-rose-800 dark:text-rose-200">
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>
              <strong>{summary.overdue} overdue follow-up{summary.overdue === 1 ? '' : 's'}</strong> require your attention.
            </span>
          </div>
          <button
            type="button"
            onClick={() => updateFilter({ tab: 'overdue' })}
            className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold"
          >
            View Overdue Tasks
          </button>
        </div>
      )}

      {/* 3. Navigation Tabs + Display Mode Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {tabs.map((t) => {
            const active = viewMode === 'list' && filters.tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setViewMode('list');
                  updateFilter({ tab: t.id });
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border font-semibold transition ${
                  active
                    ? 'bg-teal-600 text-white border-teal-600'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <span>{t.label}</span>
                <span className={`px-1.5 py-0.2 rounded-full text-[10px] tabular-nums ${active ? 'bg-white/20 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}>
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold ${
              viewMode === 'list' ? 'bg-teal-600 text-white' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <List className="w-3.5 h-3.5" /> Task List
          </button>
          <button
            type="button"
            onClick={() => setViewMode('calendar')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold ${
              viewMode === 'calendar' ? 'bg-teal-600 text-white' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" /> Calendar View
          </button>
        </div>
      </div>

      {/* 4. Search & Filtering Toolbar */}
      <Card className="p-3.5 space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search customer name, mobile number or follow-up reason"
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-950 focus:bg-white dark:focus:bg-slate-900"
            />
          </div>

          <button
            type="button"
            onClick={() => updateFilter({ humanRequestedOnly: !filters.humanRequestedOnly })}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border font-semibold transition ${
              filters.humanRequestedOnly
                ? 'border-indigo-600 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50'
            }`}
          >
            <PhoneForwarded className="w-3.5 h-3.5" />
            Senior Executive Only
          </button>

          <button
            type="button"
            onClick={() => setShowFilters((s) => !s)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border font-semibold transition ${
              showFilters || activeFilterCount > 0
                ? 'border-teal-600 bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50'
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
            Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          </button>

          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl text-slate-500 hover:text-rose-600 font-semibold"
            >
              <X className="w-3.5 h-3.5" /> Clear Filters
            </button>
          )}
        </div>

        {showFilters && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-500">Date Range</span>
              <select value={filters.preset} onChange={(e) => updateFilter({ preset: e.target.value })} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="all">All Dates</option>
                <option value="today">Today</option>
                <option value="yesterday">Yesterday</option>
                <option value="7d">Last 7 Days</option>
                <option value="30d">Last 30 Days</option>
                <option value="custom">Custom Range</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-500">Task Status</span>
              <select value={filters.status} onChange={(e) => updateFilter({ status: e.target.value })} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="all">All Statuses</option>
                <option value="pending">Pending</option>
                <option value="scheduled">Scheduled</option>
                <option value="in_progress">In Progress</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-500">Follow-up Type</span>
              <select value={filters.followUpType} onChange={(e) => updateFilter({ followUpType: e.target.value })} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="all">All Types</option>
                {FOLLOWUP_TYPE_OPTIONS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-500">Priority</span>
              <select value={filters.priority} onChange={(e) => updateFilter({ priority: e.target.value })} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="all">All Priorities</option>
                <option value="high">High</option>
                <option value="normal">Normal</option>
                <option value="low">Low</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-500">Customer Interest</span>
              <select value={filters.interestLevel} onChange={(e) => updateFilter({ interestLevel: e.target.value })} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="ALL">All Interest Levels</option>
                <option value="HOT">Highly Interested</option>
                <option value="WARM">Interested</option>
                <option value="NOT_INTERESTED">Not Interested</option>
                <option value="UNKNOWN">Unknown</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-500">Assigned Executive</span>
              <select value={filters.assignedExecutive} onChange={(e) => updateFilter({ assignedExecutive: e.target.value })} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="all">All Executives</option>
                <option value="unassigned">Unassigned</option>
                {(filterOptions.executives || []).map((ex) => <option key={ex} value={ex}>{ex}</option>)}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-500">Interested service</span>
              <select value={filters.serviceInterest} onChange={(e) => updateFilter({ serviceInterest: e.target.value })} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="all">All services</option>
                {(filterOptions.services || []).map((service) => <option key={service} value={service}>{service}</option>)}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-500">Method</span>
              <select value={filters.method} onChange={(e) => updateFilter({ method: e.target.value })} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="all">All Methods</option>
                <option value="human_executive_callback">Human Executive Callback</option>
                <option value="ai_callback">AI Callback</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-500">Source</span>
              <select value={filters.source} onChange={(e) => updateFilter({ source: e.target.value })} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="all">All Sources</option>
                <option value="ai_generated">AI-generated</option>
                <option value="manual">Manually Scheduled</option>
                <option value="human_transfer">Human Transfer</option>
                <option value="imported">Imported Task</option>
                <option value="campaign">Campaign</option>
              </select>
            </label>

            {filters.preset === 'custom' && (
              <div className="grid grid-cols-2 gap-1.5">
                <label className="space-y-1">
                  <span className="text-[11px] font-semibold text-slate-500">From</span>
                  <input type="date" value={filters.dateFrom} onChange={(e) => updateFilter({ dateFrom: e.target.value })} className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-semibold text-slate-500">To</span>
                  <input type="date" value={filters.dateTo} onChange={(e) => updateFilter({ dateTo: e.target.value })} className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
                </label>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Bulk Action Bar */}
      {viewMode === 'list' && selectedIds.length > 0 && (
        <div className="px-4 py-2.5 rounded-xl bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-teal-900 dark:text-teal-200">
            {selectedIds.length} follow-up{selectedIds.length === 1 ? '' : 's'} selected
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={() => setBulkAction('assign_executive')} className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold hover:bg-slate-50">
              Assign Executive
            </button>
            <button type="button" onClick={() => setBulkAction('change_priority')} className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold hover:bg-slate-50">
              Change Priority
            </button>
            <button type="button" onClick={() => setBulkAction('reschedule')} className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold hover:bg-slate-50">
              Reschedule Selected
            </button>
            <button type="button" onClick={handleExportSelected} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold hover:bg-slate-50">
              <Download className="w-3.5 h-3.5" /> Export Selected
            </button>
            <button type="button" onClick={() => setBulkAction('cancel')} className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold">
              Cancel Selected
            </button>
            <button type="button" onClick={() => setSelectedIds([])} className="px-2 py-1.5 text-slate-500 hover:text-slate-800 font-medium">
              Clear
            </button>
          </div>
        </div>
      )}

      {/* 5. Main Content — Calendar View OR Structured Task List */}
      {viewMode === 'calendar' ? (
        <FollowupCalendarView
          todayIst={calendarData.todayIst}
          timedEvents={calendarData.timedEvents || []}
          dateOnlyEvents={calendarData.dateOnlyEvents || []}
          unscheduledQueue={calendarData.unscheduledQueue || []}
          onOpenTask={(t) => setDrawerFollowUpId(t.followUpId)}
          onReschedule={(t) => setRescheduleTarget(t)}
        />
      ) : (
        <Card className="overflow-hidden">
          {busy && tasks.length === 0 ? (
            <SkeletonTable rows={6} />
          ) : tasks.length === 0 ? (
            <div className="p-8 text-center space-y-3">
              <EmptyState
                icon={filters.tab === 'today' && summary.overdue > 0 ? AlertTriangle : CheckCircle2}
                title={
                  filters.tab === 'today' && summary.overdue > 0
                    ? 'No follow-ups scheduled for today.'
                    : 'No follow-ups match this view'
                }
                description={
                  filters.tab === 'today' && summary.overdue > 0
                    ? `You have ${summary.overdue} overdue task${summary.overdue === 1 ? '' : 's'} that need attention.`
                    : (activeFilterCount > 0
                        ? 'Try clearing your active filters or switching tabs.'
                        : 'Schedule a customer callback above to create your first task.')
                }
              />
              {filters.tab === 'today' && summary.overdue > 0 && (
                <button
                  type="button"
                  onClick={() => updateFilter({ tab: 'overdue' })}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
                >
                  View Overdue Tasks ({summary.overdue})
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Desktop Structured Table Header */}
              <div className="hidden lg:grid lg:grid-cols-12 gap-3 px-4 py-2.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-500 uppercase tracking-wider items-center">
                <div className="col-span-3 flex items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={tasks.length > 0 && selectedIds.length === tasks.length}
                    onChange={toggleSelectAll}
                    className="rounded border-slate-300 text-teal-600"
                    aria-label="Select all follow-ups"
                  />
                  <span>Customer &amp; Service</span>
                </div>
                <div className="col-span-3">Follow-up Reason &amp; Type</div>
                <div className="col-span-2">Schedule &amp; Status</div>
                <div className="col-span-2">Executive &amp; Priority</div>
                <div className="col-span-2 text-right">Actions</div>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {tasks.map((task) => {
                  const isOpenTask = ['pending', 'scheduled', 'in_progress'].includes(task.status);
                  const displayPhone = task.phone ? (isSalesExec ? maskPhoneDisplay(task.phone) : task.phone) : 'No phone';
                  const checked = selectedIds.includes(task.followUpId);
                  return (
                    <div
                      key={task.followUpId}
                      className={`px-4 py-3.5 grid grid-cols-1 lg:grid-cols-12 gap-3 items-start lg:items-center text-xs transition hover:bg-slate-50/70 dark:hover:bg-slate-800/30 ${
                        task.schedulingState === 'overdue' && isOpenTask ? 'bg-rose-50/20 dark:bg-rose-950/10' : ''
                      }`}
                    >
                      {/* Customer & Service */}
                      <div className="lg:col-span-3 flex items-start gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelectOne(task.followUpId)}
                          className="mt-1 rounded border-slate-300 text-teal-600 shrink-0"
                          aria-label={`Select ${task.customerName}`}
                        />
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setDrawerFollowUpId(task.followUpId)}
                              className="font-bold text-slate-900 dark:text-white hover:text-teal-700 dark:hover:text-teal-400 truncate text-left"
                            >
                              {task.customerName}
                            </button>
                            <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${INTEREST_STYLE[task.interestLevel] || INTEREST_STYLE.UNKNOWN}`}>
                              {task.interestLabel}
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">{displayPhone}</div>
                          <div className="text-[11px] text-slate-500 truncate">{task.serviceInterest || 'No service recorded'}</div>
                        </div>
                      </div>

                      {/* Follow-up Reason & Type */}
                      <div className="lg:col-span-3 min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                            task.isSeniorExecutive
                              ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800'
                              : 'bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                          }`}>
                            {task.isSeniorExecutive && <PhoneForwarded className="w-3 h-3" />}
                            {task.category || task.followUpTypeLabel}
                          </span>
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-slate-500">
                            {task.method === 'ai_callback' ? <Bot className="w-3 h-3 text-teal-600" /> : <UserCheck className="w-3 h-3 text-slate-400" />}
                            {task.method === 'ai_callback' ? 'AI Callback' : 'Human'}
                          </span>
                        </div>
                        <p className="text-slate-700 dark:text-slate-300 line-clamp-2 leading-snug">
                          {task.reason || 'Follow up on customer inquiry.'}
                        </p>
                        {task.transferStatusLabel && task.isSeniorExecutive && (
                          <div className="text-[10px] text-indigo-700 dark:text-indigo-300 font-medium">
                            Transfer: {task.transferStatusLabel}
                          </div>
                        )}
                      </div>

                      {/* Schedule & Status */}
                      <div className="lg:col-span-2 space-y-1">
                        <div className={`font-semibold inline-flex items-center gap-1 ${
                          task.schedulingState === 'overdue' && isOpenTask
                            ? 'text-rose-700 dark:text-rose-300'
                            : task.schedulingState === 'due_today' && isOpenTask
                              ? 'text-teal-700 dark:text-teal-300'
                              : 'text-slate-700 dark:text-slate-300'
                        }`}>
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span>{task.dueDisplay}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${STATUS_STYLE[task.status] || STATUS_STYLE.pending}`}>
                            {task.statusLabel}
                          </span>
                          {task.dateNeedsReview && isOpenTask && (
                            <span title={task.dateReviewReason} className="text-[10px] text-amber-700 dark:text-amber-300 font-medium">
                              Needs time check
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Executive & Priority */}
                      <div className="lg:col-span-2 space-y-1">
                        <div className="text-slate-700 dark:text-slate-200 font-medium truncate">
                          {task.assignedExecutive || 'Unassigned'}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            title={task.priorityReason || `${task.priorityLabel} priority`}
                            className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${PRIORITY_STYLE[task.priority] || PRIORITY_STYLE.normal}`}
                          >
                            {task.priorityLabel}
                          </span>
                          {task.source === 'ai_generated' && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] text-slate-400" title="AI-generated from conversation">
                              <Sparkles className="w-2.5 h-2.5" /> AI
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Quick Actions */}
                      <div className="lg:col-span-2 flex flex-wrap items-center justify-start lg:justify-end gap-1.5 relative">
                        {isOpenTask && !task.effectiveDoNotCall && task.phone && (
                          <button
                            type="button"
                            onClick={() => handleCallNow(task)}
                            title="Open Make a Call with customer & follow-up context"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold"
                          >
                            <PhoneOutgoing className="w-3.5 h-3.5" />
                            Call Now
                          </button>
                        )}
                        {isOpenTask && (
                          <>
                            <button
                              type="button"
                              onClick={() => setRescheduleTarget(task)}
                              title="Reschedule follow-up"
                              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 text-slate-700 dark:text-slate-300"
                            >
                              <CalendarClock className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setCompleteTarget(task)}
                              title="Mark Complete"
                              className="p-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                        {!isOpenTask && (
                          <button
                            type="button"
                            onClick={() => handleReopen(task)}
                            title="Reopen follow-up"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 font-semibold"
                          >
                            <RotateCcw className="w-3.5 h-3.5" /> Reopen
                          </button>
                        )}

                        <div className="relative" ref={openMenuId === task.followUpId ? menuRef : null}>
                          <button
                            type="button"
                            onClick={() => setOpenMenuId((cur) => (cur === task.followUpId ? '' : task.followUpId))}
                            title="More Actions"
                            aria-label="More Actions"
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 text-slate-600 dark:text-slate-300"
                          >
                            <MoreHorizontal className="w-3.5 h-3.5" />
                          </button>

                          {openMenuId === task.followUpId && (
                            <div className="absolute right-0 top-9 w-52 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl py-1 z-30 text-xs">
                              <button
                                type="button"
                                onClick={() => { setOpenMenuId(''); setDrawerFollowUpId(task.followUpId); }}
                                className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                              >
                                <Eye className="w-3.5 h-3.5 text-teal-600" /> View Details
                              </button>
                              {task.leadId && (
                                <button
                                  type="button"
                                  onClick={() => { setOpenMenuId(''); navigate(`/leads?lead=${encodeURIComponent(task.leadId)}`); }}
                                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                                >
                                  <User className="w-3.5 h-3.5 text-slate-500" /> View Customer
                                </button>
                              )}
                              {task.callId && (
                                <button
                                  type="button"
                                  onClick={() => { setOpenMenuId(''); navigate(`/calls/${encodeURIComponent(task.callId)}`); }}
                                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                                >
                                  <Clock className="w-3.5 h-3.5 text-slate-500" /> View Previous Conversation
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => { setOpenMenuId(''); setNoteTarget(task); }}
                                className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                              >
                                <MessageSquarePlus className="w-3.5 h-3.5 text-slate-500" /> Add Note
                              </button>
                              <button
                                type="button"
                                onClick={() => handleQuickPatch(
                                  task,
                                  { priority: task.priority === 'high' ? 'normal' : 'high' },
                                  `Priority updated for ${task.customerName}.`
                                )}
                                className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                              >
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                                {task.priority === 'high' ? 'Set Normal Priority' : 'Mark High Priority'}
                              </button>
                              {user?.name && task.assignedExecutive !== user.name && (
                                <button
                                  type="button"
                                  onClick={() => handleQuickPatch(
                                    task,
                                    { assignedExecutive: user.name },
                                    `Assigned ${task.customerName} to ${user.name}.`
                                  )}
                                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                                >
                                  <UserCheck className="w-3.5 h-3.5 text-teal-600" /> Assign to Me
                                </button>
                              )}
                              {isOpenTask && (
                                <button
                                  type="button"
                                  onClick={() => { setOpenMenuId(''); setCancelTarget(task); }}
                                  className="w-full text-left px-3 py-2 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-700 dark:text-rose-300 flex items-center gap-2 border-t border-slate-100 dark:border-slate-800 mt-1 pt-2"
                                >
                                  <XCircle className="w-3.5 h-3.5" /> Cancel Follow-up
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Pagination Footer */}
              <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
                <div className="flex items-center gap-2">
                  <span>
                    Showing <strong>{total === 0 ? 0 : (page - 1) * limit + 1}–{Math.min(page * limit, total)}</strong> of <strong>{total}</strong>
                  </span>
                  {duplicateGroupsCount > 0 && (
                    <span className="text-[11px] text-amber-700 dark:text-amber-300">
                      · {duplicateGroupsCount} duplicate group(s) detected
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-1.5">
                    <span className="text-[11px] text-slate-500">Per page</span>
                    <select
                      value={limit}
                      onChange={(e) => { setLimit(Number(e.target.value)); setPage(1); }}
                      className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50"
                      aria-label="Previous page"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <span className="px-2 font-semibold">Page {page} / {totalPages}</span>
                    <button
                      type="button"
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50"
                      aria-label="Next page"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </Card>
      )}

      {/* Modals & Details Drawer */}
      <FollowupScheduleModal
        company={company}
        open={scheduleOpen}
        onClose={() => {
          setScheduleOpen(false);
          if (searchParams.get('action')) setSearchParams({});
        }}
        executives={filterOptions.executives || []}
        user={user}
        onCreated={() => {
          setNotice('Follow-up scheduled successfully.');
          load({ silent: true });
          onRefreshNotifications?.();
        }}
      />

      <RescheduleFollowupModal
        task={rescheduleTarget}
        onClose={() => setRescheduleTarget(null)}
        onSaved={(updated) => {
          setNotice(`Rescheduled follow-up for ${updated?.customerName || 'customer'}.`);
          load({ silent: true });
          onRefreshNotifications?.();
        }}
      />

      <CompleteFollowupModal
        task={completeTarget}
        executives={filterOptions.executives || []}
        onClose={() => setCompleteTarget(null)}
        onCompleted={(res) => {
          setNotice(res?.nextFollowUp
            ? 'Follow-up completed and next follow-up scheduled.'
            : 'Follow-up marked as completed.');
          load({ silent: true });
          onRefreshNotifications?.();
        }}
      />

      <CancelFollowupModal
        task={cancelTarget}
        onClose={() => setCancelTarget(null)}
        onCancelled={(updated) => {
          setNotice(`Cancelled follow-up for ${updated?.customerName || 'customer'}.`);
          load({ silent: true });
          onRefreshNotifications?.();
        }}
      />

      <AddFollowupNoteModal
        task={noteTarget}
        onClose={() => setNoteTarget(null)}
        onSaved={(updated) => {
          setNotice(`Saved note for ${updated?.customerName || 'customer'}.`);
          load({ silent: true });
        }}
      />

      <BulkFollowupModal
        action={bulkAction}
        selectedCount={selectedIds.length}
        executives={filterOptions.executives || []}
        onClose={() => setBulkAction('')}
        onConfirm={handleBulkConfirm}
      />

      <FollowupDetailsDrawer
        company={company}
        followUpId={drawerFollowUpId}
        open={Boolean(drawerFollowUpId)}
        uiMode={uiMode}
        user={user}
        executives={filterOptions.executives || []}
        onClose={() => {
          setDrawerFollowUpId('');
          if (searchParams.get('open')) setSearchParams({});
        }}
        onCallNow={(t) => handleCallNow(t)}
        onReschedule={(t) => setRescheduleTarget(t)}
        onComplete={(t) => setCompleteTarget(t)}
        onCancel={(t) => setCancelTarget(t)}
        onOpenCustomer={(leadId) => navigate(`/leads?lead=${encodeURIComponent(leadId)}`)}
        onOpenCall={(callId) => navigate(`/calls/${encodeURIComponent(callId)}`)}
        onUpdated={() => {
          load({ silent: true });
          onRefreshNotifications?.();
        }}
      />
    </div>
  );
}
