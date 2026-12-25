import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Archive,
  CalendarCheck,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  Filter,
  GitMerge,
  Kanban,
  Megaphone,
  MoreHorizontal,
  PhoneOutgoing,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Table2,
  Tag,
  Trash2,
  Upload,
  UserCheck,
  Users,
  X
} from 'lucide-react';
import {
  ConfirmActionModal,
  EmptyState,
  FriendlyErrorNotice,
  Modal,
  SkeletonTable,
  StatusNotice
} from '../../components/UI.jsx';
import LeadAddEditModal from './LeadAddEditModal.jsx';
import LeadImportModal from './LeadImportModal.jsx';
import LeadDuplicatesModal from './LeadDuplicatesModal.jsx';
import LeadPipelineView, { PIPELINE_STAGES } from './LeadPipelineView.jsx';
import LeadProfileDrawer from './LeadProfileDrawer.jsx';
import { apiFetch, apiRawFetch, formatDateTime } from '../../lib/api.js';
import { humanizeError, maskPhoneDisplay } from '../../lib/friendlyErrors.js';

const OPTIONAL_COLUMNS = [
  { key: 'business', label: 'Business' },
  { key: 'service', label: 'Interested Service' },
  { key: 'stage', label: 'Lead Stage' },
  { key: 'lastContacted', label: 'Last Contacted' },
  { key: 'nextFollowup', label: 'Next Follow-up' },
  { key: 'assigned', label: 'Assigned Executive' }
];

const DEFAULT_VISIBLE_COLS = {
  business: true,
  service: true,
  stage: true,
  lastContacted: true,
  nextFollowup: true,
  assigned: true
};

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

