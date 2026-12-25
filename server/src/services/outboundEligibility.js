import { createHash, createHmac, randomUUID } from 'node:crypto';
import { maskPhoneForRole, normalizeOutboundPhone, outboundRecordPhone } from '../utils/phone.js';
import { hasDocumentedCallConsent, storedCallRestriction } from '../utils/contactPermission.js';
import { isWithinCallingHours } from '../utils/callingHours.js';

const CALL_PURPOSE = 'company outbound voice calls';

export function outboundError(code, message, statusCode = 403) {
  return Object.assign(new Error(message), { code, statusCode });
}

export async function readOutboundContacts(store, options) {
  const { leads, customers, memories, permissions } = await store.readOutboundContactRecords(options);
  const byPhone = new Map();
  const customerPhones = new Map(customers.map((row) => [row.customerId, outboundRecordPhone(row)]));
  const group = (records, key, phoneOf = outboundRecordPhone) => {
    for (const record of records) {
      const phone = phoneOf(record);
      if (!phone) continue;
      if (!byPhone.has(phone)) byPhone.set(phone, { leads: [], customers: [], memories: [] });
      byPhone.get(phone)[key].push(record);
    }
  };
  group(leads, 'leads');
  group(customers, 'customers');
  group(memories, 'memories', (record) => {
    if (String(record.normalizedPhone || '').trim()) return outboundRecordPhone(record);
    return customerPhones.get(record.customerId);
  });
  return {
    byPhone,
    leadsById: new Map(leads.map((lead) => [lead.leadId, lead])),
    permissions: new Map(permissions.map((entry) => [entry.normalizedPhone, entry.history.at(-1)])),
    conflictingCustomerPhones: new Set(customers
      .filter((row) => row.normalizedPhone && row.normalizedPhone !== customerPhones.get(row.customerId))
      .map((row) => row.normalizedPhone))
  };
}

export function getOutboundContactPermission(contacts, phone, selectedLead = null) {
  const { leads = [], customers = [], memories = [] } = contacts.byPhone.get(phone) || {};
  const customer = customers.find((row) => row.normalizedPhone === phone) || customers[0] || null;
  const lead = selectedLead || leads.find((row) => !row.archived && row.leadId === customer?.leadId) ||
    leads.find((row) => !row.archived) || null;
  const memory = memories.find((row) => row.customerId === customer?.customerId) || null;
  const latest = contacts.permissions.get(phone);
  const reviewed = new Set(latest?.action === 'renewed' ? latest.reviewedRestrictions : []);
  const restrictions = [];
  for (const [type, records, idField] of [
    ['lead', leads, 'leadId'], ['customer', customers, 'customerId'], ['memory', memories, 'memoryId']
  ]) {
    for (const record of records) {
      const status = storedCallRestriction(record);
      if (!status) continue;
      const id = `${type}:${record[idField]}:${record.outboundOptOutId || 'legacy'}`;
      if (!reviewed.has(id)) {
        restrictions.push({ id, type, status, at: record.outboundOptOutAt || record.updatedAt || record.createdAt });
      }
    }
  }
  const isRevoked = latest?.action === 'revoked' || restrictions.some((row) => row.status === 'revoked');
  const optOutStatus = isRevoked ? 'revoked' : restrictions.length ? 'opted_out' : '';
  const hasAuditConsent = latest?.action === 'confirmed' || latest?.action === 'renewed';
  return {
    phone, lead, customer, memory, restrictions, latest, optOutStatus,
    customerConflict: contacts.conflictingCustomerPhones.has(phone),
    consentOnFile: !optOutStatus && (hasAuditConsent || hasDocumentedCallConsent(lead))
  };
}

async function resolveDestination({ store, input }) {
  const manualPhone = input.phone ? normalizeOutboundPhone(input.phone) : '';
  if ((input.phone || !input.leadId) && !manualPhone) {
    throw outboundError('INVALID_PHONE_NUMBER', 'Enter a valid Indian number or a complete phone number with its country code.', 400);
  }
  const contacts = await readOutboundContacts(store, { phone: input.leadId ? '' : manualPhone });
  const selectedLead = input.leadId ? contacts.leadsById.get(input.leadId) : null;
  if (input.leadId && (!selectedLead || selectedLead.archived)) {
    throw outboundError('LEAD_NOT_FOUND', 'The selected CRM lead is no longer available for calling.', 404);
  }
  const savedPhone = outboundRecordPhone(selectedLead);
  if (selectedLead && manualPhone && manualPhone !== savedPhone) {
    throw outboundError('OUTBOUND_DESTINATION_MISMATCH', 'The selected customer and typed number differ. Select a customer or use manual entry, then confirm the destination again.', 409);
  }
  const phone = manualPhone || savedPhone;
  if (!phone) throw outboundError('INVALID_PHONE_NUMBER', 'Enter a valid Indian number or a complete phone number with its country code.', 400);
  return getOutboundContactPermission(contacts, phone, selectedLead);
}

