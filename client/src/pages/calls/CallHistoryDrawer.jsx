import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CalendarCheck,
  CalendarClock,
  Check,
  CheckCircle2,
  ClipboardList,
  Activity,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Maximize2,
  MessageSquareText,
  Minimize2,
  PhoneForwarded,
  PhoneIncoming,
  PhoneOutgoing,
  Save,
  Search,
  Sparkles,
  User,
  Volume2,
  X
} from 'lucide-react';
import {
  CollapsibleSection,
  EmptyState,
  FriendlyErrorNotice,
  LoadingState,
  StatusNotice
} from '../../components/UI.jsx';
import CallRecordingPlayer from './CallRecordingPlayer.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { QualificationFieldsForm, LegacyPropertyDetails, resolveQualificationFields } from '../../components/QualificationFields.jsx';
import {
  formatHumanDuration,
  formatRecordingReason,
  humanizeError,
  maskPhoneDisplay
} from '../../lib/friendlyErrors.js';

const DRAWER_TABS = [
  { id: 'overview', label: 'Overview', icon: ClipboardList },
  { id: 'analysis', label: 'AI Analysis', icon: Sparkles },
  { id: 'recording', label: 'Recording', icon: Volume2 },
  { id: 'transcript', label: 'Transcript', icon: MessageSquareText },
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'followup', label: 'Follow-up', icon: CalendarClock },
  { id: 'transfer', label: 'Human Transfer', icon: PhoneForwarded }
];