export default function LeadsPage({ uiMode = 'simple', user, company = null, onRefreshNotifications }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const role = user?.role || 'agent';
  const isAdmin = role === 'admin';
  const isManagerOrAdmin = isAdmin || role === 'manager';
  const isSalesExec = role === 'agent';
  const activeCompanyId = company?.companyId || '';
  const activeCompanyIdRef = useRef(activeCompanyId);
  activeCompanyIdRef.current = activeCompanyId;
  const isDefaultCompany = !company || company.isDefault !== false;
  const companyName = company?.name || 'Your Company';
  const qualificationFields = company?.profile?.qualification?.fields || [];
  const approvedServices = [...(company?.profile?.services || []), ...(company?.profile?.products || [])]
    .filter((item) => item && typeof item === 'object' && item.status === 'confirmed')
    .map((item) => String(item.name || '').trim())
    .filter(Boolean);
  const qualificationFieldSignature = qualificationFields.map((field) => field.key).join('|');

  // View mode & column visibility
  const [viewMode, setViewMode] = useState('table'); // 'table' | 'pipeline'
  const [visibleCols, setVisibleCols] = useState(DEFAULT_VISIBLE_COLS);
  const [colsMenuOpen, setColsMenuOpen] = useState(false);

  // Filters (initialized & persisted in URL params)
  const [searchInput, setSearchInput] = useState(() => searchParams.get('q') || '');
  const [debouncedQ, setDebouncedQ] = useState(() => searchParams.get('q') || '');
  const [category, setCategory] = useState(() => searchParams.get('category') || '');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState({
    interestLevel: searchParams.get('interestLevel') || '',
    contactStatus: '',
    serviceInterest: '',
    leadSource: '',
    assignedAgent: '',
    followupStatus: '',
    siteVisitStatus: '',
    ...Object.fromEntries(qualificationFields.map((field) => [`qualification.${field.key}`, ''])),
    eligibility: '',
    dateAddedPreset: '',
    lastContactedPreset: '',
    archived: 'false'
  });

  // Pagination (default 10)
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Data
  const [leads, setLeads] = useState([]);
  const configuredPipelineStages = Array.isArray(company?.profile?.pipelineStages) && company.profile.pipelineStages.length
    ? company.profile.pipelineStages.map((stage) => ({ ...stage, dot: 'bg-teal-500' }))
    : PIPELINE_STAGES;
  const pipelineStageOptions = [
    ...configuredPipelineStages,
    ...PIPELINE_STAGES.filter((stage) => leads.some((lead) => lead.salesStage === stage.id) && !configuredPipelineStages.some((configured) => configured.id === stage.id))
  ];
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [categoryCounts, setCategoryCounts] = useState({
    all: 0, HOT: 0, WARM: 0, FOLLOW_UP: 0, NOT_INTERESTED: 0, NOT_CONTACTED: 0, DO_NOT_CALL: 0, interested: 0
  });
  const [duplicateGroupsCount, setDuplicateGroupsCount] = useState(0);
  const [filterOptions, setFilterOptions] = useState({ projects: [], services: [], leadSources: [], executives: [] });
  const [executives, setExecutives] = useState([]);

  useEffect(() => {
    setLeads([]);
    setTotal(0);
    setSelectedIds(new Set());
    setFilters((current) => ({
      ...Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith('qualification.'))),
      serviceInterest: '',
      assignedAgent: '',
      leadSource: '',
      followupStatus: '',
      siteVisitStatus: ''
    }));
    setPage(1);
  }, [company?.companyId, qualificationFieldSignature]);

  // Selection & Bulk Actions
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [bulkModal, setBulkModal] = useState(null); // { action, title, value, extra }
  const [bulkBusy, setBulkBusy] = useState(false);

  // Modals & Drawers
  const [profileDrawer, setProfileDrawer] = useState(() => ({
    open: Boolean(searchParams.get('lead') || searchParams.get('leadId')),
    leadId: searchParams.get('lead') || searchParams.get('leadId') || '',
    tab: 'overview'
  }));
  const [addEditModal, setAddEditModal] = useState({ open: searchParams.get('action') === 'add', lead: null });
  const [importOpen, setImportOpen] = useState(false);
  const [duplicatesOpen, setDuplicatesOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);

  // Menus & UI feedback
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [openRowMenuId, setOpenRowMenuId] = useState('');
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [errorObj, setErrorObj] = useState(null);

  const exportRef = useRef(null);
  const colsRef = useRef(null);
  const rowMenuRef = useRef(null);
  const leadsAbortRef = useRef(null);

  useEffect(() => {
    const onDocClick = (e) => {
      if (exportRef.current && !exportRef.current.contains(e.target)) setExportMenuOpen(false);
      if (colsRef.current && !colsRef.current.contains(e.target)) setColsMenuOpen(false);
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

  // Load executives list once
  useEffect(() => {
    apiFetch('/api/leads/executives')
      .then((res) => setExecutives(res.executives || []))
      .catch(() => {});
  }, []);

  // Sync deep-links from other pages (Dashboard, Call History, Outbound)
  useEffect(() => {
    const lid = searchParams.get('lead') || searchParams.get('leadId');
    if (lid) setProfileDrawer({ open: true, leadId: lid, tab: 'overview' });
    const urlCat = searchParams.get('category');
    if (urlCat !== null && urlCat !== category) {
      setCategory(urlCat);
      setPage(1);
    }
    if (searchParams.get('action') === 'add') {
      setAddEditModal({ open: true, lead: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const buildQueryParams = useCallback(() => {
    const params = new URLSearchParams();
    if (debouncedQ) params.set('q', debouncedQ);
    if (category) params.set('category', category);
    for (const [k, v] of Object.entries(filters)) {
      if (v && v !== 'all' && !(k === 'archived' && v === 'false')) {
        params.set(k, v);
      }
    }
    return params;
  }, [debouncedQ, category, filters]);

  const load = useCallback(async ({ silent = false } = {}) => {
    leadsAbortRef.current?.abort();
    const controller = new AbortController();
    leadsAbortRef.current = controller;
    if (!silent) setBusy(true);
    setErrorObj(null);
    try {
      const params = buildQueryParams();
      params.set('page', String(viewMode === 'pipeline' ? 1 : page));
      params.set('limit', String(viewMode === 'pipeline' ? 200 : pageSize));
      const res = await apiFetch(`/api/leads?${params.toString()}`, {
        companyId: activeCompanyId || undefined,
        signal: controller.signal
      });
      if (controller.signal.aborted || activeCompanyIdRef.current !== activeCompanyId) return;
      let loadedLeads = res.leads || [];
      if (viewMode === 'pipeline' && Number(res.totalPages || 1) > 1) {
        const pageRequests = Array.from({ length: Number(res.totalPages) - 1 }, (_, index) => {
          const pageParams = new URLSearchParams(params);
          pageParams.set('page', String(index + 2));
          return apiFetch(`/api/leads?${pageParams.toString()}`, {
            companyId: activeCompanyId || undefined,
            signal: controller.signal
          });
        });
        const pageResults = await Promise.all(pageRequests);
        if (controller.signal.aborted || activeCompanyIdRef.current !== activeCompanyId) return;
        loadedLeads = [...loadedLeads, ...pageResults.flatMap((result) => result.leads || [])];
      }
      setLeads(loadedLeads);
      setTotal(Number(res.total ?? (res.leads || []).length));
      setTotalPages(Math.max(1, Number(res.totalPages || 1)));
      if (res.categoryCounts) setCategoryCounts(res.categoryCounts);
      if (res.duplicateGroupsCount !== undefined) setDuplicateGroupsCount(res.duplicateGroupsCount);
      if (res.filterOptions) setFilterOptions(res.filterOptions);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (activeCompanyIdRef.current === activeCompanyId) setErrorObj(humanizeError(err));
    } finally {
      if (!silent && !controller.signal.aborted && activeCompanyIdRef.current === activeCompanyId) setBusy(false);
    }
  }, [buildQueryParams, page, pageSize, viewMode, activeCompanyId]);

  useEffect(() => {
    load();
    return () => leadsAbortRef.current?.abort();
  }, [load]);

  const handleCategoryClick = (nextCat) => {
    const val = category === nextCat ? '' : nextCat;
    setCategory(val);
    setPage(1);
    const next = new URLSearchParams(searchParams);
    if (val) next.set('category', val);
    else next.delete('category');
    setSearchParams(next, { replace: true });
  };

  const handleMoveStage = async (leadId, salesStage) => {
    try {
      await apiFetch(`/api/leads/${leadId}`, {
        method: 'PATCH',
        body: JSON.stringify({ salesStage, stageReason: 'Moved in Sales Pipeline' })
      });
      setNotice('Sales stage updated.');
      await load({ silent: true });
    } catch (err) {
      setErrorObj(humanizeError(err));
    }
  };

  const handleArchiveToggle = async (lead) => {
    setOpenRowMenuId('');
    try {
      const nextArchived = !lead.archived;
      await apiFetch(`/api/leads/${lead.leadId}`, {
        method: 'PATCH',
        body: JSON.stringify({ archived: nextArchived })
      });
      setNotice(nextArchived ? `Archived "${lead.name}". Call history and DNC preferences remain preserved.` : `Restored "${lead.name}".`);
      await load({ silent: true });
      onRefreshNotifications?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    }
  };

  const handlePermanentDelete = async () => {
    if (!deleteTarget) return;
    setBulkBusy(true);
    try {
      await apiFetch(`/api/leads/${deleteTarget.leadId}`, { method: 'DELETE' });
      if (profileDrawer.leadId === deleteTarget.leadId) setProfileDrawer({ open: false, leadId: '', tab: 'overview' });
      setDeleteTarget(null);
      setNotice('Customer permanently deleted.');
      await load({ silent: true });
      onRefreshNotifications?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExport = async ({ format = 'csv', scope = 'filtered' }) => {
    setExportMenuOpen(false);
    setExportBusy(true);
    setErrorObj(null);
    setNotice('');
    try {
      const params = buildQueryParams();
      params.set('format', format);
      params.set('scope', scope);
      if (scope === 'selected' && selectedIds.size > 0) {
        params.set('leadIds', [...selectedIds].join(','));
      }
      const res = await apiRawFetch(`/api/leads/export?${params.toString()}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Could not export customers.');
      }
      const blob = await res.blob();
      const ext = format === 'xlsx' ? 'xlsx' : 'csv';
      const dateTag = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `customers-${dateTag}.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setNotice(`Exported customers as ${format === 'xlsx' ? 'Excel (.xlsx)' : 'CSV'}.`);
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setExportBusy(false);
    }
  };

  const handleBulkSubmit = async (e) => {
    e.preventDefault();
    if (!bulkModal || selectedIds.size === 0) return;
    setBulkBusy(true);
    setErrorObj(null);
    setNotice('');
    try {
      const body = { leadIds: [...selectedIds], action: bulkModal.action };
      if (bulkModal.action === 'assign_executive') body.assignedAgent = bulkModal.value;
      if (bulkModal.action === 'update_stage') body.salesStage = bulkModal.value;
      if (bulkModal.action === 'add_tag') body.tag = bulkModal.value.trim();
      if (bulkModal.action === 'change_service') body.serviceInterest = bulkModal.value.trim();
      if (bulkModal.action === 'schedule_followup') {
        body.callbackTime = `${bulkModal.value} ${bulkModal.extra || '11:00'}`.trim();
      }
      if (bulkModal.action === 'add_to_campaign') body.campaignName = bulkModal.value.trim();

      const res = await apiFetch('/api/leads/bulk', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      setBulkModal(null);
      setSelectedIds(new Set());
      if (bulkModal.action === 'add_to_campaign' && res.campaign) {
        setNotice(`Created draft campaign "${res.campaign.name}" with ${res.updatedCount} eligible customer(s)${res.skippedCount ? ` (${res.skippedCount} ineligible skipped)` : ''}. No calls were started automatically.`);
      } else {
        setNotice(`Updated ${res.updatedCount} customer record(s)${res.skippedCount ? ` (${res.skippedCount} skipped)` : ''}.`);
      }
      await load({ silent: true });
      onRefreshNotifications?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleCallCustomer = useCallback((lead) => {
    if (!lead) return;
    const target = lead.leadId
      ? `/outbound?leadId=${encodeURIComponent(lead.leadId)}`
      : `/outbound?phone=${encodeURIComponent(lead.phone || '')}`;
    navigate(target);
  }, [navigate]);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (debouncedQ) n += 1;
    if (category) n += 1;
    for (const [k, v] of Object.entries(filters)) {
      if (v && v !== 'all' && !(k === 'archived' && v === 'false')) n += 1;
    }
    return n;
  }, [debouncedQ, category, filters]);

  const clearAllFilters = () => {
    setSearchInput('');
    setDebouncedQ('');
    setCategory('');
    setFilters({
      interestLevel: '',
      contactStatus: '',
      serviceInterest: '',
      leadSource: '',
      assignedAgent: '',
      followupStatus: '',
      siteVisitStatus: '',
      ...Object.fromEntries(qualificationFields.map((field) => [`qualification.${field.key}`, ''])),
      eligibility: '',
      dateAddedPreset: '',
      lastContactedPreset: '',
      archived: 'false'
    });
    setPage(1);
    setSearchParams({}, { replace: true });
  };

  const allOnPageSelected = leads.length > 0 && leads.every((l) => selectedIds.has(l.leadId));
  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) leads.forEach((l) => next.delete(l.leadId));
      else leads.forEach((l) => next.add(l.leadId));
      return next;
    });
  };
  const toggleRow = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const overviewCards = [
    { key: '', label: 'Total Customers', value: categoryCounts.all, accent: 'text-slate-900 dark:text-white' },
    { key: 'hot', label: 'Highly Interested', value: categoryCounts.HOT, accent: 'text-rose-700 dark:text-rose-300' },
    { key: 'warm', label: 'Interested', value: categoryCounts.WARM, accent: 'text-emerald-700 dark:text-emerald-300' },
    { key: 'follow_up', label: 'Follow-up Required', value: categoryCounts.FOLLOW_UP, accent: 'text-amber-700 dark:text-amber-300' },
    { key: 'not_contacted', label: 'Not Yet Contacted', value: categoryCounts.NOT_CONTACTED, accent: 'text-sky-700 dark:text-sky-300' },
    { key: 'not_interested', label: 'Not Interested', value: categoryCounts.NOT_INTERESTED, accent: 'text-slate-600 dark:text-slate-300' },
    { key: 'do_not_call', label: 'Do Not Call', value: categoryCounts.DO_NOT_CALL, accent: 'text-red-700 dark:text-red-300' }
  ];

  const pageNumbers = useMemo(() => buildPageNumbers(page, totalPages), [page, totalPages]);

  return (
    <div className="space-y-5">
      {/* Clean Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Customers &amp; Leads</h1>
          <p className="text-xs text-slate-500 mt-1">
            Manage customer profiles, sales stages, follow-ups, appointments, and call outreach.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => load()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-3 py-2 font-semibold text-slate-700 dark:text-slate-200"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} /> Refresh
          </button>

          {isManagerOrAdmin && duplicateGroupsCount > 0 && (
            <button
              type="button"
              onClick={() => setDuplicatesOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 px-3 py-2 font-semibold hover:bg-amber-100"
            >
              <GitMerge className="w-3.5 h-3.5" />
              Duplicates ({duplicateGroupsCount})
            </button>
          )}

          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-3 py-2 font-semibold text-slate-700 dark:text-slate-200"
          >
            <Upload className="w-3.5 h-3.5" /> Import Customers
          </button>

          {isManagerOrAdmin && (
            <div className="relative" ref={exportRef}>
              <button
                type="button"
                disabled={exportBusy}
                onClick={() => setExportMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-3 py-2 font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                {exportBusy ? 'Exporting…' : 'Export Customers'}
                <ChevronDown className="w-3.5 h-3.5 opacity-60" />
              </button>
              {exportMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-56 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1.5 z-30 text-xs">
                  <div className="px-3 py-1 text-[10px] font-bold uppercase text-slate-400">Filtered ({total})</div>
                  <button type="button" onClick={() => handleExport({ format: 'csv', scope: 'filtered' })} className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium">
                    <Download className="w-3.5 h-3.5 text-teal-600" /> Filtered CSV
                  </button>
                  <button type="button" onClick={() => handleExport({ format: 'xlsx', scope: 'filtered' })} className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium">
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" /> Filtered Excel (.xlsx)
                  </button>
                  {selectedIds.size > 0 && (
                    <>
                      <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                      <div className="px-3 py-1 text-[10px] font-bold uppercase text-slate-400">Selected ({selectedIds.size})</div>
                      <button type="button" onClick={() => handleExport({ format: 'csv', scope: 'selected' })} className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium">
                        <Download className="w-3.5 h-3.5 text-teal-600" /> Selected CSV
                      </button>
                      <button type="button" onClick={() => handleExport({ format: 'xlsx', scope: 'selected' })} className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium">
                        <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" /> Selected Excel (.xlsx)
                      </button>
                    </>
                  )}
                  <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                  <div className="px-3 py-1 text-[10px] font-bold uppercase text-slate-400">All Authorised ({categoryCounts.all})</div>
                  <button type="button" onClick={() => handleExport({ format: 'csv', scope: 'all' })} className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium">
                    <Download className="w-3.5 h-3.5 text-slate-500" /> All Customers CSV
                  </button>
                  <button type="button" onClick={() => handleExport({ format: 'xlsx', scope: 'all' })} className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium">
                    <FileSpreadsheet className="w-3.5 h-3.5 text-slate-500" /> All Customers Excel (.xlsx)
                  </button>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setAddEditModal({ open: true, lead: null })}
            className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white px-4 py-2 font-bold shadow-xs"
          >
            <Plus className="w-4 h-4" /> Add Customer
          </button>
        </div>
      </div>

      {errorObj && <FriendlyErrorNotice error={errorObj} showAdvanced={isAdmin && uiMode === 'advanced'} onDismiss={() => setErrorObj(null)} />}
      {notice && <StatusNotice type="success">{notice}</StatusNotice>}

      {/* 7 Compact Clickable Overview Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
        {overviewCards.map((card) => {
          const active = category === card.key;
          return (
            <button
              key={card.label}
              type="button"
              onClick={() => handleCategoryClick(card.key)}
              className={`text-left rounded-xl border px-3.5 py-3 bg-white dark:bg-slate-900 shadow-2xs transition ${
                active
                  ? 'border-teal-500 ring-1 ring-teal-500/30 bg-teal-50/40 dark:bg-teal-950/25'
                  : 'border-slate-200/80 dark:border-slate-800 hover:border-slate-300'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500 truncate">{card.label}</div>
              <div className={`mt-1 text-xl font-bold ${card.accent}`}>{card.value}</div>
            </button>
          );
        })}
      </div>

      {/* Contextual Bulk Action Toolbar */}
      {selectedIds.size > 0 && (
        <div className="rounded-xl border border-teal-300 dark:border-teal-800 bg-teal-50/80 dark:bg-teal-950/40 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 font-bold text-teal-900 dark:text-teal-200">
            <span>{selectedIds.size} customer{selectedIds.size === 1 ? '' : 's'} selected</span>
            <button type="button" onClick={() => setSelectedIds(new Set())} className="text-[11px] font-semibold underline opacity-80 hover:opacity-100">
              Clear
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {isManagerOrAdmin && (
              <button type="button" onClick={() => setBulkModal({ action: 'assign_executive', title: 'Assign Executive', value: executives[0]?.name || 'Unassigned' })} className="inline-flex items-center gap-1 rounded-lg bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800 px-2.5 py-1.5 font-semibold hover:bg-teal-50">
                <UserCheck className="w-3.5 h-3.5" /> Assign
              </button>
            )}
            <button type="button" onClick={() => setBulkModal({ action: 'update_stage', title: 'Update Sales Stage', value: 'interested' })} className="inline-flex items-center gap-1 rounded-lg bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800 px-2.5 py-1.5 font-semibold hover:bg-teal-50">
              <Kanban className="w-3.5 h-3.5" /> Stage
            </button>
            <button type="button" onClick={() => setBulkModal({ action: 'add_tag', title: 'Add Tag', value: '' })} className="inline-flex items-center gap-1 rounded-lg bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800 px-2.5 py-1.5 font-semibold hover:bg-teal-50">
              <Tag className="w-3.5 h-3.5" /> Tag
            </button>
            <button type="button" disabled={!approvedServices.length} onClick={() => setBulkModal({ action: 'change_service', title: 'Set Interested Service', value: approvedServices[0] || '' })} className="inline-flex items-center gap-1 rounded-lg bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800 px-2.5 py-1.5 font-semibold hover:bg-teal-50 disabled:opacity-50">
              Service
            </button>
            <button type="button" onClick={() => setBulkModal({ action: 'schedule_followup', title: 'Schedule Bulk Follow-up', value: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()), extra: '11:00' })} className="inline-flex items-center gap-1 rounded-lg bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800 px-2.5 py-1.5 font-semibold hover:bg-teal-50">
              <CalendarClock className="w-3.5 h-3.5" /> Follow-up
            </button>
            {isManagerOrAdmin && (
              <button type="button" onClick={() => handleExport({ format: 'xlsx', scope: 'selected' })} className="inline-flex items-center gap-1 rounded-lg bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800 px-2.5 py-1.5 font-semibold hover:bg-teal-50">
                <Download className="w-3.5 h-3.5" /> Export
              </button>
            )}
            <button type="button" onClick={() => setBulkModal({ action: 'add_to_campaign', title: 'Add Eligible Customers to Draft Campaign', value: `Outreach (${selectedIds.size} leads)` })} className="inline-flex items-center gap-1 rounded-lg bg-teal-600 hover:bg-teal-700 text-white px-2.5 py-1.5 font-semibold">
              <Megaphone className="w-3.5 h-3.5" /> Add to Campaign
            </button>
            {isManagerOrAdmin && (
              <button type="button" onClick={() => setBulkModal({ action: filters.archived === 'only' ? 'restore' : 'archive', title: filters.archived === 'only' ? 'Restore Selected Customers' : 'Archive Selected Customers', value: '' })} className="inline-flex items-center gap-1 rounded-lg bg-white dark:bg-slate-900 border border-rose-200 text-rose-700 px-2.5 py-1.5 font-semibold hover:bg-rose-50">
                <Archive className="w-3.5 h-3.5" /> {filters.archived === 'only' ? 'Restore' : 'Archive'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Directory / Pipeline Card */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
        {/* Search, View Switcher & Filter Toggle Toolbar */}
        <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2.5 flex-1">
              <div className="relative flex-1 min-w-[240px] max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search customer name, mobile number or location"
                  className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs focus:border-teal-500 focus:outline-none"
                />
                {searchInput && (
                  <button type="button" onClick={() => setSearchInput('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600" aria-label="Clear search">
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setFiltersOpen((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 font-semibold transition ${
                  filtersOpen || activeFilterCount > 0
                    ? 'border-teal-500 bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-200'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
                }`}
              >
                <Filter className="w-3.5 h-3.5" />
                Filters
                {activeFilterCount > 0 && (
                  <span className="rounded-full bg-teal-600 text-white px-1.5 text-[10px] font-bold">{activeFilterCount}</span>
                )}
              </button>

              {activeFilterCount > 0 && (
                <button type="button" onClick={clearAllFilters} className="font-semibold text-teal-700 dark:text-teal-300 hover:underline">
                  Clear Filters
                </button>
              )}
            </div>

            {/* Table / Pipeline Switcher & Column Customizer */}
            <div className="flex items-center gap-2">
              {viewMode === 'table' && (
                <div className="relative" ref={colsRef}>
                  <button
                    type="button"
                    onClick={() => setColsMenuOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50"
                  >
                    <Columns3 className="w-3.5 h-3.5" /> Columns
                  </button>
                  {colsMenuOpen && (
                    <div className="absolute right-0 mt-1.5 w-48 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg p-2 z-30 space-y-1">
                      {OPTIONAL_COLUMNS.map((c) => (
                        <label key={c.key} className="flex items-center gap-2 px-2 py-1 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(visibleCols[c.key])}
                            onChange={(e) => setVisibleCols((v) => ({ ...v, [c.key]: e.target.checked }))}
                          />
                          <span>{c.label}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800 p-0.5 font-semibold">
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg transition ${
                    viewMode === 'table' ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-2xs' : 'text-slate-500'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" /> Table
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('pipeline')}
                  className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg transition ${
                    viewMode === 'pipeline' ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-2xs' : 'text-slate-500'
                  }`}
                >
                  <Kanban className="w-3.5 h-3.5" /> Pipeline
                </button>
              </div>
            </div>
          </div>

          {/* Expandable Advanced Filters Grid */}
          {filtersOpen && (
            <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <select aria-label="Interest level" value={filters.interestLevel} onChange={(e) => { setFilters((f) => ({ ...f, interestLevel: e.target.value })); setPage(1); }} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs">
                <option value="">Interest: Any</option>
                <option value="HOT">Highly Interested</option>
                <option value="WARM">Interested</option>
                <option value="NOT_INTERESTED">Not Interested</option>
                <option value="UNKNOWN">Unknown</option>
              </select>

              <select aria-label="Contact status" value={filters.contactStatus} onChange={(e) => { setFilters((f) => ({ ...f, contactStatus: e.target.value })); setPage(1); }} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs">
                <option value="">Contact: Any</option>
                <option value="not_yet_contacted">Not Yet Contacted</option>
                <option value="contact_attempted">Contact Attempted</option>
                <option value="contacted">Contacted</option>
                <option value="unable_to_reach">Unable to Reach</option>
              </select>


              <select aria-label="Interested service" value={filters.serviceInterest} onChange={(e) => { setFilters((f) => ({ ...f, serviceInterest: e.target.value })); setPage(1); }} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs">
                <option value="">Service: Any</option>
                {filterOptions.services.map((service) => <option key={service} value={service}>{service}</option>)}
              </select>


              <select aria-label="Lead source" value={filters.leadSource} onChange={(e) => { setFilters((f) => ({ ...f, leadSource: e.target.value })); setPage(1); }} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs">
                <option value="">Source: Any</option>
                {filterOptions.leadSources.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>

              <select aria-label="Assigned executive" value={filters.assignedAgent} onChange={(e) => { setFilters((f) => ({ ...f, assignedAgent: e.target.value })); setPage(1); }} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs">
                <option value="">Executive: Any</option>
                <option value="Unassigned">Unassigned</option>
                {filterOptions.executives.map((ex) => <option key={ex} value={ex}>{ex}</option>)}
              </select>

              <select aria-label="Follow-up status" value={filters.followupStatus} onChange={(e) => { setFilters((f) => ({ ...f, followupStatus: e.target.value })); setPage(1); }} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs">
                <option value="">Follow-up: Any</option>
                <option value="scheduled">Scheduled</option>
                <option value="overdue">Overdue</option>
                <option value="completed">Completed</option>
                <option value="none">No Follow-up Required</option>
              </select>

              {qualificationFields.map((field) => {
                const key = `qualification.${field.key}`;
                const value = filters[key] || '';
                const cls = 'rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs min-w-0';
                return field.type === 'select' && Array.isArray(field.options) && field.options.length ? (
                  <select key={field.key} aria-label={`${field.label} filter`} value={value} onChange={(e) => { setFilters((f) => ({ ...f, [key]: e.target.value })); setPage(1); }} className={cls}>
                    <option value="">{field.label}: Any</option>
                    {field.options.map((option) => <option key={typeof option === 'object' ? option.value : option} value={typeof option === 'object' ? option.value : option}>{typeof option === 'object' ? option.label || option.value : option}</option>)}
                  </select>
                ) : (
                  <input key={field.key} aria-label={`${field.label} filter`} value={value} onChange={(e) => { setFilters((f) => ({ ...f, [key]: e.target.value })); setPage(1); }} placeholder={`${field.label}: Any`} className={cls} />
                );
              })}

              <select aria-label="Appointment status" value={filters.siteVisitStatus} onChange={(e) => { setFilters((f) => ({ ...f, siteVisitStatus: e.target.value })); setPage(1); }} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs">
                <option value="">Appointment: Any</option>
                <option value="requested">Requested</option>
                <option value="confirmed">Confirmed</option>
                <option value="completed">Completed</option>
                <option value="none">None</option>
              </select>

              <select aria-label="Communication eligibility" value={filters.eligibility} onChange={(e) => { setFilters((f) => ({ ...f, eligibility: e.target.value })); setPage(1); }} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs">
                <option value="">Eligibility: Any</option>
                <option value="eligible">Eligible</option>
                <option value="restricted">Restricted</option>
                <option value="do_not_call">Do Not Call</option>
              </select>

              <select aria-label="Date added" value={filters.dateAddedPreset} onChange={(e) => { setFilters((f) => ({ ...f, dateAddedPreset: e.target.value })); setPage(1); }} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs">
                <option value="">Date Added: Any</option>
                <option value="today">Today</option>
                <option value="yesterday">Yesterday</option>
                <option value="7d">Last 7 Days</option>
                <option value="30d">Last 30 Days</option>
              </select>

              <select aria-label="Last contacted" value={filters.lastContactedPreset} onChange={(e) => { setFilters((f) => ({ ...f, lastContactedPreset: e.target.value })); setPage(1); }} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs">
                <option value="">Last Contacted: Any</option>
                <option value="today">Today</option>
                <option value="yesterday">Yesterday</option>
                <option value="7d">Last 7 Days</option>
                <option value="30d">Last 30 Days</option>
              </select>

              <select aria-label="Archive scope" value={filters.archived} onChange={(e) => { setFilters((f) => ({ ...f, archived: e.target.value })); setPage(1); }} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs">
                <option value="false">Active Customers</option>
                <option value="only">Archived Customers Only</option>
                <option value="all">Active + Archived</option>
              </select>
            </div>
          )}
        </div>

        {/* Content: Table View OR Sales Pipeline View */}
        {busy && leads.length === 0 ? (
          <div className="p-4"><SkeletonTable rows={8} cols={8} /></div>
        ) : leads.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No customers match your filters"
            description="Try clearing filters or click Add Customer to create a new profile."
          />
        ) : viewMode === 'pipeline' ? (
          <div className="p-4">
            <LeadPipelineView
              leads={leads}
              stages={pipelineStageOptions}
              isSalesExec={isSalesExec}
              onMoveStage={handleMoveStage}
              onOpenProfile={(id) => setProfileDrawer({ open: true, leadId: id, tab: 'overview' })}
              onCallCustomer={handleCallCustomer}
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 bg-slate-50/95 dark:bg-slate-950/90 text-slate-500 uppercase text-[10px] tracking-wide border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="px-3 py-3 w-9">
                    <input type="checkbox" aria-label="Select all customers on this page" checked={allOnPageSelected} onChange={toggleSelectAll} />
                  </th>
                  <th className="px-3 py-3">Customer Name</th>
                  <th className="px-3 py-3">Mobile Number</th>
                  {visibleCols.business && <th className="px-3 py-3">Business</th>}
                  {visibleCols.service && <th className="px-3 py-3">Interested Service</th>}
                  {visibleCols.stage && <th className="px-3 py-3">Lead Stage</th>}
                  {visibleCols.lastContacted && <th className="px-3 py-3">Last Contacted</th>}
                  {visibleCols.nextFollowup && <th className="px-3 py-3">Next Follow-up</th>}
                  {visibleCols.assigned && <th className="px-3 py-3">Assigned Executive</th>}
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {leads.map((lead) => {
                  const phoneDisplay = lead.phone ? (isSalesExec ? maskPhoneDisplay(lead.phone) : lead.phone) : '—';
                  const menuOpen = openRowMenuId === lead.leadId;

                  return (
                    <tr key={lead.leadId} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition">
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          aria-label={`Select ${lead.name}`}
                          checked={selectedIds.has(lead.leadId)}
                          onChange={() => toggleRow(lead.leadId)}
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => setProfileDrawer({ open: true, leadId: lead.leadId, tab: 'overview' })}
                          className="font-semibold text-slate-900 dark:text-white hover:text-teal-700 dark:hover:text-teal-300 text-left block truncate max-w-[170px]"
                        >
                          {lead.name || 'Customer'}
                        </button>
                        {lead.archived && <span className="text-[10px] text-slate-400">Archived</span>}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {phoneDisplay}
                      </td>
                      {visibleCols.business && <td className="px-3 py-2.5 max-w-[160px] truncate text-slate-600 dark:text-slate-300" title={lead.businessName || lead.businessType || ''}>{lead.businessName || lead.businessType || '—'}</td>}
                      {visibleCols.service && <td className="px-3 py-2.5 max-w-[180px] truncate text-slate-600 dark:text-slate-300" title={(lead.serviceInterests || []).join(', ')}>{(lead.serviceInterests || []).join(', ') || '—'}</td>}
                      {visibleCols.stage && <td className="px-3 py-2.5 whitespace-nowrap"><span className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 px-2 py-0.5 text-[11px] font-semibold">{lead.salesStageLabel || lead.salesStage || 'New Lead'}</span></td>}
                      {visibleCols.lastContacted && (
                        <td className="px-3 py-2.5 text-slate-500 whitespace-nowrap">
                          {lead.lastCallAt ? formatDateTime(lead.lastCallAt) : <span className="text-slate-400">Not contacted</span>}
                        </td>
                      )}
                      {visibleCols.nextFollowup && (
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          {lead.callbackTime ? (
                            <span className={`font-semibold ${lead.followupStatus === 'overdue' ? 'text-rose-600' : 'text-teal-700 dark:text-teal-300'}`}>
                              {lead.callbackTime}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      )}
                      {visibleCols.assigned && (
                        <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {lead.assignedAgent && lead.assignedAgent !== 'Unassigned' ? lead.assignedAgent : <span className="text-slate-400">Unassigned</span>}
                        </td>
                      )}
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1 relative">
                          <button
                            type="button"
                            onClick={() => setProfileDrawer({ open: true, leadId: lead.leadId, tab: 'overview' })}
                            title="Open Customer Profile"
                            aria-label="Open Customer Profile"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50 transition"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={lead.effectiveDoNotCall || !lead.outboundPhoneValid}
                            onClick={() => handleCallCustomer(lead)}
                            title={lead.effectiveDoNotCall ? 'Do Not Call' : 'Call Customer'}
                            aria-label="Call Customer"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50 disabled:opacity-30 transition"
                          >
                            <PhoneOutgoing className="w-4 h-4" />
                          </button>
                          <div className="relative" ref={menuOpen ? rowMenuRef : null}>
                            <button
                              type="button"
                              onClick={() => setOpenRowMenuId(menuOpen ? '' : lead.leadId)}
                              title="More Actions"
                              aria-label="More Actions"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                            >
                              <MoreHorizontal className="w-4 h-4" />
                            </button>
                            {menuOpen && (
                              <div className="absolute right-0 mt-1 w-48 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1 z-30 text-left text-xs">
                                <button type="button" onClick={() => { setOpenRowMenuId(''); setAddEditModal({ open: true, lead }); }} className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium">
                                  <Edit3 className="w-3.5 h-3.5 text-slate-500" /> Edit Customer
                                </button>
                                <button type="button" onClick={() => { setOpenRowMenuId(''); setProfileDrawer({ open: true, leadId: lead.leadId, tab: 'followups' }); }} className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium">
                                  <CalendarClock className="w-3.5 h-3.5 text-slate-500" /> Schedule Follow-up
                                </button>
                                <button type="button" onClick={() => { setOpenRowMenuId(''); setProfileDrawer({ open: true, leadId: lead.leadId, tab: 'visits' }); }} className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium">
                                  <CalendarCheck className="w-3.5 h-3.5 text-slate-500" /> Schedule Appointment
                                </button>
                                {isManagerOrAdmin && (
                                  <>
                                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                                    <button type="button" onClick={() => handleArchiveToggle(lead)} className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium">
                                      {lead.archived ? <RotateCcw className="w-3.5 h-3.5 text-teal-600" /> : <Archive className="w-3.5 h-3.5 text-amber-600" />}
                                      {lead.archived ? 'Restore Customer' : 'Archive Customer'}
                                    </button>
                                    {!lead.effectiveDoNotCall && (
                                      <button type="button" onClick={() => { setOpenRowMenuId(''); setDeleteTarget(lead); }} className="w-full px-3 py-2 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 flex items-center gap-2 font-medium">
                                        <Trash2 className="w-3.5 h-3.5" /> Permanently Delete
                                      </button>
                                    )}
                                  </>
                                )}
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

        {/* Server-Side Pagination Footer */}
        {viewMode === 'table' && total > 0 && (
          <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
            <div className="flex flex-wrap items-center gap-2">
              <span>Rows per page:</span>
              <select
                aria-label="Records per page"
                value={pageSize}
                onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-semibold"
              >
                {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              <span>
                Showing <strong>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)}</strong> of <strong>{total}</strong> customers
              </span>
            </div>

            <div className="flex items-center gap-1">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold disabled:opacity-40">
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
                    className={`min-w-[30px] h-[30px] rounded-lg font-semibold ${
                      num === page ? 'bg-teal-600 text-white' : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50'
                    }`}
                  >
                    {num}
                  </button>
                )
              )}
              <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold disabled:opacity-40">
                Next <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bulk Action Confirmation Modal */}
      <Modal
        open={Boolean(bulkModal)}
        onClose={() => setBulkModal(null)}
        title={bulkModal?.title || 'Bulk Update'}
        subtitle={`This action will apply to ${selectedIds.size} selected customer record${selectedIds.size === 1 ? '' : 's'}.`}
        maxWidth="max-w-md"
      >
        {bulkModal && (
          <form onSubmit={handleBulkSubmit} className="space-y-4 text-xs">
            {bulkModal.action === 'assign_executive' && (
              <label className="block space-y-1">
                <span className="font-semibold">Select Executive</span>
                <select value={bulkModal.value} onChange={(e) => setBulkModal((m) => ({ ...m, value: e.target.value }))} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs">
                  <option value="Unassigned">Unassigned</option>
                  {executives.map((ex) => <option key={ex.userId || ex.name} value={ex.name}>{ex.name}</option>)}
                </select>
              </label>
            )}
            {bulkModal.action === 'update_stage' && (
              <label className="block space-y-1">
                <span className="font-semibold">New Sales Stage</span>
                <select value={bulkModal.value} onChange={(e) => setBulkModal((m) => ({ ...m, value: e.target.value }))} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs">
                  {pipelineStageOptions.map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}
                </select>
              </label>
            )}
            {bulkModal.action === 'add_tag' && (
              <label className="block space-y-1">
                <span className="font-semibold">Tag Name</span>
                <input type="text" required value={bulkModal.value} onChange={(e) => setBulkModal((m) => ({ ...m, value: e.target.value }))} placeholder="e.g., VIP, Weekend Buyer" className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
              </label>
            )}
            {bulkModal.action === 'change_service' && (
              <label className="block space-y-1">
                <span className="font-semibold">Approved Service</span>
                <select required value={bulkModal.value} onChange={(e) => setBulkModal((m) => ({ ...m, value: e.target.value }))} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs">
                  {approvedServices.map((service) => <option key={service} value={service}>{service}</option>)}
                </select>
              </label>
            )}
            {bulkModal.action === 'schedule_followup' && (
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-semibold">Date (IST)</span>
                  <input type="date" required value={bulkModal.value} onChange={(e) => setBulkModal((m) => ({ ...m, value: e.target.value }))} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
                </label>
                <label className="block space-y-1">
                  <span className="font-semibold">Time (IST)</span>
                  <input type="time" value={bulkModal.extra || '11:00'} onChange={(e) => setBulkModal((m) => ({ ...m, extra: e.target.value }))} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
                </label>
              </div>
            )}
            {bulkModal.action === 'add_to_campaign' && (
              <div className="space-y-2">
                <label className="block space-y-1">
                  <span className="font-semibold">Draft Campaign Name</span>
                  <input type="text" required value={bulkModal.value} onChange={(e) => setBulkModal((m) => ({ ...m, value: e.target.value }))} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
                </label>
                <p className="text-[11px] text-slate-500">
                  Do Not Call and invalid numbers are excluded automatically. The campaign is created as a Draft and will NOT start dialing until you review and start it in Campaigns.
                </p>
              </div>
            )}
            {(bulkModal.action === 'archive' || bulkModal.action === 'restore') && (
              <p className="text-slate-600 dark:text-slate-300">
                {bulkModal.action === 'archive'
                  ? `Archive ${selectedIds.size} selected customer(s)? Historical calls, recordings, and Do Not Call preferences remain safely preserved.`
                  : `Restore ${selectedIds.size} archived customer(s) back to the active directory?`}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setBulkModal(null)} className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 font-semibold">Cancel</button>
              <button type="submit" disabled={bulkBusy} className="rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white px-4 py-2 font-semibold">
                {bulkBusy ? 'Applying…' : `Confirm (${selectedIds.size})`}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modals & Drawers */}
      <LeadAddEditModal
        open={addEditModal.open}
        editLead={addEditModal.lead}
        defaultService=""
        company={company}
        executives={executives}
        onClose={() => setAddEditModal({ open: false, lead: null })}
        onSaved={(savedLead, kind) => {
          setNotice(kind === 'updated' ? `Updated customer "${savedLead?.name || ''}".` : `Added customer "${savedLead?.name || ''}".`);
          load({ silent: true });
          onRefreshNotifications?.();
        }}
        onOpenExisting={(existingId) => setProfileDrawer({ open: true, leadId: existingId, tab: 'overview' })}
      />

      <LeadImportModal
        open={importOpen}
        companyName={companyName}
        company={company}
        onClose={() => setImportOpen(false)}
        onImported={() => {
          load({ silent: true });
          onRefreshNotifications?.();
        }}
      />

      <LeadDuplicatesModal
        open={duplicatesOpen}
        onClose={() => setDuplicatesOpen(false)}
        onMerged={() => {
          load({ silent: true });
          onRefreshNotifications?.();
        }}
      />

      <LeadProfileDrawer
        leadId={profileDrawer.leadId}
        initialTab={profileDrawer.tab}
        open={profileDrawer.open}
        uiMode={uiMode}
        user={user}
        company={company}
        executives={executives}
        onClose={() => {
          setProfileDrawer((p) => ({ ...p, open: false }));
          const next = new URLSearchParams(searchParams);
          next.delete('lead');
          next.delete('leadId');
          setSearchParams(next, { replace: true });
        }}
        onEditCustomer={(leadObj) => setAddEditModal({ open: true, lead: leadObj })}
        onCallCustomer={handleCallCustomer}
        onUpdated={() => {
          load({ silent: true });
          onRefreshNotifications?.();
        }}
      />

      <ConfirmActionModal
        open={Boolean(deleteTarget)}
        title="Permanently Delete Customer?"
        description={`Permanently delete "${deleteTarget?.name || ''}"? Call history records remain intact, but this customer profile cannot be recovered. Consider archiving instead.`}
        confirmLabel="Permanently Delete"
        confirmTone="rose"
        busy={bulkBusy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handlePermanentDelete}
      />
    </div>
  );
}
