import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, getToken } from '../lib/api.js';
import { ACTIVE_CALL_EVENT, saveActiveCallMeta } from '../lib/activeCall.js';
import {
  AWAITING_STATUS_AFTER_MS,
  DEFAULT_TERMINATION_CAPABILITY,
  classifyCallError,
  isConnectedCallState,
  isTerminalCallState,
  normalizeCallState
} from '../lib/callLifecycle.js';

const ActiveCallContext = createContext(null);

const UI_PREF_KEY = 'calling_studio_live_call_ui';
const MAX_BACKOFF_MS = 20_000;
const VISIBLE_ACTIVE_POLL_MS = 2_500;
const VISIBLE_SUMMARY_POLL_MS = 4_000;
const HIDDEN_POLL_MS = 10_000;
const MAX_SUMMARY_POLL_ATTEMPTS = 8;

function readUiPref() {
  try {
    const raw = sessionStorage.getItem(UI_PREF_KEY);
    if (!raw) return { focusedCallId: '', minimized: false };
    const parsed = JSON.parse(raw);
    return {
      focusedCallId: typeof parsed?.focusedCallId === 'string' ? parsed.focusedCallId : '',
      minimized: Boolean(parsed?.minimized)
    };
  } catch {
    return { focusedCallId: '', minimized: false };
  }
}

function writeUiPref(pref) {
  try {
    if (!pref?.focusedCallId && !pref?.minimized) sessionStorage.removeItem(UI_PREF_KEY);
    else sessionStorage.setItem(UI_PREF_KEY, JSON.stringify({ focusedCallId: pref.focusedCallId || '', minimized: Boolean(pref.minimized) }));
  } catch {
    // non-fatal UI preference error
  }
}

function mergeObservedStates(prevStates = [], nextState = '') {
  const out = [...new Set((prevStates || []).filter(Boolean))];
  if (nextState && nextState !== 'reconnecting' && !out.includes(nextState)) {
    out.push(nextState);
  }
  return out;
}

