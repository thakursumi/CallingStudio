import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  PhoneForwarded,
  PhoneOutgoing,
  RefreshCw,
  Search,
  User,
  UserPlus,
  Volume2,
  X
} from 'lucide-react';
import {
  EmptyState,
  FriendlyErrorNotice,
  Modal,
  PageHeader,
  SkeletonTable,
  StatusNotice
} from '../../components/UI.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { callStatusStep, normalizeOutboundInputPhone } from '../../lib/outboundForm.js';
import { readActiveCallMeta, saveActiveCallMeta } from '../../lib/activeCall.js';
import { OutboundPreferenceReview } from './OutboundConsentFields.jsx';
import OutboundCallAssistantPanel from './OutboundCallAssistantPanel.jsx';
import OutboundLiveCallCard, { LIVE_STATUS_META } from './OutboundLiveCallCard.jsx';
import OutboundCallDrawer from './OutboundCallDrawer.jsx';
import {
  formatHumanDuration,
  humanizeError,
  maskPhoneDisplay
} from '../../lib/friendlyErrors.js';

const COUNTRY_CODES = [
  { code: '+91', label: 'IN +91' },
  { code: '+971', label: 'UAE +971' },
  { code: '+1', label: 'US +1' },
  { code: '+44', label: 'UK +44' },
  { code: '+65', label: 'SG +65' },
  { code: '+61', label: 'AU +61' }
];

const DATE_PRESETS = [
  { id: 'all', label: 'All Calls' },
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7d', label: 'Last 7 Days' },
  { id: '30d', label: 'Last 30 Days' },
  { id: 'custom', label: 'Custom Date Range' }
];

const OUTCOME_FILTERS = [
  { id: 'all', label: 'All Outcomes' },
  { id: 'completed', label: 'Completed' },
  { id: 'no_answer', label: 'No Answer' },
  { id: 'busy', label: 'Busy' },
  { id: 'failed', label: 'Failed' },
  { id: 'interested', label: 'Interested' },
  { id: 'not_interested', label: 'Not Interested' },
  { id: 'human_transfer', label: 'Human Transfer' }
];

const TERMINAL = new Set(['completed', 'busy', 'no_answer', 'declined', 'unreachable', 'disconnected', 'failed', 'cancelled']);

export { callStatusStep, normalizeOutboundInputPhone };

function splitCountryAndLocal(phoneStr = '') {
  const s = String(phoneStr || '').trim();
  for (const item of COUNTRY_CODES) {
    if (s.startsWith(item.code)) {
      return { countryCode: item.code, local: s.slice(item.code.length).trim() };
    }
  }
  const digits = s.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return { countryCode: '+91', local: digits.slice(2) };
  }
  return { countryCode: '+91', local: s.replace(/^\+91\s*/, '') };
}

function renderDeliveryStatusBadge(call) {
  const step = callStatusStep(call?.status, call?.transferStatus);
  const meta = LIVE_STATUS_META[step] || LIVE_STATUS_META.connecting;
  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${meta.badge}`}>
      {meta.label}
    </span>
  );
}

function renderCustomerInterestBadge(call) {
  const step = callStatusStep(call?.status, call?.transferStatus);
  const serverCls = String(call?.callInterest || '').toUpperCase();
  const rawCls = serverCls || String(call?.interestClassification || '').toUpperCase();
  if (!rawCls || rawCls === 'UNKNOWN' || rawCls === 'NOT_YET_CONTACTED' || (step !== 'completed' && !['HOT', 'WARM', 'HIGHLY_INTERESTED', 'INTERESTED', 'FOLLOW_UP_REQUIRED', 'NOT_INTERESTED', 'DO_NOT_CALL'].includes(rawCls))) {
    return <span className="text-slate-400">—</span>;
  }
  const styles = {
    HIGHLY_INTERESTED: { label: call?.callInterestLabel || 'Highly Interested', cls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800' },
    HOT: { label: call?.callInterestLabel || 'Hot Lead', cls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800' },
    INTERESTED: { label: call?.callInterestLabel || 'Interested', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800' },
    WARM: { label: call?.callInterestLabel || 'Interested', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800' },
    FOLLOW_UP_REQUIRED: { label: call?.callInterestLabel || 'Follow-up Required', cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' },
    FOLLOW_UP: { label: call?.callInterestLabel || 'Follow-up Required', cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' },
    NEEDS_HUMAN: { label: call?.callInterestLabel || 'Executive Requested', cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' },
    COLD: { label: call?.callInterestLabel || 'Low Interest', cls: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' },
    NOT_INTERESTED: { label: call?.callInterestLabel || 'Not Interested', cls: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' },
    DO_NOT_CALL: { label: call?.callInterestLabel || 'Do Not Call', cls: 'bg-red-100 text-red-800 border-red-300 dark:bg-red-950/70 dark:text-red-300 dark:border-red-800' }
  };
  const info = styles[rawCls];
  if (!info) return call?.callInterestLabel ? <span className="text-xs text-slate-600 dark:text-slate-300">{call.callInterestLabel}</span> : <span className="text-slate-400">—</span>;
  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${info.cls}`}>
      {info.label}
    </span>
  );
}