const DELIVERY_BADGE = {
  connecting: { label: 'Connecting', cls: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800' },
  ringing: { label: 'Ringing', cls: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800' },
  connected: { label: 'Connected', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800' },
  completed: { label: 'Completed', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800' },
  missed: { label: 'Missed', cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' },
  no_answer: { label: 'No Answer', cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' },
  busy: { label: 'Line Busy', cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' },
  failed: { label: 'Failed', cls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800' },
  cancelled: { label: 'Cancelled', cls: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' }
};

export const INTEREST_BADGE = {
  HOT: { label: 'Highly Interested', cls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800' },
  WARM: { label: 'Interested', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800' },
  FOLLOW_UP: { label: 'Follow-up Required', cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' },
  NEEDS_HUMAN: { label: 'Follow-up Required', cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' },
  NOT_INTERESTED: { label: 'Not Interested', cls: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' },
  COLD: { label: 'Not Interested', cls: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' },
  DO_NOT_CALL: { label: 'Do Not Call', cls: 'bg-red-100 text-red-800 border-red-300 dark:bg-red-950/70 dark:text-red-300 dark:border-red-800' },
  NOT_YET_CONTACTED: { label: 'Not Yet Contacted', cls: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800' },
  UNKNOWN: { label: 'Unknown', cls: 'bg-slate-100 text-slate-500 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700' }
};

export const HUMAN_TRANSFER_BADGE = {
  not_requested: { label: 'Not Requested', cls: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700' },
  requested: { label: 'Requested', cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' },
  connecting: { label: 'Connecting', cls: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800' },
  connected: { label: 'Connected', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800' },
  unanswered: { label: 'Unanswered', cls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800' },
  failed: { label: 'Failed', cls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800' },
  outcome_not_confirmed: { label: 'Outcome Not Confirmed', cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' }
};

function getTodayIstDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function showVal(val, fallback = 'Not Discussed') {
  const s = String(val ?? '').trim();
  if (!s || /^(unknown|not mentioned|not discussed|n\/a|none|null|undefined)$/i.test(s)) return fallback;
  return s;
}

function resolveDeliveryMeta(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'queued' || s === 'initiated' || s === 'connecting') return DELIVERY_BADGE.connecting;
  if (s === 'ringing') return DELIVERY_BADGE.ringing;
  if (['connected', 'active', 'in_progress', 'answered'].includes(s)) return DELIVERY_BADGE.connected;
  if (['completed', 'ended'].includes(s)) return DELIVERY_BADGE.completed;
  if (s === 'missed') return DELIVERY_BADGE.missed;
  if (s === 'no_answer' || s === 'unanswered') return DELIVERY_BADGE.no_answer;
  if (s === 'busy') return DELIVERY_BADGE.busy;
  if (s === 'cancelled' || s === 'canceled') return DELIVERY_BADGE.cancelled;
  if (['failed', 'error', 'dropped', 'rejected'].includes(s)) return DELIVERY_BADGE.failed;
  return DELIVERY_BADGE.completed;
}

function resolveTransferCode(call, transfer) {
  if (!transfer && !call?.transferRequested && !call?.transferStatus) return 'not_requested';
  const st = String(transfer?.transferStatus || call?.transferStatus || '').toLowerCase();
  if (st === 'connected_to_executive' || st === 'connected') return 'connected';
  if (st === 'transfer_attempted' || st === 'connecting') return 'connecting';
  if (st === 'requested') return 'requested';
  if (st === 'no_answer' || st === 'unanswered') return 'unanswered';
  if (st === 'failed') return 'failed';
  return 'outcome_not_confirmed';
}

function parseRichTranscriptTurns(rawText = '', structuredTurns = []) {
  if (Array.isArray(structuredTurns) && structuredTurns.length > 0) {
    return structuredTurns
      .map((t, idx) => {
        const sp = String(t?.speaker || t?.role || '').toLowerCase().trim();
        let kind = 'unknown';
        let label = 'Speaker';
        if (['executive', 'human', 'human_executive', 'advisor', 'sales_executive'].includes(sp)) {
          kind = 'executive';
          label = 'Human Executive';
        } else if (['ai', 'agent', 'assistant', 'bot', 'ai_agent', 'ai assistant'].includes(sp)) {
          kind = 'ai';
          label = 'AI Assistant';
        } else if (['user', 'customer', 'caller'].includes(sp)) {
          kind = 'customer';
          label = 'Customer';
        }
        return {
          id: idx,
          kind,
          speaker: label,
          text: String(t?.text || t?.message || '').trim(),
          timestamp: t?.timestamp || ''
        };
      })
      .filter((t) => Boolean(t.text));
  }

  return String(rawText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, idx) => {
      const m = line.match(/^(Human Executive|Executive|Advisor|AI Agent|AI Assistant|AI|Agent|Assistant|User|Customer|Caller)\s*:\s*(.*)$/i);
      if (m) {
        const rawRole = m[1].toLowerCase();
        if (/executive|advisor/.test(rawRole)) {
          return { id: idx, kind: 'executive', speaker: 'Human Executive', text: m[2].trim(), timestamp: '' };
        }
        if (/ai|agent|assistant/.test(rawRole)) {
          return { id: idx, kind: 'ai', speaker: 'AI Assistant', text: m[2].trim(), timestamp: '' };
        }
        return { id: idx, kind: 'customer', speaker: 'Customer', text: m[2].trim(), timestamp: '' };
      }
      // Do not guess speaker when transcript line has no explicit speaker prefix
      return { id: idx, kind: 'unknown', speaker: 'Speaker', text: line, timestamp: '' };
    })
    .filter((t) => Boolean(t.text));
}

function splitDateTimeLabel(raw) {
  const s = showVal(raw, '');
  if (!s) return { date: 'Not Discussed', time: 'Not Discussed' };
  const timeMatch = s.match(/(\d{1,2}(?::\d{2})?\s*(?:am|pm)|morning|afternoon|evening|noon)/i);
  const timePart = timeMatch ? timeMatch[0] : 'Not Discussed';
  const datePart = timeMatch ? s.replace(timeMatch[0], '').replace(/[,\-–]+$/, '').trim() || s : s;
  return { date: datePart || 'Not Discussed', time: timePart };
}

function highlightMatch(text, query) {
  if (!query.trim()) return text;
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(text)
    .split(new RegExp(`(${escaped})`, 'gi'))
    .map((part, i) =>
      part.toLowerCase() === query.trim().toLowerCase() ? (
        <mark key={i} className="bg-amber-200 dark:bg-amber-700/70 text-slate-900 dark:text-white px-0.5 rounded">
          {part}
        </mark>
      ) : part
    );
}

export default function CallHistoryDrawer({
  callId,
  rowSnapshot = null,
  initialTab = 'overview',
  open = false,
  uiMode = 'simple',
  user = null,
  onClose,
  onCallAgain,
  onViewCustomer,
  onUpdated,
  company = null
}) {
  const role = user?.role || 'agent';
  const isAdmin = role === 'admin';
  const isManagerOrAdmin = isAdmin || role === 'manager';
  const isSalesExec = role === 'agent';
  const isAdvanced = isAdmin && uiMode === 'advanced';

  const [tab, setTab] = useState(initialTab);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  // Requirements inline correction state (Admin)
  const [editingReq, setEditingReq] = useState(false);
  const [savingReq, setSavingReq] = useState(false);
  const [reqForm, setReqForm] = useState(null);

  // Transcript controls
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const [expandedTranscript, setExpandedTranscript] = useState(false);

  // Follow-up form
  const [followupDate, setFollowupDate] = useState(getTodayIstDate);
  const [followupTime, setFollowupTime] = useState('11:00');
  const [assignedTo, setAssignedTo] = useState(user?.name || 'Sales Executive');
  const [followupReason, setFollowupReason] = useState('Callback requested');
  const [followupNotes, setFollowupNotes] = useState('');
  const [savingFollowup, setSavingFollowup] = useState(false);

  // Transfer callback completion
  const [transferBusy, setTransferBusy] = useState(false);

  useEffect(() => {
    if (open) setTab(initialTab || 'overview');
  }, [open, initialTab, callId]);

  const activeCompanyId = company?.companyId || '';
  const drawerAbortRef = useRef(null);

  const loadDetail = useCallback(async () => {
    if (!callId) return;
    drawerAbortRef.current?.abort();
    const controller = new AbortController();
    drawerAbortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/calls/${callId}`, {
        companyId: activeCompanyId || undefined,
        signal: controller.signal
      });
      if (controller.signal.aborted) return;
      setDetail(res);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      setError(humanizeError(err));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [callId, activeCompanyId]);

  useEffect(() => {
    if (open && callId) {
      setNotice('');
      setEditingReq(false);
      setExpandedTranscript(false);
      setTranscriptQuery('');
      loadDetail();
    }
    return () => drawerAbortRef.current?.abort();
  }, [open, callId, loadDetail]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (expandedTranscript) setExpandedTranscript(false);
        else onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, expandedTranscript, onClose]);

  const call = detail?.call || null;
  const lead = detail?.lead || null;
  const customer = detail?.customer || null;
  const callSummary = detail?.callSummary || null;
  const transfer = detail?.transfer || null;
  const recording = detail?.recording || null;
  const transcript = detail?.transcript || null;
  const appointment = detail?.appointment || null;
  const events = detail?.events || [];

  const rawTranscriptText = useMemo(() => {
    if (transcript?.fullText) return transcript.fullText;
    if (transcript?.rawText) return transcript.rawText;
    if (callSummary?.transcript) return callSummary.transcript;
    if (call?.transcriptText) return call.transcriptText;
    return '';
  }, [transcript, callSummary, call]);

  const turns = useMemo(() => {
    const structured = callSummary?.transcriptTurns?.length
      ? callSummary.transcriptTurns
      : (transcript?.turns?.length ? transcript.turns : (call?.transcriptTurns || []));
    return parseRichTranscriptTurns(rawTranscriptText, structured);
  }, [rawTranscriptText, callSummary, transcript, call]);

  const filteredTurns = useMemo(() => {
    const q = transcriptQuery.trim().toLowerCase();
    if (!q) return turns;
    return turns.filter((t) => t.text.toLowerCase().includes(q) || t.speaker.toLowerCase().includes(q));
  }, [turns, transcriptQuery]);

  const plainTranscriptText = useMemo(() => {
    if (rawTranscriptText.trim()) return rawTranscriptText.trim();
    return turns.map((t) => `${t.speaker}: ${t.text}`).join('\n');
  }, [rawTranscriptText, turns]);

  if (!open) return null;

  const sData = callSummary?.structuredLeadData || {};
  const cData = sData.customer || {};
  const pData = sData.property || {};
  const qualification = callSummary?.qualification || sData.qualification || lead?.qualification || {};
  const qualRows = resolveQualificationFields(company, qualification).map((f) => [f.label || f.key, showVal(qualification[f.key])]);
  const salesData = sData.sales || {};

  const displayName =
    cData.customerName ||
    lead?.name ||
    customer?.name ||
    rowSnapshot?.customerName ||
    'Caller';
  const rawPhone = call?.userPhoneNumber || lead?.phone || customer?.phone || rowSnapshot?.userPhoneNumber || '';
  const displayPhone = rawPhone ? (isSalesExec ? maskPhoneDisplay(rawPhone) : rawPhone) : 'Not Available';
  const isIncoming = (call?.direction || rowSnapshot?.direction) === 'inbound';

  const deliveryMeta = resolveDeliveryMeta(call?.status || rowSnapshot?.status);
  const callInterestCode = rowSnapshot?.callInterest || salesData.interestLevel || callSummary?.interestLevel || call?.interestClassification || 'UNKNOWN';
  const callInterestMeta = INTEREST_BADGE[callInterestCode] || INTEREST_BADGE.UNKNOWN;
  const leadInterestCode = lead?.classification || rowSnapshot?.leadInterest || '';
  const leadInterestMeta = leadInterestCode ? (INTEREST_BADGE[leadInterestCode] || INTEREST_BADGE.UNKNOWN) : null;
  const transferCode = resolveTransferCode(call, transfer);
  const transferMeta = HUMAN_TRANSFER_BADGE[transferCode] || HUMAN_TRANSFER_BADGE.not_requested;

  const playbackUrl = recording?.status === 'stored' && recording?.storagePath && recording?.fileAvailable !== false
    ? `/api/recordings/${recording.recordingId}/audio`
    : '';
  const forwardedAudioUrl =
    transfer?.transferId && transfer?.forwardedRecordingStatus === 'stored' && isManagerOrAdmin
      ? `/api/transfers/${transfer.transferId}/recording`
      : '';

  const appointmentSplit = splitDateTimeLabel(
    appointment?.confirmedDateIso
      ? `${appointment.confirmedDateIso}${appointment.confirmedTimeSlot ? ` ${appointment.confirmedTimeSlot}` : ''}`
      : (appointment?.requestedTime || salesData.preferredSiteVisitDateTime || lead?.preferredVisitTime)
  );
  const objectionsList = [
    ...(salesData.objections || []),
    ...(salesData.questionsAsked || []),
    ...(call?.objections || [])
  ].filter(Boolean);
  const uniqueObjections = [...new Set(objectionsList)];

  const recommendedAction = (callSummary?.pendingTeamActions || [])[0]
    || (salesData.doNotCall ? 'Do Not Call — respect opt-out preference.' : '')
    || (salesData.siteVisitRequested ? 'Confirm appointment date and time with the customer.' : '')
    || (transfer?.callbackRequired && transfer?.callbackStatus !== 'completed' ? 'Senior executive callback required.' : '')
    || (salesData.callbackRequested ? `Call back customer (${salesData.preferredCallbackDateTime || 'requested time'}).` : '')
    || (callInterestCode === 'HOT' || callInterestCode === 'WARM' ? 'Follow up with verified company information and offer an appointment.' : 'No immediate action required.');

  const startEditRequirements = () => {
    setReqForm({
      customerName: cData.customerName || lead?.name || '',
      customerLocation: cData.customerLocation || lead?.city || '',
      qualification: { ...(qualification || {}) },
      purchaseTimeline: pData.purchaseTimeline || lead?.purchaseTimeline || '',
      referralSource: pData.referralSource || pData.referredBy || lead?.referralSource || '',
      interestLevel: salesData.interestLevel || callSummary?.interestLevel || 'UNKNOWN',
      siteVisitRequested: Boolean(salesData.siteVisitRequested),
      preferredSiteVisitDateTime: salesData.preferredSiteVisitDateTime || '',
      callbackRequested: Boolean(salesData.callbackRequested),
      preferredCallbackDateTime: salesData.preferredCallbackDateTime || '',
      humanExecutiveRequested: Boolean(salesData.humanExecutiveRequested),
      summaryText: callSummary?.summaryText || call?.aiSummary || '',
      reason: ''
    });
    setEditingReq(true);
  };

  const handleSaveCorrections = async (e) => {
    e.preventDefault();
    if (!reqForm || !call) return;
    setSavingReq(true);
    setError(null);
    setNotice('');
    try {
      await apiFetch(`/api/calls/${call.callId}/summary-corrections`, {
        method: 'PATCH',
        body: JSON.stringify({
          reason: reqForm.reason.trim() || 'Reviewed and updated in Call History',
          summaryText: reqForm.summaryText.trim(),
          qualification: reqForm.qualification || {},
          customer: {
            customerName: reqForm.customerName.trim() || null,
            customerLocation: reqForm.customerLocation.trim() || null
          },
          property: {
            purchaseTimeline: reqForm.purchaseTimeline.trim() || null,
            referralSource: reqForm.referralSource.trim() || null
          },
          sales: {
            interestLevel: reqForm.interestLevel || 'UNKNOWN',
            siteVisitRequested: Boolean(reqForm.siteVisitRequested),
            preferredSiteVisitDateTime: reqForm.siteVisitRequested ? (reqForm.preferredSiteVisitDateTime.trim() || null) : null,
            callbackRequested: Boolean(reqForm.callbackRequested),
            preferredCallbackDateTime: reqForm.callbackRequested ? (reqForm.preferredCallbackDateTime.trim() || null) : null,
            humanExecutiveRequested: Boolean(reqForm.humanExecutiveRequested)
          }
        })
      });
      setEditingReq(false);
      setNotice('Customer requirements updated and synced to customer profile (original conversation preserved).');
      await loadDetail();
      onUpdated?.();
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setSavingReq(false);
    }
  };

  const handleScheduleFollowup = async (e) => {
    e.preventDefault();
    if (!followupDate || !call) return;
    setSavingFollowup(true);
    setError(null);
    setNotice('');
    try {
      const slot = `${followupDate}${followupTime ? ` ${followupTime}` : ''}`;
      let targetLeadId = lead?.leadId || call.leadId || '';
      if (!targetLeadId && rawPhone && !rawPhone.includes('*')) {
        const created = await apiFetch('/api/leads', {
          method: 'POST',
          body: JSON.stringify({
            name: displayName === 'Caller' ? `Customer ${rawPhone.slice(-4)}` : displayName,
            phone: rawPhone,
            leadSource: 'call_history_followup',
            preventDuplicate: true
          })
        });
        targetLeadId = created?.lead?.leadId || '';
      }
      if (!targetLeadId) {
        throw new Error('Could not link a customer profile to schedule this follow-up.');
      }
      await apiFetch(`/api/leads/${targetLeadId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          callbackTime: slot,
          followUpStatus: 'scheduled',
          ...(assignedTo.trim() ? { assignedTo: assignedTo.trim() } : {})
        })
      });
      const noteBody = [
        `Follow-up scheduled for ${slot} (IST)`,
        assignedTo.trim() ? `Assigned: ${assignedTo.trim()}` : '',
        followupReason ? `Reason: ${followupReason}` : '',
        followupNotes.trim() ? `Notes: ${followupNotes.trim()}` : ''
      ].filter(Boolean).join(' · ');

      await apiFetch(`/api/leads/${targetLeadId}/notes`, {
        method: 'POST',
        body: JSON.stringify({ text: noteBody })
      });
      setFollowupNotes('');
      setNotice(`Follow-up scheduled for ${slot} (IST) and synced with Follow-ups.`);
      await loadDetail();
      onUpdated?.();
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setSavingFollowup(false);
    }
  };

  const handleMarkTransferDone = async () => {
    const trId = transfer?.transferId;
    if (!trId) return;
    setTransferBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/transfers/${trId}`, {
        method: 'PATCH',
        body: JSON.stringify({ callbackStatus: 'completed', callbackRequired: false })
      });
      setNotice('Executive callback marked as completed.');
      await loadDetail();
      onUpdated?.();
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setTransferBusy(false);
    }
  };

  const handleCopyTranscript = async () => {
    if (!plainTranscriptText) return;
    try {
      await navigator.clipboard.writeText(plainTranscriptText);
      setCopiedTranscript(true);
      setTimeout(() => setCopiedTranscript(false), 1800);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleDownloadTranscript = () => {
    if (!plainTranscriptText) return;
    const blob = new Blob([plainTranscriptText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${call?.callId || 'call'}-transcript.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const renderTranscriptList = (maxHeightClass = '') => (
    <div className={`space-y-2.5 ${maxHeightClass}`}>
      {filteredTurns.map((t) => {
        const isRight = t.kind === 'customer';
        const bubbleCls = t.kind === 'executive'
          ? 'bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-slate-900 dark:text-amber-100 rounded-tl-sm'
          : t.kind === 'customer'
            ? 'bg-teal-50 dark:bg-teal-950/60 border border-teal-100 dark:border-teal-800 text-slate-900 dark:text-teal-50 rounded-tr-sm'
            : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-tl-sm';
        return (
          <div key={t.id} className={`flex ${isRight ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${bubbleCls}`}>
              <div className="flex items-center justify-between gap-3 text-[10px] font-bold uppercase tracking-wide opacity-65 mb-0.5">
                <span>{t.speaker}</span>
                {t.timestamp && <span className="font-mono font-normal">{formatDateTime(t.timestamp)}</span>}
              </div>
              <div className="whitespace-pre-wrap">{highlightMatch(t.text, transcriptQuery)}</div>
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Call Details">
      <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]" onClick={onClose} />

      <div className={`relative z-10 w-full ${expandedTranscript ? 'max-w-5xl' : 'max-w-3xl'} bg-white dark:bg-slate-900 h-full shadow-2xl border-l border-slate-200 dark:border-slate-800 flex flex-col transition-all`}>
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">{displayName}</h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                {isIncoming ? <PhoneIncoming className="w-3 h-3 text-teal-600" /> : <PhoneOutgoing className="w-3 h-3 text-sky-600" />}
                {isIncoming ? 'Incoming' : 'Outgoing'}
              </span>
              <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${deliveryMeta.cls}`}>
                {deliveryMeta.label}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-mono text-slate-700 dark:text-slate-300">{displayPhone}</span>
              {(call?.startedAt || rowSnapshot?.startedAt) && (
                <>
                  <span>·</span>
                  <span>{formatDateTime(call?.startedAt || rowSnapshot?.startedAt)}</span>
                </>
              )}
              <span>·</span>
              <span>{formatHumanDuration(call?.durationSeconds ?? rowSnapshot?.durationSeconds)}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            aria-label="Close call details"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 5 Detail Tabs */}
        <div className="px-5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1 overflow-x-auto bg-slate-50/70 dark:bg-slate-950/40">
          {DRAWER_TABS.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-3 text-xs font-semibold border-b-2 transition whitespace-nowrap ${
                  active
                    ? 'border-teal-600 text-teal-700 dark:text-teal-300'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                <t.icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {loading && !detail && <LoadingState label="Loading call details…" />}
          {error && <FriendlyErrorNotice error={error} showAdvanced={isAdvanced} onDismiss={() => setError(null)} />}
          {notice && <StatusNotice type="success">{notice}</StatusNotice>}

          {/* TAB 1: OVERVIEW + CUSTOMER REQUIREMENTS */}
          {!loading && call && tab === 'overview' && (
            <div className="space-y-5">
              {/* Separated Outcome, Call Interest, and Lead Status */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Call Outcome</div>
                  <div className="mt-1">
                    <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${deliveryMeta.cls}`}>
                      {deliveryMeta.label}
                    </span>
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">This Call Interest</div>
                  <div className="mt-1">
                    <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${callInterestMeta.cls}`}>
                      {callInterestMeta.label}
                    </span>
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Overall Lead Status</div>
                  <div className="mt-1">
                    {leadInterestMeta ? (
                      <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${leadInterestMeta.cls}`}>
                        {leadInterestMeta.label}
                      </span>
                    ) : (
                      <span className="font-semibold text-slate-400">Not Saved as Lead</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Workspace, Calling Line, Assistant, Script Version & Failure Details */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[11px]">
                <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Company</div>
                  <div className="mt-0.5 font-semibold text-slate-900 dark:text-white truncate">{call.companyName || company?.name || 'Workspace'}</div>
                </div>
                <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Calling Number</div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-white truncate">
                    {call.agentPhoneNumber ? (isSalesExec ? maskPhoneDisplay(call.agentPhoneNumber) : call.agentPhoneNumber) : 'Not recorded'}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">AI Assistant</div>
                  <div className="mt-0.5 font-semibold text-slate-900 dark:text-white truncate">{call.agentName || 'AI Voice Agent'}</div>
                </div>
                <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Script Version</div>
                  <div className="mt-0.5 font-semibold text-slate-900 dark:text-white truncate">
                    {call.scriptName || (call.appVersion ? `v${call.appVersion}` : 'Not recorded')}
                    {call.scriptName && call.appVersion ? ` (v${call.appVersion})` : ''}
                  </div>
                </div>
              </div>
              {call.failureReason && (
                <StatusNotice type="error" title="Failure Reason">
                  {call.failureReason}
                </StatusNotice>
              )}
              {call.incompleteConversation && call.transcriptNote && (
                <StatusNotice type="warning" title="Short / Incomplete Transcript">
                  {call.transcriptNote}
                </StatusNotice>
              )}

              {/* AI-Generated Conversation Summary (Clearly Distinguished) */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                    <Sparkles className="w-3.5 h-3.5 text-teal-600" />
                    Conversation Summary
                  </div>
                  <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    callSummary?.adminEdited
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                  }`}>
                    {callSummary?.adminEdited ? 'Verified by Team' : 'AI-Generated Summary'}
                  </span>
                </div>
                <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
                  {callSummary?.summaryText || call.aiSummary || 'No conversation summary is available for this call.'}
                </p>
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 text-[11px]">
                  <span className="font-semibold text-slate-500">Recommended Next Action:</span>
                  <span className="font-semibold text-teal-800 dark:text-teal-300">{recommendedAction}</span>
                </div>
              </div>

              {/* Customer Qualification (18 Structured Fields + Admin Correction) */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-slate-900 dark:text-white">Customer Qualification</h3>
                    <p className="text-[11px] text-slate-500">Extracted from the actual conversation. Missing fields show Not Discussed.</p>
                  </div>
                  {isAdmin && !editingReq && (
                    <button
                      type="button"
                      onClick={startEditRequirements}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-2.5 py-1.5 font-semibold text-slate-700 dark:text-slate-200"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      Edit Details
                    </button>
                  )}
                </div>

                {!editingReq ? (
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {[
                      ['Customer Name', showVal(cData.customerName || lead?.name || customer?.name, 'Not Discussed')],
                      ['Current City', showVal(cData.customerLocation || lead?.city || customer?.city)],
                      ...qualRows,
                      ['Purchase Timeline', showVal(pData.purchaseTimeline || lead?.purchaseTimeline)],
                      ['Lead Source / Reference', showVal(pData.referralSource || pData.referredBy || lead?.referralSource || lead?.leadSource)],
                      ['Customer Interest', callInterestMeta.label],
                      ['Appointment Requested', (salesData.siteVisitRequested || appointment) ? 'Yes' : 'Not Discussed'],
                      ['Preferred Appointment Date', appointmentSplit.date],
                      ['Preferred Appointment Time', appointmentSplit.time],
                      ['Callback Requested', (salesData.callbackRequested || call.callbackRequired) ? 'Yes' : 'Not Discussed'],
                      ['Preferred Callback Time', showVal(salesData.preferredCallbackDateTime || lead?.callbackTime)],
                      ['Human Executive Requested', (salesData.humanExecutiveRequested || transfer || call.transferRequested) ? 'Yes' : 'Not Discussed'],
                      ['Main Objections / Questions', uniqueObjections.length > 0 ? uniqueObjections.join('; ') : 'Not Discussed']
                    ].map(([label, value]) => {
                      const empty = value === 'Not Discussed';
                      return (
                        <div key={label} className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 px-3 py-2">
                          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
                          <div className={`mt-0.5 break-words ${empty ? 'text-slate-400 font-normal' : 'text-slate-900 dark:text-white font-semibold'}`}>
                            {value}
                          </div>
                        </div>
                      );
                    })}
                    <div className="sm:col-span-2 lg:col-span-3"><LegacyPropertyDetails record={{ ...(lead || {}), ...pData }} /></div>
                  </div>
                ) : (
                  <form onSubmit={handleSaveCorrections} className="p-4 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {[
                        ['customerName', 'Customer Name'],
                        ['customerLocation', 'Current City'],
                        ['purchaseTimeline', 'Purchase Timeline'],
                        ['referralSource', 'Lead Source / Reference']
                      ].map(([key, label]) => (
                        <label key={key} className="block space-y-1">
                          <span className="font-semibold text-slate-700 dark:text-slate-200">{label}</span>
                          <input
                            type="text"
                            value={reqForm[key] || ''}
                            onChange={(e) => setReqForm((f) => ({ ...f, [key]: e.target.value }))}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
                          />
                        </label>
                      ))}
                      <div className="sm:col-span-2">
                        <QualificationFieldsForm company={company} values={reqForm.qualification || {}} onChange={(q) => setReqForm((f) => ({ ...f, qualification: q }))} />
                      </div>
                      <label className="block space-y-1">
                        <span className="font-semibold text-slate-700 dark:text-slate-200">Customer Interest</span>
                        <select
                          value={reqForm.interestLevel}
                          onChange={(e) => setReqForm((f) => ({ ...f, interestLevel: e.target.value }))}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
                        >
                          <option value="HOT">Highly Interested</option>
                          <option value="WARM">Interested</option>
                          <option value="NEEDS_HUMAN">Follow-up Required</option>
                          <option value="NOT_INTERESTED">Not Interested</option>
                          <option value="DO_NOT_CALL">Do Not Call</option>
                          <option value="UNKNOWN">Unknown</option>
                        </select>
                      </label>
                    </div>
                    <label className="block space-y-1">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">Summary</span>
                      <textarea
                        rows={2}
                        value={reqForm.summaryText}
                        onChange={(e) => setReqForm((f) => ({ ...f, summaryText: e.target.value }))}
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
                      />
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        disabled={savingReq}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white px-3.5 py-2 font-semibold disabled:opacity-50"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {savingReq ? 'Saving…' : 'Save Corrections'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingReq(false)}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 font-semibold text-slate-600 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Advanced Mode Technical Details ONLY */}
              {isAdvanced && (
                <CollapsibleSection title="Technical Details (Advanced Mode)" defaultOpen={false}>
                  <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                    <div>Call ID: {call.callId}</div>
                    <div>Channel: {call.channel}</div>
                    <div>Interaction ID: {call.interactionId || '—'}</div>
                    <div>Attempt ID: {call.attemptId || '—'}</div>
                    <div>Script: {call.scriptName || '—'}</div>
                    <div>Provider Version: {call.appVersion ? `v${call.appVersion}` : '—'}</div>
                  </div>
                  {events.length > 0 && (
                    <div className="mt-3 pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1">
                      <div className="text-[10px] font-semibold uppercase text-slate-400">Events ({events.length})</div>
                      {events.slice(0, 6).map((ev) => (
                        <div key={ev.eventId || `${ev.eventType}-${ev.createdAt}`} className="flex justify-between text-[11px] text-slate-500">
                          <span>{ev.eventType} ({ev.status})</span>
                          <span>{formatDateTime(ev.createdAt)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </CollapsibleSection>
              )}
            </div>
          )}

          {/* TAB: AI ANALYSIS */}
          {!loading && call && tab === 'analysis' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/40 dark:bg-teal-950/20 p-4 space-y-2">
                <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
                  <Sparkles className="w-4 h-4 text-teal-600" /> AI call analysis
                </div>
                <p className="leading-relaxed text-slate-700 dark:text-slate-200">
                  {callSummary?.summaryText || call.aiSummary || 'No AI summary is available for this call.'}
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  ['Call outcome', callSummary?.callOutcome || deliveryMeta.label],
                  ['Customer intent', callSummary?.intent || salesData.intent || 'Not available'],
                  ['Sentiment', salesData.sentiment || callSummary?.sentiment || 'Not available'],
                  ['Lead qualification', callInterestMeta.label],
                  ['Recommended next action', recommendedAction]
                ].map(([label, value]) => (
                  <div key={label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
                    <div className="mt-1 font-semibold text-slate-800 dark:text-slate-100 break-words">{value}</div>
                  </div>
                ))}
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-slate-900 dark:text-white">Extracted requirements</h3>
                    <p className="text-[11px] text-slate-500">Review these against the transcript before relying on uncertain details.</p>
                  </div>
                  {isAdmin && !editingReq && (
                    <button type="button" onClick={startEditRequirements} className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
                      Review details
                    </button>
                  )}
                </div>
                {qualRows.length ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {qualRows.map(([label, value]) => (
                      <div key={label} className="rounded-lg bg-slate-50 dark:bg-slate-950/50 px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-slate-400">{label}</div>
                        <div className="mt-0.5 font-medium text-slate-800 dark:text-slate-100">{value}</div>
                      </div>
                    ))}
                  </div>
                ) : <p className="text-slate-500">No structured requirements were extracted.</p>}
                {uniqueObjections.length > 0 && (
                  <div className="border-t border-slate-100 dark:border-slate-800 pt-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Customer questions or concerns</div>
                    <ul className="mt-1 list-disc pl-5 text-slate-700 dark:text-slate-200 space-y-1">
                      {uniqueObjections.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB: ACTIVITY */}
          {!loading && call && tab === 'activity' && (
            <div className="space-y-3">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                <h3 className="font-bold text-slate-900 dark:text-white">Call activity</h3>
                <div className="mt-3 space-y-3">
                  <div className="flex gap-3">
                    <span className="mt-1 h-2 w-2 rounded-full bg-teal-500 shrink-0" />
                    <div><div className="font-semibold text-slate-800 dark:text-slate-100">Call {deliveryMeta.label.toLowerCase()}</div><div className="text-[11px] text-slate-500">{formatDateTime(call.startedAt)}</div></div>
                  </div>
                  {events.length ? events.map((event, index) => (
                    <div key={event.eventId || `${event.eventType}-${event.createdAt}-${index}`} className="flex gap-3">
                      <span className="mt-1 h-2 w-2 rounded-full bg-slate-300 dark:bg-slate-600 shrink-0" />
                      <div className="min-w-0"><div className="font-semibold text-slate-800 dark:text-slate-100">{String(event.eventType || 'Call update').replace(/_/g, ' ')}{event.status ? ` · ${event.status}` : ''}</div><div className="text-[11px] text-slate-500">{formatDateTime(event.createdAt)}</div></div>
                    </div>
                  )) : <p className="text-[11px] text-slate-500">Provider event details are unavailable for this call.</p>}
                </div>
              </div>
              {(callSummary?.createdAt || call.updatedAt) && (
                <p className="text-[11px] text-slate-500">{callSummary?.createdAt ? `AI analysis updated ${formatDateTime(callSummary.createdAt)}` : `Call record updated ${formatDateTime(call.updatedAt)}`}</p>
              )}
            </div>
          )}

          {/* TAB 2: RECORDING */}
          {!loading && call && tab === 'recording' && (
            <div className="space-y-4">
              {playbackUrl ? (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    Call Recording Available
                  </div>
                  <CallRecordingPlayer
                    url={playbackUrl}
                    downloadUrl={`${playbackUrl}?download=1`}
                    filename={`call-${call.callId}.wav`}
                    knownDuration={recording?.durationSeconds || call.durationSeconds}
                    canDownload
                  />
                </div>
              ) : (
                <EmptyState
                  icon={Volume2}
                  title="Recording Unavailable"
                  description={formatRecordingReason(recording)}
                />
              )}

              {forwardedAudioUrl && (
                <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="font-bold text-slate-900 dark:text-white">Executive Transfer Recording</div>
                  <CallRecordingPlayer
                    url={forwardedAudioUrl}
                    filename={`transfer-${transfer.transferId}.wav`}
                    canDownload={isManagerOrAdmin}
                    label="Play Executive Call"
                  />
                </div>
              )}
            </div>
          )}

          {/* TAB 3: TRANSCRIPT */}
          {!loading && call && tab === 'transcript' && (
            <div className="space-y-4">
              {turns.length > 0 ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="relative flex-1 min-w-[200px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={transcriptQuery}
                        onChange={(e) => setTranscriptQuery(e.target.value)}
                        placeholder="Search within transcript…"
                        className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleCopyTranscript}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        {copiedTranscript ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedTranscript ? 'Copied' : 'Copy'}
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadTranscript}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedTranscript((v) => !v)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        {expandedTranscript ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                        {expandedTranscript ? 'Compact' : 'Expand'}
                      </button>
                    </div>
                  </div>
                  {renderTranscriptList()}
                </>
              ) : (
                <EmptyState
                  icon={MessageSquareText}
                  title={call.transcriptStatus === 'pending_transcript' ? 'Transcript Processing' : 'Transcript Unavailable'}
                  description={
                    call.transcriptStatus === 'pending_transcript'
                      ? 'This call ended recently and its transcript is still being finalized.'
                      : 'No conversation transcript is available for this call.'
                  }
                />
              )}
            </div>
          )}

          {/* TAB 4: FOLLOW-UP */}
          {!loading && call && tab === 'followup' && (
            <div className="space-y-5">
              {/* Show existing follow-up BEFORE creating another to avoid duplicates */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Existing Follow-up Task</div>
                {lead?.callbackTime ? (
                  <div className="space-y-1">
                    <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <CalendarCheck className="w-4 h-4 text-teal-600" />
                      Scheduled: {lead.callbackTime} ({lead.followUpStatus || 'scheduled'})
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Review this existing follow-up before scheduling another. Saving below updates the follow-up slot without automatically dialing the customer.
                    </p>
                  </div>
                ) : (
                  <p className="font-semibold text-slate-600 dark:text-slate-300">No follow-up is currently scheduled for this customer.</p>
                )}
              </div>

              <form onSubmit={handleScheduleFollowup} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="font-bold text-slate-900 dark:text-white">Schedule Follow-up</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Customer</span>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-semibold text-slate-800 dark:text-slate-200">
                      {displayName} ({displayPhone})
                    </div>
                  </div>
                  <label className="block space-y-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Assigned Person</span>
                    <input
                      type="text"
                      value={assignedTo}
                      onChange={(e) => setAssignedTo(e.target.value)}
                      placeholder="Sales Executive"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Follow-up Date (IST)</span>
                    <input
                      type="date"
                      required
                      value={followupDate}
                      onChange={(e) => setFollowupDate(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Follow-up Time (IST)</span>
                    <input
                      type="time"
                      value={followupTime}
                      onChange={(e) => setFollowupTime(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                    />
                  </label>
                </div>
                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">Follow-up Reason</span>
                  <select
                    value={followupReason}
                    onChange={(e) => setFollowupReason(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  >
                    <option value="Callback requested">Callback requested</option>
                    <option value="Confirm appointment">Confirm appointment</option>
                    <option value="Share verified pricing & brochure">Share verified pricing &amp; brochure</option>
                    <option value="Customer was busy / unanswered">Customer was busy / unanswered</option>
                    <option value="Senior executive follow-up">Senior executive follow-up</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">Notes</span>
                  <textarea
                    rows={2}
                    value={followupNotes}
                    onChange={(e) => setFollowupNotes(e.target.value)}
                    placeholder="Add context for your sales team…"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </label>
                <button
                  type="submit"
                  disabled={savingFollowup || !followupDate}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white px-4 py-2 font-semibold"
                >
                  <CalendarClock className="w-3.5 h-3.5" />
                  {savingFollowup ? 'Saving…' : 'Save Follow-up Task'}
                </button>
              </form>
            </div>
          )}

          {/* TAB 5: HUMAN TRANSFER */}
          {!loading && call && tab === 'transfer' && (
            <div className="space-y-4">
              {transferCode === 'not_requested' ? (
                <EmptyState
                  icon={PhoneForwarded}
                  title="No Human Transfer Requested"
                  description="The customer did not request transfer to a human executive during this call."
                />
              ) : (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-sm text-slate-900 dark:text-white">Executive Transfer Summary</div>
                    <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${transferMeta.cls}`}>
                      {transferMeta.label}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[
                      ['Assigned Executive', transfer?.executiveName || 'Senior Sales Executive'],
                      ['Requested Time (IST)', formatDateTime(transfer?.transferAttemptedAt || transfer?.createdAt || call.startedAt)],
                      ['Transfer Duration', transfer?.metadata?.forwardedDuration ? formatHumanDuration(transfer.metadata.forwardedDuration) : 'Not Available'],
                      ['Callback Required', transfer?.callbackRequired && transfer?.callbackStatus !== 'completed' ? 'Yes — Pending' : 'No'],
                      ['Trigger Reason', showVal(transfer?.transferTriggerReason || call.transferTriggerReason, 'Customer request')]
                    ].map(([label, value]) => (
                      <div key={label} className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
                        <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">{value}</div>
                      </div>
                    ))}
                  </div>
                  {transfer?.callbackRequired && transfer?.callbackStatus !== 'completed' && isManagerOrAdmin && (
                    <button
                      type="button"
                      disabled={transferBusy}
                      onClick={handleMarkTransferDone}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white px-4 py-2 font-semibold"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {transferBusy ? 'Updating…' : 'Mark Executive Callback Completed'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {call && (
          <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {onCallAgain && !lead?.doNotCall && !call.doNotCall && call.channel !== 'browser_mic' && rawPhone && (
                <button
                  type="button"
                  onClick={() => {
                    onCallAgain({ leadId: lead?.leadId || call.leadId || '', phone: rawPhone, customerName: displayName });
                    onClose?.();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white px-3.5 py-2 font-semibold"
                >
                  <PhoneOutgoing className="w-3.5 h-3.5" />
                  Call Again
                </button>
              )}
              {onViewCustomer && (lead?.leadId || call.leadId || rawPhone) && (
                <button
                  type="button"
                  onClick={() => {
                    onViewCustomer({ leadId: lead?.leadId || call.leadId || '', phone: rawPhone, name: displayName });
                    onClose?.();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-3 py-2 font-semibold text-slate-700 dark:text-slate-200"
                >
                  <User className="w-3.5 h-3.5" />
                  View Customer Profile
                </button>
              )}
            </div>
            <Link
              to={`/calls/${call.callId}`}
              className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-300 font-semibold hover:underline"
            >
              Open Full Page
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
