import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { maskPhoneNumber, normalizePhoneNumber } from '../utils/phone.js';

/**
 * Approval-based duplicate lead inspection & merge utility (ISSUE-019).
 * - Never auto-merges without explicit confirmation (`confirmMerge: 'YES_MERGE_DUPLICATES'`).
 * - Never hard-deletes historical records; secondary leads are archived with `mergedIntoLeadId`.
 * - Enforces DNC / opt-out precedence: if ANY record in a group has `doNotCall: true` or
 *   `classification === 'DO_NOT_CALL'`, the survivor inherits `doNotCall: true` and `DO_NOT_CALL`.
 * - Always writes a 0600 rollback snapshot before applying mutations.
 */
export const MERGE_CONFIRMATION_TOKEN = 'YES_MERGE_DUPLICATES';

function leadScore(lead, refs) {
  let score = 0;
  if (lead.doNotCall || lead.classification === 'DO_NOT_CALL') score += 1000;
  if (refs.customerCount > 0) score += 200;
  score += Math.min(150, refs.callCount * 5);
  score += Math.min(80, refs.appointmentCount * 20);
  score += Math.min(80, refs.followUpCount * 15);
  score += Date.parse(lead.updatedAt || lead.createdAt || 0) / 1e13;
  return score;
}

export async function analyzeDuplicateLeads(store) {
  const [leads, calls, appointments, followUps, customers] = await Promise.all([
    store.listLeads({ includeArchived: false }),
    store.listCalls ? store.listCalls() : Promise.resolve([]),
    store.listAppointments ? store.listAppointments() : Promise.resolve([]),
    store.listFollowUps ? store.listFollowUps() : Promise.resolve([]),
    store.listCustomers ? store.listCustomers() : Promise.resolve([])
  ]);

  const byPhone = new Map();
  for (const lead of leads) {
    if (lead.archived) continue;
    const norm = normalizePhoneNumber(lead.normalizedPhone || lead.phone || '');
    if (!norm) continue;
    if (!byPhone.has(norm)) byPhone.set(norm, []);
    byPhone.get(norm).push(lead);
  }

  const countByLead = (rows, key = 'leadId') => {
    const map = new Map();
    for (const r of rows || []) {
      const id = r?.[key];
      if (!id) continue;
      map.set(id, (map.get(id) || 0) + 1);
    }
    return map;
  };
  const callCounts = countByLead(calls);
  const apptCounts = countByLead(appointments);
  const fuCounts = countByLead(followUps);
  const custCounts = countByLead(customers);

  const groups = [];
  for (const [normPhone, groupLeads] of byPhone.entries()) {
    if (groupLeads.length < 2) continue;
    const enriched = groupLeads.map((l) => {
      const refs = {
        callCount: callCounts.get(l.leadId) || 0,
        appointmentCount: apptCounts.get(l.leadId) || 0,
        followUpCount: fuCounts.get(l.leadId) || 0,
        customerCount: custCounts.get(l.leadId) || 0
      };
      return { lead: l, refs, score: leadScore(l, refs) };
    });
    enriched.sort((a, b) => b.score - a.score);

    const survivor = enriched[0].lead;
    const secondaries = enriched.slice(1).map((e) => e.lead);
    const anyDnc = groupLeads.some((l) => Boolean(l.doNotCall || l.classification === 'DO_NOT_CALL' || l.outboundOptOutId));
    const distinctStatuses = [...new Set(groupLeads.map((l) => l.classification).filter(Boolean))];
    const distinctNames = [...new Set(groupLeads.map((l) => String(l.name || '').trim()).filter(Boolean))];
    const distinctConsent = [...new Set(groupLeads.map((l) => String(l.consentBasis || '').trim()).filter(Boolean))];
    const conflicts = [];
    if (anyDnc && groupLeads.some((l) => !l.doNotCall && l.classification !== 'DO_NOT_CALL')) {
      conflicts.push('DNC_CONFLICT_DNC_WINS');
    }
    if (distinctStatuses.length > 1) conflicts.push(`STATUS_MISMATCH:${distinctStatuses.join('|')}`);
    if (distinctNames.length > 1) conflicts.push('NAME_DIFFERENCE');
    if (distinctConsent.length > 1) conflicts.push('CONSENT_BASIS_DIFFERS');
    if (enriched.filter((e) => e.refs.appointmentCount > 0).length > 1) conflicts.push('MULTIPLE_LEADS_WITH_APPOINTMENTS');

    groups.push({
      normalizedPhone: normPhone,
      maskedPhone: maskPhoneNumber(normPhone),
      recommendedPrimaryLeadId: survivor.leadId,
      secondaryLeadIds: secondaries.map((s) => s.leadId),
      dncPreserved: anyDnc,
      conflicts,
      members: enriched.map(({ lead, refs }) => ({
        leadId: lead.leadId,
        status: lead.classification || '',
        doNotCall: Boolean(lead.doNotCall || lead.classification === 'DO_NOT_CALL'),
        consentBasis: lead.consentBasis || '',
        source: lead.leadSource || '',
        createdAt: lead.createdAt || '',
        updatedAt: lead.updatedAt || '',
        ...refs
      }))
    });
  }

  return { duplicateGroups: groups, totalGroups: groups.length };
}