export default function OutboundCallsPage({
  telephonyStatus = null,
  uiMode = 'simple',
  user = null,
  company = null,
  onRefreshNotifications
}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const isAdmin = user?.role === 'admin';
  const isSalesExec = user?.role === 'agent';
  const canReviewPreference = isAdmin || user?.role === 'manager';
  const isAdvanced = isAdmin && uiMode === 'advanced';

  const initialLeadId = searchParams.get('leadId') || '';
  const initialFollowUpId = searchParams.get('followUpId') || '';
  const initialPhoneParam = searchParams.get('phone') || '';
  const parsedInitial = splitCountryAndLocal(initialPhoneParam);

  // Linked follow-up context (populated when arriving from Follow-ups -> Call Now)
  const [linkedFollowUp, setLinkedFollowUp] = useState(null);
  const [followUpPrevSummary, setFollowUpPrevSummary] = useState('');
  const [followUpId, setFollowUpId] = useState(initialFollowUpId);

  // Calling form state
  const [mode, setMode] = useState(initialLeadId ? 'lead' : 'manual'); // 'manual' | 'lead' | 'add'
  const [countryCode, setCountryCode] = useState(parsedInitial.countryCode);
  const [phoneInput, setPhoneInput] = useState(parsedInitial.local);
  const [customerName, setCustomerName] = useState('');
  const [fieldError, setFieldError] = useState('');

  // Saved customers & Add customer
  const [leads, setLeads] = useState([]);
  const [leadSearch, setLeadSearch] = useState('');
  const [selectedLeadId, setSelectedLeadId] = useState(initialLeadId);
  const [newLead, setNewLead] = useState({ name: '', countryCode: '+91', phone: '' });
  const [savingLead, setSavingLead] = useState(false);

  // AI Assistant & Script selection
  const [assistantLoading, setAssistantLoading] = useState(true);
  const [primaryAgent, setPrimaryAgent] = useState(null);
  const [transferState, setTransferState] = useState(null);
  const [speakerCatalog, setSpeakerCatalog] = useState([]);
  const [scriptOptions, setScriptOptions] = useState([]);
  const [selectedOptionKey, setSelectedOptionKey] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);

  // Active call tracking (persists across navigation via sessionStorage + live backend sync)
  const storedCall = useMemo(() => readActiveCallMeta(), []);
  const [dialing, setDialing] = useState(false);
  const [step, setStep] = useState(storedCall?.step || null);
  const [liveCallMeta, setLiveCallMeta] = useState(storedCall);
  const liveCallMetaRef = useRef(liveCallMeta);
  liveCallMetaRef.current = liveCallMeta;
  const [activeCallRecord, setActiveCallRecord] = useState(null);
  const [completedCallDetail, setCompletedCallDetail] = useState(null);
  const [summaryProcessing, setSummaryProcessing] = useState(false);
  const dialLock = useRef(false);
  const formTopRef = useRef(null);

  // Notices & Errors
  const [notice, setNotice] = useState('');
  const [error, setError] = useState(null);
  const [hoursBlocked, setHoursBlocked] = useState(false);
  const [overrideHours, setOverrideHours] = useState(false);
  const [optOutReview, setOptOutReview] = useState(null);

  // Recent Outgoing Calls Table (paginated + filtered + searchable)
  const [callsLoading, setCallsLoading] = useState(true);
  const [outboundCalls, setOutboundCalls] = useState([]);
  const [totalCalls, setTotalCalls] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [datePreset, setDatePreset] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState('all');
  const [syncBusy, setSyncBusy] = useState(false);

  // Right-side Call Details Drawer
  const [drawerState, setDrawerState] = useState({ open: false, callId: '', tab: 'overview' });

  const openDrawer = useCallback((callId, tab = 'overview') => {
    if (!callId) return;
    setDrawerState({ open: true, callId, tab });
  }, []);

  // Debounce table search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Build server query for Recent Outgoing Calls
  const loadCalls = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setCallsLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('direction', 'outbound');
      params.set('channel', 'samvaad_outbound');
      params.set('page', String(page));
      params.set('limit', String(pageSize));
      if (debouncedSearch) params.set('q', debouncedSearch);
      if (datePreset && datePreset !== 'all') {
        params.set('preset', datePreset);
        if (datePreset === 'custom') {
          if (dateFrom) params.set('dateFrom', dateFrom);
          if (dateTo) params.set('dateTo', dateTo);
        }
      }
      if (['completed', 'no_answer', 'busy', 'failed'].includes(outcomeFilter)) {
        params.set('status', outcomeFilter);
      } else if (outcomeFilter === 'interested' || outcomeFilter === 'not_interested') {
        params.set('interest', outcomeFilter);
      } else if (outcomeFilter === 'human_transfer') {
        params.set('transferredOnly', 'true');
      }

      const res = await apiFetch(`/api/calls?${params.toString()}`);
      const list = res.calls || [];
      setOutboundCalls(list);
      setTotalCalls(Number(res.total ?? list.length));
      setTotalPages(Math.max(1, Number(res.totalPages || Math.ceil((res.total || list.length) / pageSize) || 1)));

      // If no stored call yet, automatically resume tracking any genuinely in-progress call from MongoDB
      if (!liveCallMeta?.callId && page === 1 && outcomeFilter === 'all' && datePreset === 'all' && !debouncedSearch) {
        const ongoing = list.find((c) => !TERMINAL.has(callStatusStep(c.status, c.transferStatus)));
        if (ongoing) {
          const st = callStatusStep(ongoing.status, ongoing.transferStatus);
          const meta = {
            callId: ongoing.callId,
            customerName: ongoing.customerName || '',
            phone: ongoing.userPhoneNumber || '',
            scriptName: ongoing.scriptName || '',
            startedAt: ongoing.startedAt || ongoing.createdAt || '',
            step: st
          };
          setLiveCallMeta(meta);
          setActiveCallRecord(ongoing);
          setStep(st);
          saveActiveCallMeta({ ...meta, companyId: company?.companyId || '', companyName: company?.name || '' });
        }
      }
    } catch (err) {
      if (!silent) setError(humanizeOutboundError(err));
    } finally {
      if (!silent) setCallsLoading(false);
    }
  }, [page, pageSize, debouncedSearch, datePreset, dateFrom, dateTo, outcomeFilter, liveCallMeta?.callId]);

  useEffect(() => {
    loadCalls();
  }, [loadCalls]);

  // Load linked follow-up context when arriving from Follow-ups -> Call Now
  useEffect(() => {
    if (!followUpId) {
      setLinkedFollowUp(null);
      setFollowUpPrevSummary('');
      return undefined;
    }
    let cancelled = false;
    apiFetch(`/api/followups/${encodeURIComponent(followUpId)}`)
      .then((res) => {
        if (cancelled) return;
        const fu = res?.followUp || null;
        setLinkedFollowUp(fu);
        setFollowUpPrevSummary(res?.previousConversation?.summaryText || '');
        if (fu?.leadId && !selectedLeadId) {
          setSelectedLeadId(fu.leadId);
          setMode('lead');
        } else if (fu?.phone && !initialLeadId && !phoneInput) {
          const split = splitCountryAndLocal(fu.phone);
          setCountryCode(split.countryCode);
          setPhoneInput(split.local);
          if (fu.customerName) setCustomerName(fu.customerName);
        }
      })
      .catch(() => {
        if (!cancelled) setLinkedFollowUp(null);
      });
    return () => { cancelled = true; };
  }, [followUpId]);

  // Load saved customers, AI assistant config, voices, transfer status, and calling scripts
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    apiFetch('/api/leads?limit=250', { signal: controller.signal })
      .then((res) => { if (!cancelled) setLeads(res.leads || []); })
      .catch(() => {});

    setAssistantLoading(true);
    Promise.all([
      apiFetch('/api/agents', { signal: controller.signal }).catch(() => ({ agents: [] })),
      apiFetch('/api/agents/voices', { signal: controller.signal }).catch(() => ({ models: [] }))
    ])
      .then(async ([agentsRes, voicesRes]) => {
        if (cancelled) return;
        const speakers = (voicesRes.models || []).flatMap((m) => m.speakers || []);
        setSpeakerCatalog(speakers);

        const primary = (agentsRes.agents || []).find((a) => a.isDefault) || (agentsRes.agents || [])[0] || null;
        setPrimaryAgent(primary);
        if (!primary?.agentId) return;

        const callingOptions = await apiFetch(`/api/agents/${primary.agentId}/calling-options`, { signal: controller.signal }).catch(() => ({ scripts: [], versions: [] }));
        if (cancelled) return;
        const scriptsRes = callingOptions;
        const verRes = callingOptions;
        setTransferState(callingOptions.transfer || null);

        const options = [];
        const usedVersionIds = new Set();
        for (const s of (scriptsRes.scripts || [])) {
          if (s.callDirection === 'inbound' || s.archived || s.isArchived) continue;
          const isPublished = Number(s.publishedVersion) >= 1;
          options.push({
            key: `script:${s.scriptId}`,
            type: 'script',
            scriptId: s.scriptId,
            scriptVersionId: s.linkedVersionId || '',
            appVersion: isPublished ? Number(s.publishedVersion) : null,
            name: s.name,
            assistantName: s.assistantName || primary.assistantName || '',
            isDefault: Boolean(s.isDefault),
            published: isPublished,
            outboundGreeting: s.outboundGreeting || primary.outboundGreeting || '',
            scriptBody: s.outboundScript || s.commonInstructions || s.systemPrompt || ''
          });
          if (s.linkedVersionId) usedVersionIds.add(s.linkedVersionId);
        }

        // Include other committed/live Sarvam versions not mapped to a named script
        for (const v of (verRes.versions || [])) {
          if (usedVersionIds.has(v.versionId)) continue;
          if (Number(v.sarvamAppVersion) >= 1 && ['live', 'committed', 'tested'].includes(v.lifecycleStatus)) {
            const cleanLabel = v.label && !/^v\d+/i.test(v.label)
              ? v.label.replace(/\s*\(Draft\)$/i, '')
              : `${company?.name || 'Calling'} Script (${v.label || `Version ${v.sarvamAppVersion}`})`;
            options.push({
              key: `ver:${v.versionId}`,
              type: 'version',
              scriptId: '',
              scriptVersionId: v.versionId,
              appVersion: Number(v.sarvamAppVersion),
              name: cleanLabel,
              assistantName: v.editedConfig?.assistantName || primary.assistantName || '',
              voice: v.editedConfig?.voice,
              primaryLanguage: v.editedConfig?.primaryLanguage,
              isDefault: v.lifecycleStatus === 'live',
              published: true,
              outboundGreeting: v.editedConfig?.outboundGreeting || primary.outboundGreeting || '',
              scriptBody: v.editedConfig?.outboundScript || v.editedConfig?.commonInstructions || v.editedConfig?.systemPrompt || ''
            });
          }
        }

        setScriptOptions(options);
        const defaultOpt =
          options.find((o) => o.published && o.isDefault) ||
          options.find((o) => o.published) ||
          options[0] ||
          null;
        if (defaultOpt) setSelectedOptionKey(defaultOpt.key);
      })
      .finally(() => {
        if (!cancelled) setAssistantLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [company?.companyId, company?.isDefault, company?.name]);

  // Poll active call status cleanly ONLY while a call is genuinely active (no wasted idle polling)
  const localCallMatches = !liveCallMeta?.companyId || !company?.companyId || liveCallMeta.companyId === company.companyId;
  const activeCallId = localCallMatches ? liveCallMeta?.callId || '' : '';
  useEffect(() => {
    if (!activeCallId || !step || TERMINAL.has(step) || step === 'starting') return undefined;
    if (liveCallMeta?.companyId && company?.companyId && liveCallMeta.companyId !== company.companyId) return undefined;
    let ticks = 0;
    let cancelled = false;

    const pollOnce = async () => {
      ticks += 1;
      try {
        if (ticks % 3 === 0) {
          await apiFetch('/api/integrations/samvaad/sync-attempts', { method: 'POST', body: JSON.stringify({}) }).catch(() => {});
        }
        const detailRes = await apiFetch(`/api/calls/${activeCallId}`);
        if (cancelled) return;
        const call = detailRes?.call || null;
        if (call) {
          const currentMeta = liveCallMetaRef.current;
          setActiveCallRecord(call);
          const nextStep = callStatusStep(call.status, call.transferStatus || detailRes?.transfer?.transferStatus);
          setStep(nextStep);
          const updatedMeta = {
            ...(currentMeta || {}),
            callId: call.callId,
            customerName: detailRes?.lead?.name || detailRes?.customer?.name || currentMeta?.customerName || '',
            phone: call.userPhoneNumber || currentMeta?.phone || '',
            scriptName: call.scriptName || currentMeta?.scriptName || '',
            startedAt: call.startedAt || currentMeta?.startedAt || '',
            companyId: currentMeta?.companyId || company?.companyId || '',
            companyName: currentMeta?.companyName || company?.name || '',
            agentName: currentMeta?.agentName || primaryAgent?.assistantName || company?.agentName || '',
            step: nextStep
          };
          setLiveCallMeta(updatedMeta);
          if (TERMINAL.has(nextStep)) {
            saveActiveCallMeta(updatedMeta);
            setCompletedCallDetail(detailRes);
            loadCalls({ silent: true });
            onRefreshNotifications?.();
          } else {
            saveActiveCallMeta(updatedMeta);
          }
        }
      } catch {
        // retry cleanly on next interval
      }
    };

    pollOnce();
    const timer = setInterval(pollOnce, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeCallId, step, loadCalls, onRefreshNotifications, company?.companyId, company?.name, company?.agentName, primaryAgent?.assistantName]);

  // Bounded post-call summary refresh when a completed call's summary/transcript is still processing
  useEffect(() => {
    if (!activeCallId || step !== 'completed') {
      setSummaryProcessing(false);
      return undefined;
    }
    let cancelled = false;
    let attempts = 0;
    let timerId = null;

    const fetchSummary = async () => {
      attempts += 1;
      try {
        const res = await apiFetch(`/api/calls/${activeCallId}`);
        if (cancelled) return;
        setCompletedCallDetail(res);
        setActiveCallRecord(res.call || null);

        const text = String(res?.callSummary?.summaryText || res?.call?.aiSummary || '').trim();
        const ready = Boolean(text) && !/awaiting webhook|has not answered yet/i.test(text);
        if (ready || attempts >= 6) {
          setSummaryProcessing(false);
          loadCalls({ silent: true });
          return;
        }
        setSummaryProcessing(true);
        timerId = setTimeout(fetchSummary, 5000);
      } catch {
        if (!cancelled) setSummaryProcessing(false);
      }
    };

    fetchSummary();
    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, [activeCallId, step, loadCalls]);

  const selectedScriptOption = useMemo(
    () => scriptOptions.find((o) => o.key === selectedOptionKey) || null,
    [scriptOptions, selectedOptionKey]
  );

  const selectedLead = useMemo(
    () => leads.find((l) => l.leadId === selectedLeadId) || null,
    [leads, selectedLeadId]
  );

  const callableLeads = useMemo(() => {
    const q = leadSearch.trim().toLowerCase();
    return leads
      .filter((l) => !l.archived && l.outboundPhoneValid !== false && l.phone)
      .filter((l) => !q || `${l.name || ''} ${l.phone || ''}`.toLowerCase().includes(q));
  }, [leads, leadSearch]);

  const normalizedManual = useMemo(
    () => normalizeOutboundInputPhone(phoneInput, countryCode),
    [phoneInput, countryCode]
  );

  const normalizedNewLead = useMemo(
    () => normalizeOutboundInputPhone(newLead.phone, newLead.countryCode),
    [newLead.phone, newLead.countryCode]
  );

  const selectedLeadBlocked = Boolean(selectedLead?.effectiveDoNotCall || selectedLead?.doNotCall);
  const accountCalling = telephonyStatus?.providerAccountMode === 'customer_account';
  const companyCanUseLine = accountCalling || Boolean(company?.isLive);
  const callingServiceReady = telephonyStatus?.outboundReady === true && companyCanUseLine;
  const canCall =
    !dialing &&
    callingServiceReady &&
    (mode === 'lead'
      ? Boolean(selectedLead) && !selectedLeadBlocked
      : normalizedManual.valid) &&
    Boolean(selectedScriptOption?.published);

  const canSaveLead =
    !savingLead &&
    !dialing &&
    newLead.name.trim().length > 0 &&
    normalizedNewLead.valid;

  const syncResults = useCallback(async () => {
    setSyncBusy(true);
    try {
      await apiFetch('/api/integrations/samvaad/sync-attempts', { method: 'POST', body: JSON.stringify({}) });
      await loadCalls({ silent: true });
    } catch (err) {
      setError(humanizeOutboundError(err));
    } finally {
      setSyncBusy(false);
    }
  }, [loadCalls]);

  const saveNewLead = async () => {
    const tail = normalizedNewLead.e164.replace(/\D/g, '').slice(-10);
    const existing = leads.find((l) => String(l.phone || '').replace(/\D/g, '').slice(-10) === tail);
    if (existing) {
      setNotice(`This number is already saved under "${existing.name || 'Customer'}".`);
      return existing;
    }
    const res = await apiFetch('/api/leads', {
      method: 'POST',
      body: JSON.stringify({
        name: newLead.name.trim(),
        phone: normalizedNewLead.e164,
        leadSource: 'outbound_manual_add',
        consentBasis: 'manual_entry_by_operator',
        preventDuplicate: true
      })
    });
    const lead = res.lead;
    const refreshed = await apiFetch('/api/leads?limit=250').catch(() => null);
    if (refreshed?.leads) setLeads(refreshed.leads);
    else if (lead) setLeads((list) => [lead, ...list]);
    setNotice(`Saved "${lead.name}" to Customers & Leads.`);
    return lead;
  };

  const handleSaveLead = async (thenCall) => {
    if (!canSaveLead) return;
    setSavingLead(true);
    setError(null);
    setFieldError('');
    setNotice('');
    try {
      const lead = await saveNewLead();
      setSelectedLeadId(lead.leadId);
      setNewLead({ name: '', countryCode: '+91', phone: '' });
      setMode('lead');
      setLeadSearch('');
      if (thenCall) {
        setSavingLead(false);
        await handleCallNow({ leadId: lead.leadId, phone: lead.phone || '', customerName: lead.name || '' });
      }
    } catch (err) {
      setError(humanizeOutboundError(err));
    } finally {
      setSavingLead(false);
    }
  };

  const handleCallNow = async (target = null) => {
    if (dialLock.current) return;

    if (!callingServiceReady) {
      setError(humanizeOutboundError(new Error(companyCanUseLine
        ? telephonyStatus?.lastError || 'Calling provider verification is incomplete.'
        : `${company?.name || 'This company'} is not active on the phone line.`)));
      return;
    }

    // Validate before starting request
    if (!target) {
      if (mode === 'manual' && !normalizedManual.valid) {
        setFieldError(normalizedManual.error);
        return;
      }
      if (mode === 'lead' && !selectedLead) {
        setFieldError('Please select a customer to call.');
        return;
      }
      if (mode === 'lead' && selectedLeadBlocked) {
        setFieldError('This customer is marked Do Not Call and cannot be dialed.');
        return;
      }
      if (!selectedScriptOption || !selectedScriptOption.published) {
        setFieldError('No approved outbound script is ready for this company. Publish a script in AI Agents before calling.');
        return;
      }
    }

    dialLock.current = true;
    setDialing(true);
    setFieldError('');
    setNotice('');
    setError(null);
    setHoursBlocked(false);
    setOptOutReview(null);
    setCompletedCallDetail(null);
    setActiveCallRecord(null);
    setSummaryProcessing(false);

    const dest = target || (mode === 'lead'
      ? { leadId: selectedLeadId, phone: selectedLead?.phone || '', customerName: selectedLead?.name || '' }
      : { phone: normalizedManual.e164, customerName: customerName.trim() });

    const scriptParams = selectedScriptOption?.published
      ? {
          ...(selectedScriptOption.scriptId ? { scriptId: selectedScriptOption.scriptId } : {}),
          ...(selectedScriptOption.scriptVersionId ? { scriptVersionId: selectedScriptOption.scriptVersionId } : {}),
          ...(selectedScriptOption.appVersion ? { appVersion: selectedScriptOption.appVersion } : {})
        }
      : {};

    const pendingMeta = {
      callId: '',
      customerName: dest.customerName || '',
      phone: dest.phone || '',
      scriptName: selectedScriptOption?.name || 'Default Calling Script',
      startedAt: new Date().toISOString(),
      companyId: company?.companyId || '',
      companyName: company?.name || '',
      agentName: primaryAgent?.assistantName || company?.agentName || '',
      step: 'starting'
    };
    setLiveCallMeta(pendingMeta);
    setStep('starting');

    try {
      const res = await apiFetch('/api/telephony/outbound', {
        method: 'POST',
        retryOnNetworkError: false,
        body: JSON.stringify({
          ...(dest.leadId ? { leadId: dest.leadId } : { phone: dest.phone }),
          ...(followUpId ? { followUpId } : {}),
          ...(dest.customerName ? { customerName: dest.customerName } : {}),
          ...scriptParams,
          ...(isAdmin && overrideHours ? { overrideCallingHours: true } : {})
        })
      });
      const callId = res.call?.callId || res.callId || '';
      const nextStep = callStatusStep(res.call?.status || res.status);
      const nextMeta = {
        callId,
        customerName: dest.customerName || res.call?.customerName || '',
        phone: res.call?.userPhoneNumber || res.userPhoneNumber || dest.phone || '',
        scriptName: res.call?.scriptName || selectedScriptOption?.name || 'Default Calling Script',
        startedAt: res.call?.startedAt || new Date().toISOString(),
        companyId: company?.companyId || '',
        companyName: company?.name || '',
        agentName: primaryAgent?.assistantName || company?.agentName || '',
        step: nextStep
      };
      setActiveCallRecord(res.call || null);
      setLiveCallMeta(nextMeta);
      setStep(nextStep);
      saveActiveCallMeta(nextMeta);
      setPage(1);
      loadCalls({ silent: true });
      onRefreshNotifications?.();
    } catch (err) {
      setStep(null);
      setLiveCallMeta(null);
      saveActiveCallMeta(null);
      const friendly = humanizeOutboundError(err);
      const code = String(err?.code || err?.payload?.code || '').toUpperCase();
      setHoursBlocked(code === 'OUTSIDE_CALLING_HOURS');
      if (canReviewPreference && ['DNC_BLOCKED', 'CONSENT_REVOKED'].includes(code)) {
        const destination = dest.leadId ? { leadId: dest.leadId } : { phone: dest.phone };
        apiFetch('/api/telephony/outbound/eligibility', {
          method: 'POST',
          body: JSON.stringify(destination),
          retryOnNetworkError: false
        })
          .then((eligibility) => setOptOutReview({ destination, eligibility }))
          .catch(() => {});
      }
      setError(friendly);
      loadCalls({ silent: true });
    } finally {
      dialLock.current = false;
      setDialing(false);
    }
  };

  // Prefills form cleanly for Call Again without auto-dialing
  const handleCallAgainPrefill = useCallback(({ phone = '', customerName: name = '', leadId = '' }) => {
    setError(null);
    setFieldError('');
    setHoursBlocked(false);
    setOptOutReview(null);

    const matchedLead = leadId ? leads.find((l) => l.leadId === leadId) : null;
    if (matchedLead && !matchedLead.archived) {
      setMode('lead');
      setSelectedLeadId(matchedLead.leadId);
      setLeadSearch('');
      setNotice(`Selected ${matchedLead.name || 'customer'} to call again. Confirm details and click Call Now.`);
    } else if (phone && !String(phone).includes('*')) {
      const split = splitCountryAndLocal(phone);
      setMode('manual');
      setCountryCode(split.countryCode);
      setPhoneInput(split.local);
      setCustomerName(name && name !== 'Customer' ? name : '');
      setNotice(`Prefilled ${name || phone} to call again. Confirm details and click Call Now.`);
    } else if (leadId) {
      setMode('lead');
      setSelectedLeadId(leadId);
      setNotice('Customer selected. Confirm details and click Call Now.');
    }
    formTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [leads]);

  const handleViewCustomer = useCallback(({ leadId = '', phone = '', name = '' }) => {
    const q = leadId ? `leadId=${encodeURIComponent(leadId)}` : `q=${encodeURIComponent(phone || name || '')}`;
    navigate(`/leads?${q}`);
  }, [navigate]);

  const dismissLiveCard = () => {
    setStep(null);
    setLiveCallMeta(null);
    setActiveCallRecord(null);
    setCompletedCallDetail(null);
    saveActiveCallMeta(null);
  };

  const hasActiveFilters = Boolean(
    debouncedSearch ||
    datePreset !== 'all' ||
    outcomeFilter !== 'all'
  );

  const clearAllFilters = () => {
    setSearchInput('');
    setDebouncedSearch('');
    setDatePreset('all');
    setDateFrom('');
    setDateTo('');
    setOutcomeFilter('all');
    setPage(1);
  };

  const previewCustomerName = (mode === 'lead' ? selectedLead?.name : customerName) || 'Rajesh';
  const renderedPreviewGreeting = selectedScriptOption?.outboundGreeting
    ? selectedScriptOption.outboundGreeting.replace(/\{\{\s*(?:user_name|customer_name|name|first_name)\s*\}\}/gi, previewCustomerName.split(' ')[0])
    : '';

  return (
    <div className="space-y-6" ref={formTopRef}>
      <PageHeader
        eyebrow="Outbound Calling"
        title="Make a Call"
        subtitle="Call any eligible customer in seconds using your configured AI calling assistant."
      />

      {/* Compact Two-Column Top Section (Desktop 60% / 40%, Mobile Stacked) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* LEFT COLUMN (~60%): Start a New Call */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs flex flex-col">
          <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">Start a New Call</h2>
              <p className="text-xs text-slate-500 mt-0.5">Choose a customer, confirm the calling script, and start the call.</p>
            </div>
            {/* Segmented Mode Selector */}
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800 p-0.5 text-xs font-semibold">
              {[
                ['manual', 'Enter Number'],
                ['lead', 'Saved Customer'],
                ['add', 'Add Customer']
              ].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  disabled={dialing}
                  onClick={() => {
                    setMode(key);
                    setFieldError('');
                    setNotice('');
                    setError(null);
                    setHoursBlocked(false);
                    setOptOutReview(null);
                  }}
                  className={`px-3 py-1.5 rounded-lg transition ${
                    mode === key
                      ? 'bg-white dark:bg-slate-900 shadow-xs text-teal-700 dark:text-teal-300'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <form
            className="p-5 flex-1 flex flex-col justify-between gap-4 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              handleCallNow();
            }}
          >
            <div className="space-y-4">
              {/* Linked Follow-up Context Banner (when opened via Follow-ups -> Call Now) */}
              {linkedFollowUp && (
                <div className="p-3 rounded-xl bg-teal-50/80 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 flex items-start justify-between gap-2 text-xs">
                  <div className="space-y-1 min-w-0">
                    <div className="font-semibold text-teal-900 dark:text-teal-200 flex flex-wrap items-center gap-1.5">
                      <CalendarClock className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                      <span>Follow-up Context: {linkedFollowUp.category || linkedFollowUp.followUpTypeLabel}</span>
                      <span className="text-[11px] font-normal text-teal-700 dark:text-teal-300">· {linkedFollowUp.serviceInterest || 'No service recorded'} ({linkedFollowUp.dueDisplay})</span>
                    </div>
                    {linkedFollowUp.reason && (
                      <p className="text-[11px] text-slate-700 dark:text-slate-300">{linkedFollowUp.reason}</p>
                    )}
                    {followUpPrevSummary && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                        Previous summary: {followUpPrevSummary}
                      </p>
                    )}
                    <div className="text-[10px] text-teal-700 dark:text-teal-400">
                      Customer-specific follow-up context will be sent per-call without changing the live global script.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setFollowUpId(''); setLinkedFollowUp(null); }}
                    className="p-1 rounded-lg text-slate-400 hover:text-slate-700 shrink-0"
                    title="Detach follow-up context"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* MODE 1: Enter Number */}
              {mode === 'manual' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label htmlFor="outbound-mobile-input" className="block font-semibold text-slate-700 dark:text-slate-200">
                      Mobile Number <span className="text-rose-500">*</span>
                    </label>
                    <div className="flex rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/15 overflow-hidden">
                      <select
                        aria-label="Country code"
                        value={countryCode}
                        disabled={dialing}
                        onChange={(e) => {
                          setCountryCode(e.target.value);
                          setFieldError('');
                          setError(null);
                        }}
                        className="bg-slate-50 dark:bg-slate-900 border-r border-slate-200 dark:border-slate-700 px-2.5 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none"
                      >
                        {COUNTRY_CODES.map((c) => (
                          <option key={c.code} value={c.code}>{c.label}</option>
                        ))}
                      </select>
                      <input
                        id="outbound-mobile-input"
                        type="tel"
                        inputMode="tel"
                        autoComplete="off"
                        value={phoneInput}
                        maxLength={24}
                        disabled={dialing}
                        onChange={(e) => {
                          setPhoneInput(e.target.value);
                          setFieldError('');
                          setError(null);
                          setHoursBlocked(false);
                        }}
                        placeholder="98XXXXXXXX"
                        className="flex-1 min-w-0 px-3 py-2.5 bg-transparent text-sm font-mono text-slate-900 dark:text-white focus:outline-none"
                      />
                    </div>
                    {phoneInput.trim() && normalizedManual.valid && (
                      <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                        Will dial: <span className="font-mono font-semibold">{normalizedManual.e164}</span>
                      </p>
                    )}
                  </div>

                  <label className="block space-y-1.5">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Customer Name (Optional)</span>
                    <input
                      type="text"
                      value={customerName}
                      maxLength={120}
                      disabled={dialing}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="e.g., Rajesh Sharma"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:border-teal-500 focus:ring-2 focus:ring-teal-500/15 focus:outline-none"
                    />
                  </label>
                </div>
              )}

              {/* MODE 2: Saved Customer */}
              {mode === 'lead' && (
                <div className="space-y-2.5">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={leadSearch}
                      disabled={dialing}
                      onChange={(e) => setLeadSearch(e.target.value)}
                      placeholder="Search saved customer by name or mobile number…"
                      className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs focus:border-teal-500 focus:outline-none"
                    />
                  </div>
                  <ul
                    role="listbox"
                    aria-label="Saved customers"
                    className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 divide-y divide-slate-100 dark:divide-slate-800"
                  >
                    {callableLeads.length === 0 ? (
                      <li className="px-4 py-6 text-center text-slate-500">No matching customers found.</li>
                    ) : (
                      callableLeads.slice(0, 60).map((l) => {
                        const selected = l.leadId === selectedLeadId;
                        const isDnc = Boolean(l.effectiveDoNotCall || l.doNotCall);
                        return (
                          <li key={l.leadId} role="option" aria-selected={selected}>
                            <button
                              type="button"
                              disabled={dialing}
                              onClick={() => {
                                setSelectedLeadId(l.leadId);
                                setFieldError('');
                                setError(null);
                                setHoursBlocked(false);
                                setOptOutReview(null);
                              }}
                              className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 transition ${
                                selected
                                  ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-200 font-semibold'
                                  : 'hover:bg-slate-50 dark:hover:bg-slate-900'
                              }`}
                            >
                              <div className="min-w-0 truncate">
                                <span className="font-semibold text-slate-900 dark:text-white">{l.name || 'Customer'}</span>
                                <span className="mx-1.5 text-slate-300">·</span>
                                <span className="font-mono text-slate-600 dark:text-slate-300">
                                  {isSalesExec ? maskPhoneDisplay(l.phone) : l.phone}
                                </span>
                              </div>
                              {isDnc ? (
                                <span className="shrink-0 rounded-full bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 px-2 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
                                  Do Not Call
                                </span>
                              ) : selected ? (
                                <span className="shrink-0 text-[11px] font-semibold text-teal-700 dark:text-teal-300">Selected</span>
                              ) : null}
                            </button>
                          </li>
                        );
                      })
                    )}
                  </ul>
                  {selectedLeadBlocked && (
                    <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 px-3.5 py-2.5 text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
                      <span>This customer is marked <strong>Do Not Call</strong> and cannot be called.</span>
                      {canReviewPreference && (
                        <button
                          type="button"
                          onClick={() => {
                            apiFetch('/api/telephony/outbound/eligibility', {
                              method: 'POST',
                              body: JSON.stringify({ leadId: selectedLead.leadId }),
                              retryOnNetworkError: false
                            })
                              .then((eligibility) => setOptOutReview({ destination: { leadId: selectedLead.leadId }, eligibility }))
                              .catch(() => {});
                          }}
                          className="underline font-semibold shrink-0"
                        >
                          Review Preference
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* MODE 3: Add Customer */}
              {mode === 'add' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="block space-y-1.5">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        Customer Name <span className="text-rose-500">*</span>
                      </span>
                      <input
                        type="text"
                        value={newLead.name}
                        maxLength={120}
                        disabled={savingLead || dialing}
                        onChange={(e) => setNewLead((v) => ({ ...v, name: e.target.value }))}
                        placeholder="e.g., Rajesh Sharma"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:border-teal-500 focus:outline-none"
                      />
                    </label>
                    <div className="space-y-1.5">
                      <label htmlFor="add-customer-phone" className="block font-semibold text-slate-700 dark:text-slate-200">
                        Mobile Number <span className="text-rose-500">*</span>
                      </label>
                      <div className="flex rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 overflow-hidden focus-within:border-teal-500">
                        <select
                          aria-label="New customer country code"
                          value={newLead.countryCode}
                          disabled={savingLead || dialing}
                          onChange={(e) => setNewLead((v) => ({ ...v, countryCode: e.target.value }))}
                          className="bg-slate-50 dark:bg-slate-900 border-r border-slate-200 dark:border-slate-700 px-2.5 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none"
                        >
                          {COUNTRY_CODES.map((c) => (
                            <option key={c.code} value={c.code}>{c.label}</option>
                          ))}
                        </select>
                        <input
                          id="add-customer-phone"
                          type="tel"
                          inputMode="tel"
                          autoComplete="off"
                          value={newLead.phone}
                          maxLength={24}
                          disabled={savingLead || dialing}
                          onChange={(e) => setNewLead((v) => ({ ...v, phone: e.target.value }))}
                          placeholder="98XXXXXXXX"
                          className="flex-1 min-w-0 px-3 py-2.5 bg-transparent text-sm font-mono focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={!canSaveLead}
                      onClick={() => handleSaveLead(false)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 disabled:opacity-45 text-xs font-semibold px-4 py-2.5"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      {savingLead ? 'Saving…' : 'Save Customer'}
                    </button>
                    <button
                      type="button"
                      disabled={!canSaveLead}
                      onClick={() => handleSaveLead(true)}
                      className="inline-flex items-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-45 text-white text-sm font-semibold px-5 py-2.5 shadow-xs"
                    >
                      <PhoneOutgoing className="w-4 h-4" />
                      Save &amp; Call Now
                    </button>
                  </div>
                </div>
              )}

              {/* Calling Script Selector (Clean human-readable names in Simple Mode) */}
              {mode !== 'add' && scriptOptions.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="outbound-script-select" className="font-semibold text-slate-700 dark:text-slate-200">
                      Calling Script
                    </label>
                    <Link
                      to="/agents"
                      className="text-[11px] font-semibold text-teal-700 dark:text-teal-300 hover:underline"
                    >
                      Manage Scripts →
                    </Link>
                  </div>
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <select
                      id="outbound-script-select"
                      value={selectedOptionKey}
                      disabled={dialing}
                      onChange={(e) => {
                        setSelectedOptionKey(e.target.value);
                        setFieldError('');
                      }}
                      className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold text-slate-900 dark:text-white focus:border-teal-500 focus:outline-none"
                    >
                      {scriptOptions.map((opt) => (
                        <option key={opt.key} value={opt.key} disabled={!opt.published}>
                          {opt.name}
                          {!opt.published
                            ? ' (Draft — Publish first)'
                            : isAdvanced && opt.appVersion
                              ? ` (v${opt.appVersion}${opt.isDefault ? ' · Default' : ''})`
                              : opt.isDefault
                                ? ' (Default)'
                                : ''}
                        </option>
                      ))}
                    </select>
                    {selectedScriptOption && (
                      <button
                        type="button"
                        onClick={() => setPreviewOpen(true)}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/40 shrink-0 transition"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Preview Script
                      </button>
                    )}
                  </div>
                </div>
              )}

              {mode !== 'add' && !assistantLoading && !scriptOptions.some((option) => option.published) && (
                <StatusNotice type="warning" title="No approved outbound script is ready">
                  Publish an outbound script for {company?.name || 'this company'} in AI Agents before placing a call.
                </StatusNotice>
              )}

              {!callingServiceReady && company && (
                <StatusNotice type={telephonyStatus?.outboundReady ? 'warning' : 'error'} title={telephonyStatus?.outboundReady ? 'This company is not active on the phone line' : 'Calling service is not ready'}>
                  {telephonyStatus?.outboundReady
                    ? `${company.name} is not assigned to the active phone line. Switching workspaces does not change production routing.`
                    : telephonyStatus?.lastError || 'Provider or database verification is incomplete. Check Integrations before placing calls.'}
                </StatusNotice>
              )}

              {/* Validation & Notices */}
              {fieldError && (
                <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{fieldError}</p>
              )}
              {notice && <StatusNotice type="success">{notice}</StatusNotice>}
              {error && (
                <FriendlyErrorNotice
                  error={error}
                  showAdvanced={isAdvanced}
                  onDismiss={() => setError(null)}
                />
              )}
              {isAdmin && hoursBlocked && (
                <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl px-3.5 py-2.5">
                  <input type="checkbox" checked={overrideHours} onChange={(e) => setOverrideHours(e.target.checked)} />
                  <span>Admin: allow this call outside configured calling hours</span>
                </label>
              )}
              {optOutReview && (
                <OutboundPreferenceReview
                  key={optOutReview.eligibility.reviewKey || 'withdraw'}
                  eligibility={optOutReview.eligibility}
                  destination={optOutReview.destination}
                  onSaved={() => {
                    setOptOutReview(null);
                    setError(null);
                    setNotice('Customer calling preference updated. You can check and call now.');
                    apiFetch('/api/leads?limit=250').then((r) => setLeads(r.leads || [])).catch(() => {});
                  }}
                />
              )}
            </div>

            {/* Prominent Call Now Action */}
            {mode !== 'add' && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="submit"
                  disabled={!canCall}
                  className="w-full sm:w-auto min-w-[200px] inline-flex items-center justify-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-45 text-white text-sm font-bold px-7 py-3 shadow-xs transition cursor-pointer disabled:cursor-not-allowed"
                >
                  <PhoneOutgoing className="w-4 h-4" />
                  {dialing ? 'Starting AI Call…' : 'Start AI Call'}
                </button>
                <span className="text-[11px] text-slate-500">
                  Calls are placed from <strong className="font-mono text-slate-700 dark:text-slate-200">{telephonyStatus?.agentPhoneNumber || 'Provider number not verified'}</strong>
                </span>
              </div>
            )}
          </form>
        </div>

        {/* RIGHT COLUMN (~40%): Your AI Calling Assistant */}
        <div className="lg:col-span-5">
          <OutboundCallAssistantPanel
            agent={primaryAgent}
            company={company}
            selectedScript={selectedScriptOption}
            telephonyStatus={telephonyStatus}
            speakerCatalog={speakerCatalog}
            transferState={transferState}
            loading={assistantLoading}
          />
        </div>
      </div>

      {/* LIVE CALL STATUS + AUTOMATIC POST-CALL SUMMARY */}
      {step && localCallMatches && (
        <OutboundLiveCallCard
          step={step}
          liveCallMeta={liveCallMeta}
          activeCall={activeCallRecord}
          completedDetail={completedCallDetail}
          summaryProcessing={summaryProcessing}
          isSalesExec={isSalesExec}
          onDismiss={dismissLiveCard}
          onOpenDrawer={openDrawer}
          onCallAgain={handleCallAgainPrefill}
          onViewCustomer={handleViewCustomer}
          company={company}
        />
      )}

      {/* RECENT OUTGOING CALLS (Compact, Searchable, Filterable, Paginated) */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
        {/* Table Header & Refresh */}
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Recent Outgoing Calls
              {!callsLoading && <span className="ml-2 text-xs font-semibold text-slate-400">({totalCalls})</span>}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              All timestamps shown in India Standard Time (IST). Click any call for full details, audio, and follow-up.
            </p>
          </div>
          <button
            type="button"
            onClick={syncResults}
            disabled={syncBusy}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 px-3.5 py-2 transition disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncBusy ? 'animate-spin' : ''}`} />
            {syncBusy ? 'Updating…' : 'Refresh'}
          </button>
        </div>

        {/* Search & Filter Toolbar */}
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 space-y-3 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Search by Customer Name or Mobile Number */}
            <div className="relative flex-1 min-w-[210px] max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search customer name or mobile…"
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

            {/* Date Filter */}
            <select
              aria-label="Date filter"
              value={datePreset}
              onChange={(e) => {
                setDatePreset(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:border-teal-500 focus:outline-none"
            >
              {DATE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>

            {/* Status / Interest / Transfer Filter */}
            <select
              aria-label="Call outcome filter"
              value={outcomeFilter}
              onChange={(e) => {
                setOutcomeFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:border-teal-500 focus:outline-none"
            >
              {OUTCOME_FILTERS.map((f) => (
                <option key={f.id} value={f.id}>{f.label}</option>
              ))}
            </select>

            {/* Custom Date Range Inputs */}
            {datePreset === 'custom' && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  aria-label="From date"
                  value={dateFrom}
                  onChange={(e) => {
                    setDateFrom(e.target.value);
                    setPage(1);
                  }}
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
                <span className="text-slate-400">to</span>
                <input
                  type="date"
                  aria-label="To date"
                  value={dateTo}
                  onChange={(e) => {
                    setDateTo(e.target.value);
                    setPage(1);
                  }}
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
            )}

            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline px-1.5"
              >
                Reset Filters
              </button>
            )}
          </div>
        </div>

        {/* Table Body */}
        {callsLoading ? (
          <div className="p-5">
            <SkeletonTable rows={6} cols={7} />
          </div>
        ) : outboundCalls.length === 0 ? (
          <EmptyState
            icon={PhoneOutgoing}
            title={hasActiveFilters ? 'No matching outgoing calls' : 'No outgoing calls yet'}
            description={
              hasActiveFilters
                ? 'Try clearing your search or selecting a broader date range.'
                : 'Calls placed from Start a New Call above will appear here automatically.'
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50/90 dark:bg-slate-950/60 text-slate-500 uppercase text-[10px] tracking-wide border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Mobile Number</th>
                  <th className="px-4 py-3">Call Status</th>
                  <th className="px-4 py-3">Customer Interest</th>
                  <th className="px-4 py-3">Duration</th>
                  <th className="px-4 py-3">Date &amp; Time</th>
                  {isAdvanced && <th className="px-4 py-3">Script / Version</th>}
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {outboundCalls.map((c) => {
                  const displayPhone = isSalesExec ? maskPhoneDisplay(c.userPhoneNumber) : (c.userPhoneNumber || '—');
                  const canDialAgain = !c.doNotCall && Boolean(c.leadId || (c.userPhoneNumber && !String(c.userPhoneNumber).includes('*')));
                  const canViewCustomer = Boolean(c.leadId || c.customerId || c.userPhoneNumber);
                  return (
                    <tr
                      key={c.callId}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition"
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openDrawer(c.callId, 'overview')}
                            className="font-semibold text-slate-900 dark:text-white hover:text-teal-700 dark:hover:text-teal-300 text-left"
                          >
                            {c.customerName || 'Customer'}
                          </button>
                          {c.transferRequested && (
                            <span
                              title="Human executive transfer requested"
                              className="inline-flex items-center text-teal-600 dark:text-teal-400"
                            >
                              <PhoneForwarded className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {displayPhone}
                      </td>
                      <td className="px-4 py-3">{renderDeliveryStatusBadge(c)}</td>
                      <td className="px-4 py-3">{renderCustomerInterestBadge(c)}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-700 dark:text-slate-300">
                        {formatHumanDuration(c.durationSeconds)}
                      </td>
                      <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                        {formatDateTime(c.startedAt)}
                      </td>
                      {isAdvanced && (
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {c.scriptName || (c.appVersion ? `v${c.appVersion}` : '—')}
                          {c.scriptName && c.appVersion ? ` (v${c.appVersion})` : ''}
                        </td>
                      )}
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => openDrawer(c.callId, 'overview')}
                            title="View Details"
                            aria-label="View Details"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50 transition"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={!canDialAgain}
                            onClick={() => handleCallAgainPrefill({ phone: c.userPhoneNumber, customerName: c.customerName, leadId: c.leadId })}
                            title={c.doNotCall ? 'Customer marked Do Not Call' : 'Call Again'}
                            aria-label="Call Again"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50 disabled:opacity-30 disabled:hover:bg-transparent transition"
                          >
                            <PhoneOutgoing className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={!c.hasRecording}
                            onClick={() => openDrawer(c.callId, 'recording')}
                            title={c.hasRecording ? 'Listen to Recording' : 'Recording unavailable for this call'}
                            aria-label="Listen to Recording"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50 disabled:opacity-30 disabled:hover:bg-transparent transition"
                          >
                            <Volume2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={!canViewCustomer}
                            onClick={() => handleViewCustomer({ leadId: c.leadId, phone: c.userPhoneNumber, name: c.customerName })}
                            title={canViewCustomer ? 'View Customer' : 'Customer profile unavailable'}
                            aria-label="View Customer"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50 disabled:opacity-30 disabled:hover:bg-transparent transition"
                          >
                            <User className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openDrawer(c.callId, 'followup')}
                            title="Schedule Follow-up"
                            aria-label="Schedule Follow-up"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/50 transition"
                          >
                            <CalendarClock className="w-4 h-4" />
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

        {/* Compact Pagination Footer */}
        {totalCalls > 0 && (
          <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
            <div className="flex items-center gap-2">
              <span>Show</span>
              <select
                aria-label="Rows per page"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-semibold"
              >
                {[10, 25, 50].map((size) => (
                  <option key={size} value={size}>{size}</option>
                ))}
              </select>
              <span>
                per page · Showing <strong>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, totalCalls)}</strong> of <strong>{totalCalls}</strong>
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Prev
              </button>
              <span className="px-2 font-semibold">
                Page {page} of {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold hover:bg-slate-50 disabled:opacity-40"
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Preview Selected Calling Script Modal */}
      <Modal
        open={previewOpen && Boolean(selectedScriptOption)}
        onClose={() => setPreviewOpen(false)}
        title={selectedScriptOption?.name || 'Calling Script Preview'}
        subtitle={
          selectedScriptOption?.published
            ? isAdvanced
              ? `Published calling script · Sarvam v${selectedScriptOption.appVersion}`
              : 'Published company calling script'
            : 'Draft script — publish in AI Assistant before using for calls'
        }
        maxWidth="max-w-3xl"
      >
        {selectedScriptOption && (
          <div className="space-y-4 text-xs">
            <div className="p-4 rounded-xl bg-teal-50/50 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800 space-y-1.5">
              <div className="font-bold text-teal-800 dark:text-teal-300 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5" />
                Opening Greeting (Sample for &ldquo;{previewCustomerName}&rdquo;)
              </div>
              <p className="text-sm text-slate-900 dark:text-white leading-relaxed">
                {renderedPreviewGreeting || 'Default assistant greeting'}
              </p>
            </div>
            <div className="space-y-1.5">
              <div className="font-bold text-slate-800 dark:text-slate-200">Full Calling Script</div>
              <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 max-h-96 overflow-y-auto text-slate-800 dark:text-slate-100">
                {selectedScriptOption.scriptBody || 'No script instructions saved.'}
              </pre>
            </div>
          </div>
        )}
      </Modal>

      {/* Right-Side Call Details Drawer */}
      <OutboundCallDrawer
        company={company}
        callId={drawerState.callId}
        initialTab={drawerState.tab}
        open={drawerState.open}
        uiMode={uiMode}
        user={user}
        onClose={() => setDrawerState((prev) => ({ ...prev, open: false }))}
        onCallAgain={handleCallAgainPrefill}
        onViewCustomer={handleViewCustomer}
        onUpdated={() => {
          loadCalls({ silent: true });
          onRefreshNotifications?.();
        }}
      />
    </div>
  );
}

export function humanizeOutboundError(err) {
  const code = String(err?.code || err?.payload?.code || '').toUpperCase();
  if (code === 'ROLE_FORBIDDEN') {
    return {
      title: 'Not allowed for your account',
      message: 'Your account is not permitted to perform this calling action.',
      actionHint: 'Ask your administrator to review your access.',
      technicalDetail: err?.message || ''
    };
  }
  if (code === 'UNPUBLISHED_CALL_SCRIPT') {
    return {
      title: 'Selected script is still a draft',
      message: err?.message || 'Publish this script in AI Assistant before using it for live calls.',
      actionHint: 'Open AI Assistant → Calling Script → Publish Changes, or choose a published script.',
      technicalDetail: err?.message || ''
    };
  }
  if (code === 'COMPANY_SCRIPT_NOT_LIVE') {
    return {
      title: 'This company\'s script is not live yet',
      message: err?.message || 'Another company\'s script is currently live on the phone line.',
      actionHint: 'An administrator can switch the active script on the phone line from the banner above.',
      technicalDetail: err?.message || ''
    };
  }
  if (code === 'CALL_ALREADY_IN_PROGRESS') {
    return {
      title: 'Call already requested',
      message: 'A call to this number was just started.',
      actionHint: 'Wait for the call status above to update before calling again.',
      technicalDetail: err?.message || ''
    };
  }
  if (code === 'COMPANY_SCRIPT_WORKSPACE_MISMATCH' || code === 'COMPANY_SCRIPT_NOT_PUBLISHED' || code === 'STALE_COMPANY_SCRIPT_SELECTED' || code === 'LIVE_SCRIPT_IDENTITY_UNVERIFIED') {
    return {
      title: 'Company script needs publishing to the connected Sarvam workspace',
      message: err?.message || 'This company’s published script is not verified in the connected Sarvam app.',
      actionHint: 'Open AI Assistant, resolve any assistant identity mismatch, and publish a script version to the active Sarvam workspace before calling.',
      technicalDetail: `[${code}] ${err?.message || ''}`.trim()
    };
  }
  if (code === 'TELEPHONY_NOT_CONNECTED' || code === 'SARVAM_OUTBOUND_FAILED') {
    const httpStatus = Number(err?.payload?.httpStatus || err?.httpStatus || err?.status || 0);
    const errorCategory = String(err?.payload?.errorCategory || err?.errorCategory || '').trim();
    const rawDetail = String(err?.message || '').replace(/\+?\d[\d\s-]{8,}\d/g, '[redacted-number]').trim();
    const isNotFoundOrOrg = httpStatus === 404 || errorCategory === 'incorrect_org';
    const isAuth = httpStatus === 401 || errorCategory === 'invalid_credentials';
    const isPerm = httpStatus === 403 || errorCategory === 'missing_permissions';
    const title = isNotFoundOrOrg
      ? 'Sarvam could not find this app or script version (HTTP 404)'
      : isAuth
        ? 'Sarvam credentials rejected (HTTP 401)'
        : isPerm
          ? 'Sarvam permission denied (HTTP 403)'
          : (httpStatus ? `Outbound call rejected by provider (HTTP ${httpStatus})` : 'Outbound calling is not ready');
    const actionHint = isNotFoundOrOrg
      ? 'Verify this company’s published script belongs to the currently connected Sarvam app/workspace before retrying.'
      : isAuth || isPerm
        ? 'Check the shared Sarvam API key and workspace permissions under Integrations.'
        : 'Review the exact provider code and readiness checks in Integrations before retrying.';
    const metaTag = [code, errorCategory, httpStatus ? `HTTP ${httpStatus}` : ''].filter(Boolean).join(' · ');
    return {
      title,
      message: rawDetail || 'The calling request was rejected before dialing.',
      actionHint,
      technicalDetail: metaTag ? `[${metaTag}] ${rawDetail}` : rawDetail
    };
  }
  return humanizeError(err);
}
