import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Lock,
  PlayCircle,
  RefreshCw,
  Save,
  ShieldAlert
} from 'lucide-react';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { Card, CardHeader, FriendlyErrorNotice, StatusNotice, StatusPill } from '../UI.jsx';
import {
  HUMAN_TRANSFER_TRIGGER_ITEMS,
  UNANSWERED_TRANSFER_CHOICES,
  humanizeError
} from '../../lib/friendlyErrors.js';

export default function HumanTransferCard({ agent, user, uiMode = 'simple', onAgentUpdated = null }) {
  const role = user?.role || 'agent';
  const isAdmin = role === 'admin';
  const canEditRules = isAdmin || role === 'manager';
  const isAdvanced = uiMode === 'advanced';

  const [state, setState] = useState(null);
  const [form, setForm] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testReport, setTestReport] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState(null);

  const hydrateFromState = useCallback((res) => {
    setState(res);
    const cfg = res?.config || {};
    setForm({
      enabled: Boolean(cfg.enabled),
      triggers: Array.isArray(cfg.triggers) && cfg.triggers.length ? cfg.triggers : ['explicit_request'],
      executiveName: cfg.executiveName || 'Senior Sales Executive',
      executivePhone: cfg.executivePhone || '',
      unansweredBehavior: cfg.unansweredBehavior || 'callback_task_and_notify'
    });
  }, []);

  const loadTransferState = useCallback(async () => {
    if (!agent?.agentId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/agents/${agent.agentId}/human-transfer`);
      hydrateFromState(res);
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setLoading(false);
    }
  }, [agent?.agentId, hydrateFromState]);

  useEffect(() => {
    setTestReport(null);
    setNotice('');
    loadTransferState();
  }, [loadTransferState]);

  if (!agent) return null;

  const sarvam = state?.sarvamStatus || {};
  const syncSummary = state?.syncSummary || {};

  const toggleTrigger = (triggerId) => {
    if (!canEditRules) return;
    setForm((prev) => {
      const has = prev.triggers.includes(triggerId);
      const next = has ? prev.triggers.filter((t) => t !== triggerId) : [...prev.triggers, triggerId];
      return { ...prev, triggers: next.length > 0 ? next : ['explicit_request'] };
    });
    setNotice('');
  };

  const handleSaveSettings = async () => {
    if (!canEditRules || !form) return;
    setSaving(true);
    setError(null);
    setNotice('');
    try {
      const payload = {
        enabled: Boolean(form.enabled),
        triggers: form.triggers,
        executiveName: form.executiveName.trim(),
        unansweredBehavior: form.unansweredBehavior
      };
      if (isAdmin) {
        payload.executivePhone = form.executivePhone.trim();
      }
      const res = await apiFetch(`/api/agents/${agent.agentId}/human-transfer`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      hydrateFromState(res);

      // Sync to Sarvam Draft immediately ONLY if the Sarvam admin session is currently connected
      if (isAdmin && res?.sarvamStatus?.connected) {
        const syncRes = await apiFetch(`/api/agents/${agent.agentId}/human-transfer/sync-sarvam`, {
          method: 'POST',
          body: JSON.stringify({ dryRun: false })
        });
        if (syncRes.state) hydrateFromState(syncRes.state);
        onAgentUpdated?.();
        setNotice(
          syncRes.ok
            ? `Saved in CRM and synced to Sarvam Draft. Click Publish Changes in the header when ready to update live calls.`
            : (syncRes.error || 'Saved in CRM. Sync to Sarvam did not complete yet.')
        );
      } else {
        onAgentUpdated?.();
        setNotice(
          isAdmin
            ? 'Transfer settings saved in CRM. Click Publish Changes in the header (and sign in to Sarvam if prompted) to update live calls.'
            : 'Transfer settings saved in CRM. Ask an Administrator to publish changes to live calls.'
        );
      }
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTestTransfer = async () => {
    setTesting(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/agents/${agent.agentId}/human-transfer/test`, {
        method: 'POST',
        body: JSON.stringify({ confirmLiveTestCall: false, scenario: 'explicit_human_request' })
      });
      setTestReport(res);
      if (res.state) hydrateFromState(res.state);
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setTesting(false);
    }
  };

  // Single, honest, non-contradictory status message
  const liveVersionNum = sarvam.deploymentVersion ?? syncSummary.lastConfirmedLiveVersion;
  const statusBanner = (() => {
    if (!form?.enabled) {
      return { tone: 'slate', label: 'Call Transfer Disabled', detail: 'AI handles enquiries and schedules callbacks instead of forwarding calls.' };
    }
    if (sarvam.connected && syncSummary.status === 'synced_to_sarvam') {
      return {
        tone: 'emerald',
        label: `Ready & Synced${liveVersionNum ? ` (Live v${liveVersionNum})` : ''}`,
        detail: `Transfers route to ${form.executiveName}${form.executivePhone ? ` (${form.executivePhone})` : ''}.`
      };
    }
    if (syncSummary.requiresSarvamReconnect) {
      return {
        tone: 'teal',
        label: `Saved in CRM${liveVersionNum ? ` · Live v${liveVersionNum}` : ''}`,
        detail: syncSummary.lastConfirmedSyncAt
          ? `Last verified on Sarvam on ${formatDateTime(syncSummary.lastConfirmedSyncAt)}. Reconnect your Sarvam Admin session inside Publish Changes to sync any new transfer edits.`
          : 'Saved locally in CRM. Sign in to Sarvam inside Publish Changes to push transfer updates to live calls.'
      };
    }
    return {
      tone: 'amber',
      label: 'Saved in CRM — Pending Publish',
      detail: 'Click Save Settings and then Publish Changes in the header to apply updates to live calls.'
    };
  })();

  return (
    <Card>
      <CardHeader
        title="Human Call Transfer"
        subtitle="Forward callers directly to a senior sales executive on the configured number when requested."
        action={
          form && (
            <label className={`inline-flex items-center gap-2 text-xs font-semibold ${canEditRules ? 'cursor-pointer text-slate-800 dark:text-slate-100' : 'text-slate-400'}`}>
              <input
                type="checkbox"
                checked={form.enabled}
                disabled={!canEditRules}
                onChange={(e) => {
                  setForm((p) => ({ ...p, enabled: e.target.checked }));
                  setNotice('');
                }}
                className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
              />
              Enable Call Transfer
            </label>
          )
        }
      />

      <div className="p-5 space-y-5 text-xs">
        {error && <FriendlyErrorNotice error={error} showAdvanced={isAdvanced} onDismiss={() => setError(null)} />}
        {notice && <StatusNotice type="success">{notice}</StatusNotice>}

        {/* Single Honest Status Strip (Zero Contradictory Pills) */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone={statusBanner.tone}>{statusBanner.label}</StatusPill>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300">{statusBanner.detail}</p>
          </div>
          <button
            type="button"
            onClick={loadTransferState}
            disabled={loading}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-teal-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {loading && !form ? (
          <div className="text-slate-500 py-4">Loading call transfer settings...</div>
        ) : form && (
          <div className="space-y-5">
            {/* Executive Name & Phone */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block font-bold text-slate-800 dark:text-slate-200">Executive Name</label>
                <input
                  type="text"
                  disabled={!canEditRules}
                  value={form.executiveName}
                  onChange={(e) => { setForm((p) => ({ ...p, executiveName: e.target.value })); setNotice(''); }}
                  placeholder="e.g., Senior Sales Executive"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-xs disabled:opacity-60"
                />
              </div>

              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-200">
                  Executive Phone Number
                  {!isAdmin && <Lock className="w-3.5 h-3.5 text-slate-400" />}
                </label>
                <input
                  type="tel"
                  disabled={!isAdmin}
                  value={form.executivePhone}
                  onChange={(e) => { setForm((p) => ({ ...p, executivePhone: e.target.value })); setNotice(''); }}
                  placeholder="+91XXXXXXXXXX"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-xs font-mono disabled:opacity-60"
                />
                {!isAdmin && (
                  <p className="text-[11px] text-slate-500">Only administrators can view or change the forwarding phone number.</p>
                )}
              </div>
            </div>

            {/* When to Transfer */}
            <div className="space-y-2">
              <div className="font-bold text-slate-800 dark:text-slate-200">When to Transfer</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {HUMAN_TRANSFER_TRIGGER_ITEMS.map((item) => {
                  const checked = form.triggers.includes(item.id);
                  return (
                    <label
                      key={item.id}
                      className={`flex items-start gap-2.5 p-3 rounded-xl border transition ${
                        checked
                          ? 'border-teal-300 bg-teal-50/50 dark:border-teal-800 dark:bg-teal-950/30'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950'
                      } ${canEditRules ? 'cursor-pointer' : 'opacity-70'}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!canEditRules}
                        onChange={() => toggleTrigger(item.id)}
                        className="mt-0.5 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                      />
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-white">{item.label}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{item.helper}</div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* If Executive Is Unavailable */}
            <div className="space-y-1.5 max-w-md">
              <label className="block font-bold text-slate-800 dark:text-slate-200">If Executive Is Unavailable</label>
              <select
                disabled={!canEditRules}
                value={form.unansweredBehavior}
                onChange={(e) => { setForm((p) => ({ ...p, unansweredBehavior: e.target.value })); setNotice(''); }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-xs disabled:opacity-60"
              >
                {UNANSWERED_TRANSFER_CHOICES.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500">
                If the transfer is unanswered or fails, the CRM automatically logs a callback task in Follow-ups without marking the transfer connected.
              </p>
            </div>

            {/* Test Transfer & Save Settings */}
            <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                disabled={testing}
                onClick={handleTestTransfer}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 disabled:opacity-50"
              >
                <PlayCircle className="w-4 h-4 text-teal-600" />
                {testing ? 'Checking...' : 'Test Transfer'}
              </button>

              {canEditRules && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSaveSettings}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-semibold disabled:opacity-50"
                >
                  <Save className="w-4 h-4" />
                  {saving ? 'Saving...' : 'Save Settings'}
                </button>
              )}
            </div>

            {testReport && (
              <div className={`rounded-xl border p-3.5 space-y-1.5 ${testReport.ready ? 'border-emerald-200 bg-emerald-50/50 text-emerald-900' : 'border-amber-200 bg-amber-50/60 text-amber-900'}`}>
                <div className="font-bold flex items-center gap-1.5">
                  {testReport.ready ? <CheckCircle2 className="w-4 h-4 text-emerald-600" /> : <ShieldAlert className="w-4 h-4 text-amber-600" />}
                  {testReport.summary || (testReport.ready ? 'Transfer readiness check passed' : 'Transfer readiness check needs attention')}
                </div>
                {Array.isArray(testReport.checks) && (
                  <ul className="space-y-1 text-[11px] pl-1">
                    {testReport.checks.map((c, idx) => (
                      <li key={idx} className="flex items-center gap-1.5">
                        <span>{c.passed ? '✓' : '•'}</span>
                        <span><strong>{c.label}:</strong> {c.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