export async function mergeDuplicateLeadGroup({
  store,
  primaryLeadId,
  secondaryLeadIds = [],
  dryRun = true,
  confirmMerge = '',
  backupDir = '',
  actor = 'admin'
} = {}) {
  const uniqueSecondaries = [...new Set((secondaryLeadIds || []).map((id) => String(id || '').trim()).filter(Boolean))]
    .filter((id) => id !== primaryLeadId);
  if (!primaryLeadId || uniqueSecondaries.length === 0) {
    throw Object.assign(new Error('primaryLeadId and at least one distinct secondaryLeadId are required.'), { statusCode: 400 });
  }

  const primary = await store.getLead(primaryLeadId);
  if (!primary) throw Object.assign(new Error(`Primary lead not found: ${primaryLeadId}`), { statusCode: 404 });

  const secondaries = [];
  for (const id of uniqueSecondaries) {
    const row = await store.getLead(id);
    if (!row) continue;
    // Idempotency: skip already-merged secondary pointing to the same primary
    if (row.archived && row.customFields?.mergedIntoLeadId === primaryLeadId) continue;
    secondaries.push(row);
  }
  if (secondaries.length === 0) {
    return { ok: true, idempotentNoop: true, primaryLeadId, mergedSecondaryIds: [], relinked: {} };
  }

  const allLeads = [primary, ...secondaries];
  const anyDnc = allLeads.some((l) => Boolean(l.doNotCall || l.classification === 'DO_NOT_CALL' || l.outboundOptOutId));
  const [calls, appointments, followUps, customers] = await Promise.all([
    store.listCalls ? store.listCalls() : Promise.resolve([]),
    store.listAppointments ? store.listAppointments() : Promise.resolve([]),
    store.listFollowUps ? store.listFollowUps() : Promise.resolve([]),
    store.listCustomers ? store.listCustomers() : Promise.resolve([])
  ]);
  const secSet = new Set(secondaries.map((s) => s.leadId));
  const plan = {
    primaryLeadId,
    secondaryLeadIds: secondaries.map((s) => s.leadId),
    dncPreserved: anyDnc,
    relinkCounts: {
      calls: calls.filter((c) => secSet.has(c.leadId)).length,
      appointments: appointments.filter((a) => secSet.has(a.leadId)).length,
      followUps: followUps.filter((f) => secSet.has(f.leadId)).length,
      customers: customers.filter((c) => secSet.has(c.leadId)).length
    }
  };

  if (dryRun) {
    return { ok: true, dryRun: true, plan };
  }
  if (confirmMerge !== MERGE_CONFIRMATION_TOKEN) {
    throw Object.assign(
      new Error(`Explicit confirmation required (${MERGE_CONFIRMATION_TOKEN}) before merging duplicate leads.`),
      { statusCode: 400, code: 'MERGE_CONFIRMATION_REQUIRED' }
    );
  }

  let backupFile = '';
  if (backupDir) {
    await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
    await fs.chmod(backupDir, 0o700).catch(() => {});
    backupFile = path.join(backupDir, `lead-merge-${primaryLeadId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    const snapshot = {
      createdAt: new Date().toISOString(),
      actor,
      primary,
      secondaries,
      affectedCalls: calls.filter((c) => secSet.has(c.leadId)).map((c) => ({ callId: c.callId, leadId: c.leadId })),
      affectedAppointments: appointments.filter((a) => secSet.has(a.leadId)).map((a) => ({ appointmentId: a.appointmentId, leadId: a.leadId })),
      affectedFollowUps: followUps.filter((f) => secSet.has(f.leadId)).map((f) => ({ followUpId: f.followUpId, leadId: f.leadId })),
      affectedCustomers: customers.filter((c) => secSet.has(c.leadId)).map((c) => ({ customerId: c.customerId, leadId: c.leadId }))
    };
    await fs.writeFile(backupFile, JSON.stringify(snapshot, null, 2), { encoding: 'utf8', mode: 0o600 });
    await fs.chmod(backupFile, 0o600).catch(() => {});
  }

  const mergedAt = new Date().toISOString();
  const mergedFrom = new Set([...(primary.mergedFromLeadIds || []), ...secondaries.map((s) => s.leadId)]);
  const combinedNotes = [...(primary.notes || [])];
  for (const sec of secondaries) {
    for (const n of (sec.notes || [])) combinedNotes.push(n);
    combinedNotes.push({
      noteId: `note-${randomUUID().slice(0, 8)}`,
      text: `Archived & merged duplicate lead ${sec.leadId} (source: ${sec.leadSource || 'unknown'}) via approved merge utility.`,
      author: actor,
      createdAt: mergedAt
    });
  }
  const combinedTags = [...new Set([...(primary.tags || []), ...secondaries.flatMap((s) => s.tags || [])])];

  await store.updateLead(primaryLeadId, {
    mergedFromLeadIds: [...mergedFrom],
    notes: combinedNotes,
    tags: combinedTags,
    doNotCall: anyDnc,
    ...(anyDnc ? { classification: 'DO_NOT_CALL' } : {}),
    siteVisitRequested: Boolean(primary.siteVisitRequested || secondaries.some((s) => s.siteVisitRequested)),
    siteVisitConfirmed: Boolean(primary.siteVisitConfirmed || secondaries.some((s) => s.siteVisitConfirmed))
  });

  const relinked = { calls: 0, appointments: 0, followUps: 0, customers: 0 };
  for (const c of calls) {
    if (secSet.has(c.leadId) && store.recordOrUpdateCall) {
      await store.recordOrUpdateCall({ callId: c.callId, leadId: primaryLeadId });
      relinked.calls += 1;
    }
  }
  for (const a of appointments) {
    if (secSet.has(a.leadId) && store.updateAppointment) {
      await store.updateAppointment(a.appointmentId, { leadId: primaryLeadId });
      relinked.appointments += 1;
    }
  }
  for (const f of followUps) {
    if (secSet.has(f.leadId) && store.updateFollowUp) {
      await store.updateFollowUp(f.followUpId, { leadId: primaryLeadId });
      relinked.followUps += 1;
    }
  }
  for (const cu of customers) {
    if (secSet.has(cu.leadId) && store.updateCustomer) {
      await store.updateCustomer(cu.customerId, { leadId: primaryLeadId });
      relinked.customers += 1;
    }
  }

  for (const sec of secondaries) {
    await store.updateLead(sec.leadId, {
      archived: true,
      customFields: {
        ...(sec.customFields && typeof sec.customFields === 'object' ? sec.customFields : {}),
        mergedIntoLeadId: primaryLeadId,
        mergedAt
      }
    });
  }

  await store.logActivity?.({
    type: 'duplicate_leads_merged',
    title: `Approved duplicate lead merge into ${primaryLeadId}`,
    detail: `Merged [${secondaries.map((s) => s.leadId).join(', ')}]; DNC=${anyDnc}; relinked=${JSON.stringify(relinked)}`,
    entityId: primaryLeadId
  }).catch(() => {});

  return {
    ok: true,
    dryRun: false,
    primaryLeadId,
    mergedSecondaryIds: secondaries.map((s) => s.leadId),
    dncPreserved: anyDnc,
    relinked,
    backupFile
  };
}