function buildRecordFromServer(row, existing = null) {
  const rawState = normalizeCallState(row.status, row.transferStatus);
  const startedMs = Date.parse(row.startedAt || existing?.startedAt || '');
  const isOverdueUnconfirmed = !isTerminalCallState(rawState)
    && !isConnectedCallState(rawState)
    && Number.isFinite(startedMs)
    && Date.now() - startedMs >= AWAITING_STATUS_AFTER_MS;
  const state = rawState;
  const confirmedConnected = isConnectedCallState(state)
    || Boolean(row.answeredAt || row.connectedAt)
    || Boolean(existing?.hadConfirmedConnection);
  const observedStates = mergeObservedStates(existing?.observedStates, state);
  return {
    ...(existing || {}),
    callId: row.callId || existing?.callId || '',
    attemptId: row.attemptId || existing?.attemptId || '',
    interactionId: row.interactionId || existing?.interactionId || '',
    companyId: row.companyId || existing?.companyId || '',
    companyName: row.companyName || existing?.companyName || '',
    customerAccountId: row.customerAccountId || existing?.customerAccountId || '',
    agentId: row.agentId || existing?.agentId || '',
    agentName: row.agentName || existing?.agentName || '',
    direction: row.direction || existing?.direction || 'outbound',
    channel: row.channel || existing?.channel || 'samvaad_outbound',
    status: row.status || existing?.status || 'initiated',
    state,
    lastConfirmedState: isTerminalCallState(state) || state !== 'reconnecting'
      ? state
      : (existing?.lastConfirmedState || 'connecting'),
    observedStates,
    hadConfirmedConnection: confirmedConnected,
    providerStatus: row.providerStatus || existing?.providerStatus || '',
    scriptId: row.scriptId || existing?.scriptId || '',
    scriptName: row.scriptName || existing?.scriptName || '',
    scriptVersionId: row.scriptVersionId || existing?.scriptVersionId || '',
    appId: row.appId || existing?.appId || '',
    appVersion: row.appVersion !== undefined && row.appVersion !== '' ? String(row.appVersion) : (existing?.appVersion || ''),
    deploymentId: row.deploymentId || existing?.deploymentId || '',
    userPhoneNumber: row.userPhoneNumber || existing?.userPhoneNumber || '',
    agentPhoneNumber: row.agentPhoneNumber || existing?.agentPhoneNumber || '',
    customerId: row.customerId || existing?.customerId || '',
    leadId: row.leadId || existing?.leadId || '',
    customerName: row.customerName || existing?.customerName || '',
    startedAt: row.startedAt || existing?.startedAt || '',
    answeredAt: row.answeredAt || existing?.answeredAt || '',
    connectedAt: row.connectedAt || row.answeredAt || existing?.connectedAt || '',
    endedAt: row.endedAt || existing?.endedAt || '',
    durationSeconds: Number(row.durationSeconds ?? existing?.durationSeconds ?? 0),
    failureReason: row.failureReason || existing?.failureReason || '',
    providerEndReason: row.providerEndReason || existing?.providerEndReason || '',
    transferStatus: row.transferStatus || existing?.transferStatus || '',
    transferRequested: Boolean(row.transferRequested ?? existing?.transferRequested),
    hasRecording: Boolean(row.hasRecording ?? existing?.hasRecording),
    recordingId: row.recordingId || existing?.recordingId || '',
    recordingStatus: row.recordingStatus || existing?.recordingStatus || '',
    playbackUrl: row.playbackUrl || existing?.playbackUrl || '',
    hasTranscript: Boolean(row.hasTranscript ?? existing?.hasTranscript),
    transcriptStatus: row.transcriptStatus || existing?.transcriptStatus || '',
    incompleteConversation: Boolean(row.incompleteConversation ?? existing?.incompleteConversation),
    summaryStatus: row.summaryStatus || existing?.summaryStatus || '',
    summaryReady: Boolean(row.summaryReady ?? existing?.summaryReady),
    aiSummary: row.aiSummary || existing?.aiSummary || '',
    callOutcome: row.callOutcome || existing?.callOutcome || '',
    callInterest: row.callInterest || existing?.callInterest || '',
    callInterestLabel: row.callInterestLabel || existing?.callInterestLabel || '',
    followupRequired: Boolean(row.followupRequired ?? existing?.followupRequired),
    appointment: row.appointment || existing?.appointment || null,
    termination: row.termination || existing?.termination || DEFAULT_TERMINATION_CAPABILITY,
    errorInfo: null,
    reconnecting: false,
    awaitingFinalStatus: isOverdueUnconfirmed,
    syncWarning: isOverdueUnconfirmed ? 'The provider has not reported a final outcome yet. Continuing bounded checks.' : '',
    localOnly: false
  };
}

