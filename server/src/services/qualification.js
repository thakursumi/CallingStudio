import { qualificationFieldsFor, templateFor } from './industryTemplates.js';

/**
 * Contract for lead qualification across the app.
 *  - A company's schema = profile.qualification.fields (or generated from its industry).
 *  - Answers are stored per lead / per call analysis as a flat map: { [fieldKey]: string }.
 *  - Old property-specific lead columns stay in the database untouched (historical data);
 *    they are simply no longer collected or shown for new work.
 */
export function companyIdOf(store) {
  return typeof store?.activeCompanyId === 'function' ? store.activeCompanyId() : null;
}

export function getCompanyQualification({ store } = {}) {
  const registry = store?.registry;
  const companyId = companyIdOf(store);
  const rec = registry && companyId ? registry.getRecord(companyId) : null;
  const profile = rec?.profile || {};
  const template = templateFor(profile);
  const legacyArchivedAt = profile.initialized?.legacyArchivedAt || '';
  const legacyDefaultCompatibility = companyId === 'company-m2w'
    && !legacyArchivedAt
    && !profile.description
    && !profile.industry
    && !(profile.services || []).length
    && !(profile.products || []).length;
  return {
    companyId,
    companyName: rec?.name || '',
    industry: profile.industry || template.label,
    industryKey: profile.industryKey || template.id,
    legacyArchivedAt,
    // The default workspace keeps legacy analysis until migration 002 stamps its cutoff.
    legacyCommercialEnabled: !companyId || legacyDefaultCompatibility,
    consultationLabel: template.consultationLabel,
    fields: qualificationFieldsFor(profile)
  };
}

/** Keep only known keys, trimmed and length-limited. Unknown keys are dropped (never trusted from the LLM). */
export function normalizeQualification(fields = [], raw = {}) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const field of fields) {
    const value = raw[field.key];
    if (value === undefined || value === null) continue;
    if (field.type === 'multi_select') {
      const values = (Array.isArray(value) ? value : String(value).split(',')).map((item) => String(item).trim().slice(0, 60)).filter(Boolean);
      const unique = [...new Set(values)].slice(0, 12);
      if (!unique.length) continue;
      if (field.options?.length && unique.some((item) => !field.options.includes(item))) continue;
      out[field.key] = unique;
      continue;
    }
    const text = String(value).trim().slice(0, field.type === 'long_text' ? 2000 : 300);
    if (!text) continue;
    if (field.type === 'select' && field.options?.length && !field.options.includes(text)) continue;
    out[field.key] = text;
  }
  return out;
}

/** JSON-schema-ish instruction block for the post-call extraction prompt. */
export function buildQualificationExtractionBlock(fields = []) {
  if (!fields.length) return '';
  const lines = fields.map((f) => `  "${f.key}": ${f.type === 'multi_select' ? 'string[]' : 'string'}  // ${f.label}${f.options?.length ? ` (one or more of: ${f.options.join(', ')})` : ''}; empty if the customer did not say`);
  return `"qualification": {\n${lines.join('\n')}\n}`;
}

export function qualificationCompleteness(fields = [], answers = {}) {
  const asked = fields.filter((f) => f.key !== 'consultationStatus');
  const filled = asked.filter((f) => Array.isArray(answers?.[f.key])
    ? answers[f.key].length > 0
    : String(answers?.[f.key] || '').trim()).length;
  return { filled, total: asked.length };
}