function reviewKey(contact) {
  return createHash('sha256').update(JSON.stringify([
    contact.phone, contact.latest?.decisionId || '', contact.restrictions.map(({ id }) => id).sort()
  ])).digest('hex');
}

function checkDestinationToken(config, input, actor, phone) {
  const token = createHmac('sha256', config.jwtSecret)
    .update(JSON.stringify([actor?.userId || '', input.leadId || '', phone]))
    .digest('hex');
  if (input.destinationToken && input.destinationToken !== token) {
    throw outboundError('OUTBOUND_DESTINATION_MISMATCH', 'The saved destination changed. Check the new number before continuing.', 409);
  }
  return token;
}

function checkEvidenceDate(evidence) {
  const occurredAt = Date.parse(evidence.occurredAt);
  if (!Number.isFinite(occurredAt) || occurredAt > Date.now()) {
    throw outboundError('CONSENT_EVIDENCE_INVALID', 'Enter the date and time the customer gave or withdrew permission.', 400);
  }
  return occurredAt;
}

export async function assessOutboundEligibility({ config, store, input, actor, callerPhone }) {
  const contact = await resolveDestination({ store, input });
  const { phone, optOutStatus, consentOnFile } = contact;
  contact.destinationToken = checkDestinationToken(config, input, actor, phone);
  const block = (code, reason, statusCode = 403) => ({ ...contact, eligible: false, code, reason, statusCode });
  if (phone === callerPhone) {
    return block('SELF_DIAL_BLOCKED', 'The destination is the the configured company calling number. Enter the customer’s number.', 400);
  }
  if (optOutStatus === 'revoked') {
    return block('CONSENT_REVOKED', 'The customer’s permission to receive calls has been withdrawn.');
  }
  if (optOutStatus === 'opted_out') {
    return block('DNC_BLOCKED', 'A matching CRM record contains a Do Not Call request for this number.');
  }
  if (contact.customerConflict) {
    return block('CONTACT_PHONE_CONFLICT', 'A saved customer has conflicting phone details. Review the customer record before calling.', 409);
  }
  const context = typeof store.companyContext === 'function' ? await store.companyContext() : null;
  const companyRecord = context?.companyId ? store.registry?.getRecord(context.companyId) : null;
  const legacyCutoffMs = Date.parse(companyRecord?.profile?.initialized?.legacyArchivedAt || '');
  const recordCreatedMs = Date.parse(contact.lead?.createdAt || contact.customer?.createdAt || '');
  const predatesCompanyProfile = Boolean((contact.lead || contact.customer) && Number.isFinite(legacyCutoffMs)
    && (!Number.isFinite(recordCreatedMs) || recordCreatedMs < legacyCutoffMs));
  const freshDecisionMs = Date.parse(contact.latest?.recordedAt || '');
  const freshEvidenceMs = Date.parse(input.consentEvidence?.occurredAt || '');
  const hasFreshCompanyConsent = (
    ['confirmed', 'renewed'].includes(contact.latest?.action) && Number.isFinite(freshDecisionMs) && freshDecisionMs >= legacyCutoffMs
  ) || Boolean(input.consentConfirmed && Number.isFinite(freshEvidenceMs) && freshEvidenceMs >= legacyCutoffMs);
  if (predatesCompanyProfile && !hasFreshCompanyConsent) {
    return block('LEGACY_CONSENT_REVIEW_REQUIRED', 'This contact’s calling permission predates the current company profile. Record fresh permission for this company before calling.', 409);
  }
  const newEvidence = !consentOnFile && input.consentConfirmed && input.consentEvidence;
  // Unknown consent (no record at all) is NOT an opt-out. It only blocks in strict mode;
  // explicit DNC / revoked / conflicting records were already rejected above.
  if (newEvidence) checkEvidenceDate(newEvidence);
  let workspaceSettings = null;
  try {
    if (typeof store.getSettings === 'function') workspaceSettings = await store.getSettings();
  } catch {
    workspaceSettings = null;
  }
  const hours = workspaceSettings?.callingHours || {};
  if (!consentOnFile && !newEvidence && (config.outboundRequireDocumentedConsent || hours.platformEnforced)) {
    return block('CONSENT_REQUIRED', 'No documented calling permission was found for this number. Record the source and reference for the customer’s permission.');
  }
  const callingHoursStart = hours.start || config.callingHoursStart;
  const callingHoursEnd = hours.end || config.callingHoursEnd;
  const callingHoursTimezone = hours.timezone || config.callingHoursTimezone;
  const callingWorkingDays = Array.isArray(hours.workingDays) ? hours.workingDays : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const legacyOverride = !hours.platformEnforced && actor?.role === 'admin' && input.overrideCallingHours;
  if (!isWithinCallingHours(callingHoursStart, callingHoursEnd, callingHoursTimezone, new Date(), callingWorkingDays, hours) && !legacyOverride) {
    return block('OUTSIDE_CALLING_HOURS', `Call during the configured window (${callingHoursStart}–${callingHoursEnd} ${callingHoursTimezone}, ${callingWorkingDays.join(', ')}).`, 409);
  }
  return { ...contact, eligible: true, newEvidence };
}

