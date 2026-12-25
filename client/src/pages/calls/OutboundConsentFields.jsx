import { useState } from 'react';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { EMPTY_CONSENT_EVIDENCE, outboundConsentEvidence } from '../../lib/outboundForm.js';
import { humanizeError } from '../../lib/friendlyErrors.js';
import { FriendlyErrorNotice } from '../../components/UI.jsx';

const INPUT = 'w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs';
const SOURCES = [
  ['customer_enquiry', 'Customer enquiry'],
  ['written_opt_in', 'Written opt-in'],
  ['recorded_opt_in', 'Recorded opt-in'],
  ['carrier_consent', 'Carrier consent record']
];

export function OutboundConsentFields({ value, onChange, action }) {
  const sources = action === 'renewed' ? SOURCES.slice(1) : SOURCES;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {action !== 'revoked' && (
        <label className="block space-y-1">
          <span className="font-semibold">Consent source</span>
          <select className={INPUT} value={value.source} onChange={(event) => onChange('source', event.target.value)}>
            <option value="">Choose a source</option>
            {sources.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      )}
      <label className="block space-y-1">
        <span className="font-semibold">Evidence reference</span>
        <input
          className={INPUT}
          value={value.reference}
          maxLength={240}
          placeholder="e.g. enquiry or consent record ID"
          onChange={(event) => onChange('reference', event.target.value)}
        />
      </label>
      <label className="block space-y-1">
        <span className="font-semibold">{action === 'revoked' ? 'Withdrawal date and time' : 'Consent date and time'}</span>
        <input className={INPUT} type="datetime-local" value={value.occurredAt} onChange={(event) => onChange('occurredAt', event.target.value)} />
      </label>
    </div>
  );
}

export function OutboundPreferenceReview({ destination, eligibility, onSaved }) {
  const renewing = Boolean(eligibility.reviewKey);
  const action = renewing ? 'renewed' : 'revoked';
  const [evidence, setEvidence] = useState(() => ({
    ...EMPTY_CONSENT_EVIDENCE,
    source: renewing ? '' : 'customer_opt_out'
  }));
  const [verified, setVerified] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const verifiedRecord = outboundConsentEvidence(evidence);
  const restrictionDates = [
    ...(eligibility.restrictions || []).map(({ recordedAt }) => recordedAt),
    eligibility.revokedAt
  ].map((value) => Date.parse(value)).filter(Number.isFinite);
  const lastRestriction = restrictionDates.length ? new Date(Math.max(...restrictionDates)).toISOString() : '';

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/telephony/outbound/preferences', {
        method: 'POST',
        retryOnNetworkError: false,
        body: JSON.stringify({
          ...destination,
          destinationToken: eligibility.destinationToken,
          action,
          reviewKey: eligibility.reviewKey,
          verifiedEvidence: verified,
          evidence: verifiedRecord
        })
      });
      onSaved(action);
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <details className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
      <summary className="cursor-pointer font-semibold text-teal-700 dark:text-teal-300">
        {renewing ? 'Record renewed permission' : 'Record consent withdrawal'}
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-slate-600 dark:text-slate-300">
          {renewing
            ? 'Verify evidence that this customer later asked to receive calls from this business at this number.'
            : 'Record the customer’s request to stop receiving calls at this number.'}
        </p>
        {renewing && lastRestriction && <p>Latest recorded restriction {formatDateTime(lastRestriction)}.</p>}
        <OutboundConsentFields
          value={evidence}
          action={action}
          onChange={(field, value) => {
            setEvidence((record) => ({ ...record, [field]: value }));
            setVerified(false);
            setError(null);
          }}
        />
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={verified} onChange={(event) => setVerified(event.target.checked)} />
          I verified the referenced evidence for {eligibility.destination}.
        </label>
        {error && <FriendlyErrorNotice error={error} onDismiss={() => setError(null)} />}
        <button
          type="button"
          className="rounded-lg bg-teal-600 px-3 py-2 font-semibold text-white disabled:opacity-45"
          disabled={saving || !verified || !verifiedRecord}
          onClick={save}
        >
          {saving ? 'Saving…' : 'Save and recheck permission'}
        </button>
      </div>
    </details>
  );
}
