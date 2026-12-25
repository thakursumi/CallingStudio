import React from 'react';

// Dynamic, company-schema-driven qualification fields.
// Schema: company.profile.qualification.fields = [{ key, label, type, question, options? }]
// Values: flat map { [key]: string }

const INPUT_CLS =
  'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs focus:border-teal-500 focus:outline-none';

export function humanizeKey(key = '') {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function getQualificationSchema(company) {
  const fields = company?.profile?.qualification?.fields;
  return Array.isArray(fields) ? fields.filter((f) => f && f.key) : [];
}

// Schema fields plus any extra keys that exist on the record (humanized).
export function resolveQualificationFields(company, values = {}) {
  const schema = getQualificationSchema(company);
  const known = new Set(schema.map((f) => f.key));
  const archived = new Map((company?.profile?.qualification?.archivedFields || []).map((f) => [f.key, f]));
  const extras = Object.keys(values || {})
    .filter((k) => !known.has(k) && values[k] !== undefined && values[k] !== null && String(values[k]) !== '')
    .map((k) => {
      const field = archived.get(k);
      return { key: k, label: field ? `Archived · ${field.label}` : `Archived · ${humanizeKey(k)}`, type: field?.type || 'text', archived: true };
    });
  return [...schema, ...extras];
}

function displayValue(field, raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return '';
  if (Array.isArray(raw)) return raw.join(', ');
  if (field.type === 'boolean') {
    const v = String(raw).toLowerCase();
    if (['true', 'yes', '1'].includes(v)) return 'Yes';
    if (['false', 'no', '0'].includes(v)) return 'No';
  }
  return String(raw);
}

export function hasQualificationValues(values) {
  return Object.values(values || {}).some((v) => v !== undefined && v !== null && String(v).trim() !== '');
}

export function QualificationFieldsView({ company, values = {}, showEmpty = true, emptyText = 'Not discussed', className = '' }) {
  const fields = resolveQualificationFields(company, values);
  const rows = fields
    .map((f) => ({ f, v: displayValue(f, values?.[f.key]) }))
    .filter((r) => showEmpty || r.v);
  if (!rows.length) {
    return <div className={`text-xs text-slate-500 ${className}`}>No qualification details captured yet.</div>;
  }
  return (
    <dl className={`grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-xs ${className}`}>
      {rows.map(({ f, v }) => (
        <div key={f.key} className="min-w-0">
          <dt className="text-[11px] text-slate-500">{f.label || humanizeKey(f.key)}</dt>
          <dd className="font-semibold text-slate-900 dark:text-white break-words">{v || <span className="font-normal text-slate-400">{emptyText}</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

export function QualificationFieldsForm({ company, values = {}, onChange, disabled = false, className = '' }) {
  const fields = getQualificationSchema(company);
  if (!fields.length) return null;
  const set = (key, val) => onChange?.({ ...(values || {}), [key]: val });
  return (
    <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${className}`}>
      {fields.map((f) => {
        const id = `qf-${f.key}`;
        const val = values?.[f.key] ?? '';
        let control;
        if (f.type === 'multi_select' && Array.isArray(f.options) && f.options.length) {
          const selected = Array.isArray(val) ? val : (val ? String(val).split(',').map((item) => item.trim()).filter(Boolean) : []);
          control = (
            <select id={id} disabled={disabled} multiple value={selected} onChange={(e) => set(f.key, Array.from(e.target.selectedOptions, (option) => option.value))} className={`${INPUT_CLS} min-h-20`}>
              {f.options.map((o) => {
                const ov = typeof o === 'object' ? o.value : o;
                const ol = typeof o === 'object' ? o.label || o.value : o;
                return <option key={ov} value={ov}>{ol}</option>;
              })}
            </select>
          );
        } else if (f.type === 'select' && Array.isArray(f.options) && f.options.length) {
          control = (
            <select id={id} disabled={disabled} value={val} onChange={(e) => set(f.key, e.target.value)} className={INPUT_CLS}>
              <option value="">Select…</option>
              {f.options.map((o) => {
                const ov = typeof o === 'object' ? o.value : o;
                const ol = typeof o === 'object' ? o.label || o.value : o;
                return <option key={ov} value={ov}>{ol}</option>;
              })}
            </select>
          );
        } else if (f.type === 'boolean') {
          control = (
            <select id={id} disabled={disabled} value={val} onChange={(e) => set(f.key, e.target.value)} className={INPUT_CLS}>
              <option value="">Not discussed</option>
              <option value="true">Yes</option>
              <option value="false">No</option>
            </select>
          );
        } else if (f.type === 'long_text') {
          control = <textarea id={id} disabled={disabled} rows={3} value={val} placeholder={f.question || ''} onChange={(e) => set(f.key, e.target.value)} className={INPUT_CLS} />;
        } else {
          const type = ['number', 'currency'].includes(f.type) ? 'number' : f.type === 'date' ? 'date' : 'text';
          control = (
            <input id={id} disabled={disabled} type={type} step={f.type === 'currency' ? '0.01' : undefined} value={val} placeholder={f.question || ''} onChange={(e) => set(f.key, e.target.value)} className={INPUT_CLS} />
          );
        }
        return (
          <label key={f.key} htmlFor={id} className="block space-y-1">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">{f.label || humanizeKey(f.key)}</span>
            {control}
          </label>
        );
      })}
    </div>
  );
}

// Collapsed, archived legacy property block. Renders nothing unless values exist.
const LEGACY_LABELS = {
  budget: 'Budget', budgetText: 'Budget', propertyType: 'Property type', requiredPlotSize: 'Plot size', plotSize: 'Plot size',
  preferredPropertyLocation: 'Preferred location', preferredLocation: 'Preferred location', buyingPurpose: 'Buying purpose',
  preferredVisitTime: 'Preferred appointment time', purchaseTimeline: 'Purchase timeline', propertyReferenceId: 'Reference ID',
  rateQuoted: 'Rate quoted', rateUnit: 'Rate unit', rateSource: 'Rate source', referralSource: 'Referral source',
  referredBy: 'Referred by', amenitiesOrFeaturesRequested: 'Requested features'
};

export function LegacyPropertyDetails({ record = {}, keys = Object.keys(LEGACY_LABELS), className = '' }) {
  const rows = keys
    .map((k) => [k, record?.[k]])
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '' && typeof v !== 'object');
  if (!rows.length) return null;
  return (
    <details className={`rounded-xl border border-slate-200 dark:border-slate-700 p-3 text-xs ${className}`}>
      <summary className="cursor-pointer font-semibold text-slate-500">Legacy property details (archived)</summary>
      <dl className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt className="text-[11px] text-slate-500">{LEGACY_LABELS[k] || humanizeKey(k)}</dt>
            <dd className="font-semibold text-slate-900 dark:text-white">{String(v)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export default QualificationFieldsForm;