export function ActiveCallProvider({ user = null, company = null, onCallCompleted = null, children }) {
  const initialPref = useMemo(() => readUiPref(), []);
  const [callsMap, setCallsMap] = useState({});
  const [focusedCallId, setFocusedCallId] = useState(initialPref.focusedCallId);
  const [minimized, setMinimized] = useState(initialPref.minimized);
  const [lifecycleCapabilities, setLifecycleCapabilities] = useState({
    provider: 'sarvam',
    supportedStates: ['initiating', 'connecting', 'connected', 'completed', 'busy', 'no_answer', 'failed'],
    optionalWebhookStates: ['ringing', 'in_progress', 'cancelled'],
    liveRingingGuaranteed: false,
    termination: DEFAULT_TERMINATION_CAPABILITY
  });
  const [reconciling, setReconciling] = useState(false);
  const [pollError, setPollError] = useState('');

  const callsMapRef = useRef(callsMap);
  callsMapRef.current = callsMap;
  const focusedRef = useRef(focusedCallId);
  focusedRef.current = focusedCallId;
  const dismissedIdsRef = useRef(new Set());
  const backoffAttemptsRef = useRef(0);
  const pollTickRef = useRef(0);
  const summaryPollCountsRef = useRef({});
  const inflightRef = useRef(false);
  const timerRef = useRef(null);
  const lastCompletedNotifiedRef = useRef(new Set());
  const onCallCompletedRef = useRef(onCallCompleted);
  onCallCompletedRef.current = onCallCompleted;

  useEffect(() => {
    writeUiPref({ focusedCallId, minimized });
  }, [focusedCallId, minimized]);

  // Keep legacy activeCall.js event listeners in sync for any older consumer
  const broadcastActiveLegacy = useCallback((nextMap, focusId) => {
    const primary = (focusId && nextMap[focusId]) || Object.values(nextMap).find((c) => !isTerminalCallState(c.state)) || null;
    if (!primary || primary.localOnly || !primary.callId) return;
    saveActiveCallMeta({
      callId: primary.callId,
      customerName: primary.customerName || '',
      phone: primary.userPhoneNumber || '',
      scriptName: primary.scriptName || '',
      startedAt: primary.startedAt || '',
      companyId: primary.companyId || '',
      companyName: primary.companyName || '',
      agentName: primary.agentName || '',
      step: primary.state
    }, primary.companyId);
  }, []);

  const refreshActiveCalls = useCallback(async ({ silent = true, forceSyncAttempts = false } = {}) => {
    if (!user || !getToken() || inflightRef.current) return null;
    inflightRef.current = true;
    if (!silent) setReconciling(true);

    try {
      const currentEntries = Object.values(callsMapRef.current);
      const hasNonTerminal = currentEntries.some((c) => c.callId && !c.localOnly && !isTerminalCallState(c.state));
      const trackedIds = currentEntries
        .filter((c) => c.callId && !c.localOnly && (!isTerminalCallState(c.state) || (c.state === 'completed' && !c.summaryReady && (summaryPollCountsRef.current[c.callId] || 0) < MAX_SUMMARY_POLL_ATTEMPTS)))
        .map((c) => c.callId);

      // Single lightweight request: `?sync=1` triggers the server-side single-flight active-call
      // reconciliation (one narrow-window Sarvam /attempts request per unique app, zero idle overhead).
      const params = new URLSearchParams();
      if (trackedIds.length) params.set('includeRecentIds', trackedIds.slice(0, 12).join(','));
      if (forceSyncAttempts || hasNonTerminal) params.set('sync', '1');
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await apiFetch(`/api/calls/active${qs}`, { retryOnNetworkError: false });
      if (res?.lifecycleCapabilities) setLifecycleCapabilities(res.lifecycleCapabilities);

      const serverRows = [...(res?.calls || []), ...(res?.recentCalls || [])];
      const serverById = new Map(serverRows.map((r) => [r.callId, r]));

      setCallsMap((prev) => {
        const next = { ...prev };
        let changed = false;

        // Clear any pending local-only initiation placeholder once a real server call appears for the same phone/company
        const serverPhones = new Set(serverRows.map((r) => `${r.companyId}|${String(r.userPhoneNumber || '').replace(/\D/g, '').slice(-10)}`));
        for (const [key, item] of Object.entries(next)) {
          if (item.localOnly && item.state === 'reconnecting' && item.errorInfo?.ambiguous) {
            const matchKey = `${item.companyId}|${String(item.userPhoneNumber || '').replace(/\D/g, '').slice(-10)}`;
            if (serverPhones.has(matchKey)) {
              delete next[key];
              changed = true;
            }
          }
        }

        for (const row of serverRows) {
          if (!row?.callId) continue;
          if (dismissedIdsRef.current.has(row.callId) && isTerminalCallState(normalizeCallState(row.status, row.transferStatus))) {
            continue;
          }
          const prevEntry = next[row.callId] || null;
          const merged = buildRecordFromServer(row, prevEntry);
          next[row.callId] = merged;
          changed = true;

          if (merged.state === 'completed' && !merged.summaryReady) {
            summaryPollCountsRef.current[row.callId] = (summaryPollCountsRef.current[row.callId] || 0) + 1;
          }
          if (isTerminalCallState(merged.state) && prevEntry && !isTerminalCallState(prevEntry.state)) {
            if (!lastCompletedNotifiedRef.current.has(merged.callId)) {
              lastCompletedNotifiedRef.current.add(merged.callId);
              onCallCompletedRef.current?.(merged);
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('calling-studio:call-updated', { detail: merged }));
              }
            }
          }
        }

        // Preserve any tracked active call that didn't come back (e.g. transiently inaccessible)
        for (const [key, entry] of Object.entries(next)) {
          if (!entry.localOnly && !isTerminalCallState(entry.state) && !serverById.has(entry.callId)) {
            next[key] = { ...entry, reconnecting: true, syncWarning: 'Waiting for updated call status from server.' };
            changed = true;
          }
        }

        if (changed) {
          // If no call is currently focused and a recovered active call arrived (e.g. after page refresh), restore it minimized
          if (!focusedRef.current) {
            const firstActive = Object.values(next).find((c) => !isTerminalCallState(c.state));
            if (firstActive) {
              setFocusedCallId(firstActive.callId);
              setMinimized(true);
            }
          }
          broadcastActiveLegacy(next, focusedRef.current);
          return next;
        }
        return prev;
      });

      backoffAttemptsRef.current = 0;
      setPollError('');
      return res;
    } catch (err) {
      backoffAttemptsRef.current = Math.min(backoffAttemptsRef.current + 1, 5);
      setPollError(err?.status === 401 || err?.status === 403
        ? 'Session cannot access active call status right now.'
        : 'Waiting for call status — retrying automatically.');
      // Preserve last confirmed state and never falsely mark completed/failed on network outage
      setCallsMap((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const [key, entry] of Object.entries(next)) {
          if (!isTerminalCallState(entry.state) && !entry.localOnly) {
            next[key] = { ...entry, reconnecting: true, syncWarning: 'Connection interrupted — keeping last confirmed status.' };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      return null;
    } finally {
      inflightRef.current = false;
      if (!silent) setReconciling(false);
    }
  }, [user, broadcastActiveLegacy]);

  // Clear state cleanly on logout
  useEffect(() => {
    if (!user) {
      setCallsMap({});
      setFocusedCallId('');
      setMinimized(false);
      setPollError('');
      dismissedIdsRef.current.clear();
      summaryPollCountsRef.current = {};
      return;
    }
    refreshActiveCalls({ silent: true });
  }, [user?.userId, refreshActiveCalls]);

  // Reconcile immediately when tab returns to foreground or browser reconnects
  useEffect(() => {
    if (!user) return undefined;
    const handleOnline = () => {
      backoffAttemptsRef.current = 0;
      refreshActiveCalls({ silent: true, forceSyncAttempts: true });
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshActiveCalls({ silent: true });
      }
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [user, refreshActiveCalls]);

  // Bounded polling ONLY while there is an active call or pending post-call summary processing
  const hasNonTerminalWork = useMemo(() => (
    Object.values(callsMap).some((c) => !c.localOnly && !isTerminalCallState(c.state))
    || Object.values(callsMap).some((c) => c.localOnly && c.errorInfo?.ambiguous)
  ), [callsMap]);
  const hasSummaryWork = useMemo(() => (
    Object.values(callsMap).some((c) => (
      !c.localOnly && c.state === 'completed' && !c.summaryReady && (summaryPollCountsRef.current[c.callId] || 0) < MAX_SUMMARY_POLL_ATTEMPTS
    ))
  ), [callsMap]);
  const hasPollingWork = hasNonTerminalWork || hasSummaryWork;

  const hasAwaitingOnly = useMemo(() => (
    hasNonTerminalWork && Object.values(callsMap).every((c) => isTerminalCallState(c.state) || c.awaitingFinalStatus)
  ), [callsMap, hasNonTerminalWork]);

  useEffect(() => {
    if (!user || !hasPollingWork) return undefined;
    let cancelled = false;

    const scheduleNext = () => {
      if (cancelled) return;
      const baseMs = document.visibilityState === 'visible'
        ? (hasNonTerminalWork && !hasAwaitingOnly ? VISIBLE_ACTIVE_POLL_MS : (hasAwaitingOnly ? HIDDEN_POLL_MS : VISIBLE_SUMMARY_POLL_MS))
        : HIDDEN_POLL_MS;
      const delayMs = backoffAttemptsRef.current > 0
        ? Math.min(MAX_BACKOFF_MS, 4_000 * (2 ** (backoffAttemptsRef.current - 1)))
        : baseMs;
      timerRef.current = setTimeout(async () => {
        if (cancelled) return;
        pollTickRef.current += 1;
        await refreshActiveCalls({ silent: true });
        scheduleNext();
      }, delayMs);
    };

    scheduleNext();
    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [user, hasPollingWork, hasNonTerminalWork, hasAwaitingOnly, refreshActiveCalls]);

  const beginInitiating = useCallback((context = {}) => {
    const tempId = `local-init-${Date.now()}`;
    const entry = {
      callId: tempId,
      tempId,
      localOnly: true,
      companyId: context.companyId || company?.companyId || '',
      companyName: context.companyName || company?.name || '',
      customerAccountId: context.customerAccountId || company?.customerAccountId || '',
      agentId: context.agentId || '',
      agentName: context.agentName || company?.agentName || '',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'initiating',
      state: 'initiating',
      lastConfirmedState: 'initiating',
      observedStates: ['initiating'],
      hadConfirmedConnection: false,
      scriptId: context.scriptId || '',
      scriptName: context.scriptName || '',
      scriptVersionId: context.scriptVersionId || '',
      appVersion: context.appVersion != null ? String(context.appVersion) : '',
      userPhoneNumber: context.phone || '',
      agentPhoneNumber: context.agentPhoneNumber || '',
      customerId: context.customerId || '',
      leadId: context.leadId || '',
      customerName: context.customerName || '',
      startedAt: new Date().toISOString(),
      answeredAt: '',
      connectedAt: '',
      endedAt: '',
      durationSeconds: 0,
      failureReason: '',
      reconnecting: false,
      errorInfo: null,
      termination: lifecycleCapabilities.termination || DEFAULT_TERMINATION_CAPABILITY
    };
    setCallsMap((prev) => ({ ...prev, [tempId]: entry }));
    setFocusedCallId(tempId);
    setMinimized(false);
    return tempId;
  }, [company, lifecycleCapabilities.termination]);

  const markInitiated = useCallback((tempId, serverRes = {}, context = {}) => {
    const call = serverRes?.call || {};
    const callId = call.callId || serverRes?.callId || '';
    if (!callId) return '';
    dismissedIdsRef.current.delete(callId);
    const merged = buildRecordFromServer({
      ...call,
      callId,
      attemptId: serverRes?.attemptId || call.attemptId || '',
      companyId: call.companyId || context.companyId || company?.companyId || '',
      companyName: context.companyName || company?.name || '',
      agentName: call.agentName || context.agentName || company?.agentName || '',
      scriptName: call.scriptName || context.scriptName || '',
      scriptVersionId: call.scriptVersionId || context.scriptVersionId || '',
      appVersion: call.appVersion || context.appVersion || '',
      agentPhoneNumber: serverRes?.agentPhoneNumber || call.agentPhoneNumber || context.agentPhoneNumber || '',
      userPhoneNumber: serverRes?.userPhoneNumber || call.userPhoneNumber || context.phone || '',
      customerName: context.customerName || call.customerName || '',
      leadId: call.leadId || context.leadId || '',
      status: call.status || serverRes?.status || 'initiated',
      termination: lifecycleCapabilities.termination || DEFAULT_TERMINATION_CAPABILITY
    }, { observedStates: ['initiating'] });

    setCallsMap((prev) => {
      const next = { ...prev };
      if (tempId) delete next[tempId];
      next[callId] = merged;
      broadcastActiveLegacy(next, callId);
      return next;
    });
    setFocusedCallId(callId);
    setMinimized(false);
    pollTickRef.current = 0;
    return callId;
  }, [company, lifecycleCapabilities.termination, broadcastActiveLegacy]);

  const markInitiationError = useCallback((tempId, err, context = {}) => {
    const info = classifyCallError(err);
    setCallsMap((prev) => {
      const next = { ...prev };
      const existing = tempId ? next[tempId] : null;
      if (!existing) return prev;
      next[tempId] = {
        ...existing,
        localOnly: true,
        state: info.ambiguous ? 'reconnecting' : 'failed',
        status: info.ambiguous ? 'reconnecting' : 'failed',
        reconnecting: info.ambiguous,
        endedAt: info.ambiguous ? '' : new Date().toISOString(),
        failureReason: info.message,
        errorInfo: info,
        observedStates: mergeObservedStates(existing.observedStates, info.ambiguous ? '' : 'failed'),
        companyName: existing.companyName || context.companyName || company?.name || ''
      };
      return next;
    });
    if (info.ambiguous) {
      refreshActiveCalls({ silent: true, forceSyncAttempts: true });
    }
    return info;
  }, [company?.name, refreshActiveCalls]);

  const minimizeCall = useCallback(() => {
    setMinimized(true);
  }, []);

  const expandCall = useCallback((callId = '') => {
    if (callId) setFocusedCallId(callId);
    setMinimized(false);
  }, []);

  const dismissCall = useCallback((callId = '') => {
    const targetId = callId || focusedRef.current;
    if (!targetId) return;
    const target = callsMapRef.current[targetId];
    // Never pretend dismissing an active call terminates it; minimize instead
    if (target && !isTerminalCallState(target.state) && !target.localOnly) {
      setMinimized(true);
      return;
    }
    if (target && !target.localOnly) dismissedIdsRef.current.add(targetId);
    setCallsMap((prev) => {
      const next = { ...prev };
      delete next[targetId];
      if (!Object.keys(next).length && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(ACTIVE_CALL_EVENT, { detail: null }));
      }
      return next;
    });
    if (focusedRef.current === targetId) {
      const remaining = Object.keys(callsMapRef.current).filter((id) => id !== targetId);
      setFocusedCallId(remaining[0] || '');
      setMinimized(remaining.length > 0);
    }
  }, []);

  const callsList = useMemo(
    () => Object.values(callsMap).sort((a, b) => Date.parse(b.startedAt || '') - Date.parse(a.startedAt || '')),
    [callsMap]
  );
  const activeCalls = useMemo(() => callsList.filter((c) => !isTerminalCallState(c.state)), [callsList]);
  const focusedCall = useMemo(() => (focusedCallId ? callsMap[focusedCallId] || null : null), [callsMap, focusedCallId]);
  const modalOpen = Boolean(focusedCall && !minimized);
  const terminationCapability = focusedCall?.termination || lifecycleCapabilities?.termination || DEFAULT_TERMINATION_CAPABILITY;

  const value = useMemo(() => ({
    calls: callsList,
    activeCalls,
    focusedCall,
    modalOpen,
    minimized,
    reconciling,
    pollError,
    lifecycleCapabilities,
    terminationCapability,
    beginInitiating,
    markInitiated,
    markInitiationError,
    minimizeCall,
    expandCall,
    dismissCall,
    refreshActiveCalls
  }), [
    callsList, activeCalls, focusedCall, modalOpen, minimized, reconciling, pollError,
    lifecycleCapabilities, terminationCapability,
    beginInitiating, markInitiated, markInitiationError, minimizeCall, expandCall, dismissCall, refreshActiveCalls
  ]);

  return (
    <ActiveCallContext.Provider value={value}>
      {children}
    </ActiveCallContext.Provider>
  );
}

export function useActiveCalls() {
  return useContext(ActiveCallContext);
}