export function publicOutboundEligibility(result, role) {
  return {
    eligible: result.eligible,
    code: result.code || '',
    reason: result.reason || '',
    destination: maskPhoneForRole(result.phone, role),
    destinationToken: result.destinationToken,
    consentStatus: result.optOutStatus || (result.consentOnFile || result.newEvidence ? 'established' : 'unestablished'),
    consentBasis: result.optOutStatus ? result.optOutStatus : (result.consentOnFile || result.newEvidence ? 'documented' : 'operator_manual_dial'),
    consentOnFile: result.consentOnFile,
    ...(result.optOutStatus && ['admin', 'manager'].includes(role) ? {
      reviewKey: reviewKey(result),
      restrictions: result.restrictions.map(({ type, at }) => ({ source: type, recordedAt: at || null })),
      ...(result.latest?.action === 'revoked' ? { revokedAt: result.latest.occurredAt } : {})
    } : {})
  };
}

async function saveDecision({ store, contact, actor, action, evidence, reviewedRestrictions = [] }) {
  if (!actor?.userId) throw outboundError('AUTH_REQUIRED', 'Sign in to record calling permission.', 401);
  return store.appendOutboundPermission(contact.phone, contact.latest?.decisionId || '', {
    decisionId: randomUUID(),
    action,
    recordedAt: new Date().toISOString(),
    recordedBy: actor.userId,
    purpose: CALL_PURPOSE,
    source: evidence.source,
    reference: evidence.reference,
    occurredAt: new Date(evidence.occurredAt).toISOString(),
    reviewedRestrictions
  });
}

export async function recordOutboundConsent({ store, contact, actor }) {
  if (!contact.newEvidence) return null;
  return saveDecision({ store, contact, actor, action: 'confirmed', evidence: contact.newEvidence });
}

export async function changeOutboundPreference({ config, store, input, actor, callerPhone }) {
  const contact = await resolveDestination({ store, input });
  checkDestinationToken(config, input, actor, contact.phone);
  if (contact.phone === callerPhone) throw outboundError('SELF_DIAL_BLOCKED', 'The the configured company calling number cannot be used as a contact.', 400);
  const occurredAt = checkEvidenceDate(input.evidence);
  if (input.action === 'renewed') {
    if (!contact.optOutStatus || input.reviewKey !== reviewKey(contact)) {
      throw outboundError('OUTBOUND_PREFERENCE_CHANGED', 'The current Do Not Call record needs a fresh review before renewal.', 409);
    }
    const restrictionTimes = contact.restrictions.map(({ at }) => Date.parse(at)).filter(Number.isFinite);
    if (contact.latest?.action === 'revoked') restrictionTimes.push(Date.parse(contact.latest.occurredAt));
    if (occurredAt <= Math.max(-Infinity, ...restrictionTimes)) {
      throw outboundError('CONSENT_EVIDENCE_INVALID', 'The renewed consent must be dated after the recorded restriction.', 400);
    }
  }
  const decision = await saveDecision({
    store, contact, actor, action: input.action, evidence: input.evidence,
    reviewedRestrictions: input.action === 'renewed'
      ? [...new Set([...(contact.latest?.reviewedRestrictions || []), ...contact.restrictions.map(({ id }) => id)])]
      : []
  });
  return { decisionId: decision.decisionId, action: decision.action, recordedAt: decision.recordedAt };
}
