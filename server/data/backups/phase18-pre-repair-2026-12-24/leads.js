import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { requireAuth, requireRole, validateZod } from '../middleware/auth.js';
import {
  bulkLeadsActionSchema,
  createLeadSchema,
  importLeadsSchema,
  leadNoteSchema,
  mergeDuplicateLeadsSchema,
  parseSheetSchema,
  updateLeadSchema
} from '../validation/schemas.js';
import { isValidPhoneNumber, maskPhoneForRole, normalizeOutboundPhone, normalizePhoneNumber, outboundRecordPhone } from '../utils/phone.js';
import { optOutFields, storedCallRestriction } from '../utils/contactPermission.js';
import { isIsoInIstRange, resolveDateRangeWindow } from '../utils/dateResolution.js';
import { maskCallSummaryForRole } from '../services/callSummary.js';
import {
  resolveCallDeliveryStatus,
  resolveCallIndividualInterest,
  resolveHumanTransferStatus
} from '../services/callClassification.js';
import {
  enrichLeadCrmState,
  formatIndianBudget,
  SALES_STAGES
} from '../services/leadClassification.js';
import { buildLeadsCsv, buildLeadsXlsxBuffer } from '../services/leadExport.js';
import { getCompanyQualification } from '../services/qualification.js';
import { compareActionableFollowUps, enrichFollowUpTask } from '../services/followUpService.js';
import { getOutboundContactPermission, readOutboundContacts } from '../services/outboundEligibility.js';
import { parseUploadedSheet } from '../services/sheetParser.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EDITABLE_VERIFIED_FIELDS = [
  'name', 'email', 'businessName', 'businessType', 'website', 'city', 'preferredLocation', 'preferredPropertyLocation',
  'project', 'serviceInterests', 'budget', 'propertyType', 'requiredPlotSize', 'buyingPurpose',
  'purchaseTimeline', 'financingRequirement', 'referralSource', 'referredBy',
  'classification'
];

function canonicalPhoneKey(phone = '') {
  const strict = normalizeOutboundPhone(phone) || normalizePhoneNumber(phone);
  if (strict) return strict;
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return '';
}

function approvedCompanyServiceNames(store) {
  const companyId = store.activeCompanyId?.();
  const profile = companyId ? store.registry?.getRecord?.(companyId)?.profile : null;
  if (!profile) return null;
  return new Set([...(profile.services || []), ...(profile.products || [])]
    .filter((item) => item && typeof item === 'object' && item.status === 'confirmed')
    .map((item) => String(item.name || '').trim().toLowerCase())
    .filter(Boolean));
}

function pipelineStagesForStore(store) {
  const companyId = store.activeCompanyId?.();
  const companyStages = companyId ? store.registry?.getRecord?.(companyId)?.profile?.pipelineStages : null;
  return Array.isArray(companyStages) && companyStages.length ? companyStages : SALES_STAGES;
}

function pipelineStageIdsForStore(store) {
  return new Set([...SALES_STAGES, ...pipelineStagesForStore(store)].map((stage) => stage.id));
}

function pipelineStageLabelForStore(store, stageId) {
  return pipelineStagesForStore(store).find((stage) => stage.id === stageId)?.label
    || SALES_STAGES.find((stage) => stage.id === stageId)?.label
    || stageId;
}

function unapprovedServiceNames(store, requested = [], existing = []) {
  const allowed = approvedCompanyServiceNames(store);
  if (!allowed) return [];
  const existingValues = new Set((existing || []).map((value) => String(value || '').trim().toLowerCase()));
  return (requested || []).filter((value) => {
    const key = String(value || '').trim().toLowerCase();
    return key && !allowed.has(key) && !existingValues.has(key);
  });
}

function serializeLead(lead, contacts, role, enrichment = {}) {
  const phone = outboundRecordPhone(lead);
  const preference = phone && contacts ? getOutboundContactPermission(contacts, phone, lead) : null;
  const effectiveDoNotCall = Boolean(preference ? preference.optOutStatus : storedCallRestriction(lead));
  const outboundConsentOnFile = Boolean(preference?.consentOnFile);
  const crmState = enrichLeadCrmState(lead, {
    calls: enrichment.calls || [],
    latestAppt: enrichment.latestAppt || null,
    effectiveDoNotCall,
    outboundConsentOnFile
  });

  // Strip bulky lastCallTranscript from directory rows for fast loading
  const { lastCallTranscript: _dropTranscript, ...slimLead } = lead;
  const baseLead = enrichment.includeFull ? lead : slimLead;

  return {
    ...baseLead,
    ...crmState,
    callCount: enrichment.callCount || 0,
    lastCallAt: enrichment.lastCallAt || lead.lastCallAt || '',
    appointmentStatus: enrichment.latestAppt?.status || '',
    appointmentType: enrichment.latestAppt?.appointmentType || '',
    salesStageLabel: enrichment.stageLabelMap?.[lead.salesStage] || crmState.salesStageLabel,
    siteVisitStatus: enrichment.siteVisitStatus || (lead.siteVisitConfirmed ? 'confirmed' : (lead.siteVisitRequested ? 'requested' : '')),
    outboundPhoneValid: Boolean(phone),
    effectiveDoNotCall,
    outboundConsentOnFile,
    phone: maskPhoneForRole(lead.phone || lead.normalizedPhone, role),
    normalizedPhone: maskPhoneForRole(lead.normalizedPhone || canonicalPhoneKey(lead.phone), role)
  };
}

export function createLeadsRouter({ config, store }) {
  const router = Router();
  const auth = requireAuth(config, store);

  async function queryEnrichedLeads(req, { ignoreFilters = false } = {}) {
    const role = req.user?.role || 'agent';
    const stageLabelMap = Object.fromEntries([...SALES_STAGES, ...pipelineStagesForStore(store)].map((stage) => [stage.id, stage.label]));
    const qualificationFields = getCompanyQualification({ store }).fields;
    const archivedMode = String(req.query.archived || req.query.includeArchived || 'false').toLowerCase();
    const includeArchived = archivedMode === 'true' || archivedMode === 'only' || archivedMode === 'all';

    const [rawLeads, contacts, allCalls, allAppointments, users] = await Promise.all([
      store.listLeads({
        classification: !ignoreFilters && req.query.classification ? String(req.query.classification) : undefined,
        campaignId: !ignoreFilters && req.query.campaignId ? String(req.query.campaignId) : undefined,
        dateFrom: !ignoreFilters && req.query.dateFrom ? String(req.query.dateFrom) : undefined,
        dateTo: !ignoreFilters && req.query.dateTo ? String(req.query.dateTo) : undefined,
        includeArchived
      }),
      readOutboundContacts(store, { requireCurrent: false }).catch(() => null),
      store.listCalls({ channel: 'telecom' }),
      store.listAppointments(),
      store.listUsers ? store.listUsers().catch(() => []) : Promise.resolve([])
    ]);

    const callsByLeadId = new Map();
    const callsByPhone = new Map();
    for (const c of allCalls) {
      if (c.leadId) {
        const list = callsByLeadId.get(c.leadId) || [];
        list.push(c);
        callsByLeadId.set(c.leadId, list);
      }
      const np = canonicalPhoneKey(c.normalizedPhone || c.userPhoneNumber || '');
      if (np) {
        const list = callsByPhone.get(np) || [];
        list.push(c);
        callsByPhone.set(np, list);
      }
    }
    const apptByLeadId = new Map();
    const apptByPhone = new Map();
    for (const a of allAppointments) {
      if (a.status === 'cancelled') continue;
      if (a.leadId && !apptByLeadId.has(a.leadId)) apptByLeadId.set(a.leadId, a);
      const np = canonicalPhoneKey(a.leadPhone || '');
      if (np && !apptByPhone.has(np)) apptByPhone.set(np, a);
    }

    const baseScopeLeads = archivedMode === 'only'
      ? rawLeads.filter((l) => Boolean(l.archived))
      : rawLeads;

    // Detect duplicate normalized phone counts cleanly across active leads
    const phoneBuckets = new Map();
    for (const l of rawLeads) {
      if (l.archived) continue;
      const pk = canonicalPhoneKey(l.normalizedPhone || l.phone);
      if (!pk) continue;
      phoneBuckets.set(pk, (phoneBuckets.get(pk) || 0) + 1);
    }
    const duplicateGroupsCount = [...phoneBuckets.values()].filter((cnt) => cnt > 1).length;

    const enrichedAll = baseScopeLeads.map((lead) => {
      const np = canonicalPhoneKey(lead.normalizedPhone || lead.phone || '');
      const combinedCalls = [
        ...(callsByLeadId.get(lead.leadId) || []),
        ...(np ? (callsByPhone.get(np) || []) : [])
      ];
      const uniqueMap = new Map();
      for (const c of combinedCalls) uniqueMap.set(c.callId, c);
      const uniqueCalls = [...uniqueMap.values()].sort(
        (a, b) => new Date(b.startedAt || 0).getTime() - new Date(a.startedAt || 0).getTime()
      );
      const latestAppt = apptByLeadId.get(lead.leadId) || (np ? apptByPhone.get(np) : null);
      return serializeLead(lead, contacts, role, {
        calls: uniqueCalls,
        callCount: uniqueCalls.length,
        lastCallAt: uniqueCalls[0]?.startedAt || '',
        latestAppt,
        siteVisitStatus: latestAppt?.status || '',
        stageLabelMap
      });
    });

    const categoryCounts = {
      all: enrichedAll.length,
      HOT: 0,
      WARM: 0,
      FOLLOW_UP: 0,
      NOT_INTERESTED: 0,
      NOT_CONTACTED: 0,
      DO_NOT_CALL: 0,
      interested: 0
    };
    const projectSet = new Set();
    const serviceSet = new Set();
    const sourceSet = new Set();
    const propertyTypeSet = new Set();
    const execSet = new Set();
    for (const u of users) {
      if (u?.name) execSet.add(u.name);
    }

    for (const l of enrichedAll) {
      if (l.displayCategory === 'HOT') categoryCounts.HOT += 1;
      if (l.displayCategory === 'WARM') categoryCounts.WARM += 1;
      if (l.displayCategory === 'HOT' || l.displayCategory === 'WARM') categoryCounts.interested += 1;
      if (l.displayCategory === 'FOLLOW_UP' || l.followupStatus === 'scheduled' || l.followupStatus === 'overdue') {
        categoryCounts.FOLLOW_UP += 1;
      }
      if (l.displayCategory === 'NOT_INTERESTED') categoryCounts.NOT_INTERESTED += 1;
      if (l.displayCategory === 'NOT_CONTACTED') categoryCounts.NOT_CONTACTED += 1;
      if (l.displayCategory === 'DO_NOT_CALL' || l.effectiveDoNotCall) categoryCounts.DO_NOT_CALL += 1;
      if (l.project) projectSet.add(l.project);
      for (const service of l.serviceInterests || []) if (String(service || '').trim()) serviceSet.add(String(service).trim());
      if (l.leadSource) sourceSet.add(l.leadSource);
      if (l.propertyType) propertyTypeSet.add(l.propertyType);
      if (l.assignedAgent && l.assignedAgent !== 'Unassigned') execSet.add(l.assignedAgent);
    }

    let filtered = enrichedAll;
    if (!ignoreFilters) {
      const categoryFilter = String(req.query.category || '').trim().toLowerCase();
      if (categoryFilter === 'interested') {
        filtered = filtered.filter((l) => l.displayCategory === 'HOT' || l.displayCategory === 'WARM');
      } else if (categoryFilter === 'hot') {
        filtered = filtered.filter((l) => l.displayCategory === 'HOT');
      } else if (categoryFilter === 'warm') {
        filtered = filtered.filter((l) => l.displayCategory === 'WARM');
      } else if (categoryFilter === 'follow_up' || categoryFilter === 'followup') {
        filtered = filtered.filter((l) =>
          l.displayCategory === 'FOLLOW_UP' ||
          l.followupStatus === 'scheduled' ||
          l.followupStatus === 'overdue'
        );
      } else if (categoryFilter === 'not_interested') {
        filtered = filtered.filter((l) => l.displayCategory === 'NOT_INTERESTED');
      } else if (categoryFilter === 'not_contacted') {
        filtered = filtered.filter((l) => l.displayCategory === 'NOT_CONTACTED');
      } else if (categoryFilter === 'do_not_call' || categoryFilter === 'dnc') {
        filtered = filtered.filter((l) => l.displayCategory === 'DO_NOT_CALL' || l.effectiveDoNotCall);
      }

      const interestLevel = String(req.query.interestLevel || '').toUpperCase().trim();
      if (interestLevel && interestLevel !== 'ALL') {
        filtered = filtered.filter((l) => l.interestLevel === interestLevel);
      }

      const contactStatus = String(req.query.contactStatus || '').toLowerCase().trim();
      if (contactStatus && contactStatus !== 'all') {
        filtered = filtered.filter((l) => l.contactStatus === contactStatus);
      }

      const budgetRange = String(req.query.budgetRange || '').toLowerCase().trim();
      if (budgetRange && budgetRange !== 'all') {
        filtered = filtered.filter((l) => {
          const val = Number(l.budgetMaxNormalized || l.budgetMinNormalized || 0);
          if (budgetRange === 'not_discussed') return !val;
          if (budgetRange === 'needs_review') return Boolean(l.budgetNeedsReview);
          if (!val) return false;
          if (budgetRange === 'under_50l') return val < 5_000_000;
          if (budgetRange === '50l_1cr') return val >= 5_000_000 && val < 10_000_000;
          if (budgetRange === '1cr_5cr') return val >= 10_000_000 && val <= 50_000_000;
          if (budgetRange === 'above_5cr') return val > 50_000_000;
          return true;
        });
      }

      const propertyType = String(req.query.propertyType || '').trim().toLowerCase();
      if (propertyType && propertyType !== 'all') {
        filtered = filtered.filter((l) => String(l.propertyType || '').toLowerCase() === propertyType);
      }

      const project = String(req.query.project || '').trim().toLowerCase();
      if (project && project !== 'all') {
        filtered = filtered.filter((l) => String(l.project || '').toLowerCase() === project);
      }

      const serviceInterest = String(req.query.serviceInterest || '').trim().toLowerCase();
      if (serviceInterest && serviceInterest !== 'all') {
        filtered = filtered.filter((l) => (l.serviceInterests || []).some((service) => String(service || '').trim().toLowerCase() === serviceInterest));
      }

      const leadSource = String(req.query.leadSource || '').trim().toLowerCase();
      if (leadSource && leadSource !== 'all') {
        filtered = filtered.filter((l) => String(l.leadSource || '').toLowerCase() === leadSource);
      }

      const assignedAgent = String(req.query.assignedAgent || '').trim().toLowerCase();
      if (assignedAgent && assignedAgent !== 'all') {
        filtered = filtered.filter((l) => String(l.assignedAgent || 'Unassigned').toLowerCase() === assignedAgent);
      }

      const followupStatus = String(req.query.followupStatus || '').trim().toLowerCase();
      if (followupStatus && followupStatus !== 'all') {
        filtered = filtered.filter((l) => l.followupStatus === followupStatus);
      }

      // Only active fields from this company profile can become query paths.
      const activeQualificationKeys = new Set(qualificationFields.map((field) => field.key));
      for (const [queryKey, rawValue] of Object.entries(req.query || {})) {
        if (!queryKey.startsWith('qualification.')) continue;
        const fieldKey = queryKey.slice('qualification.'.length);
        if (!activeQualificationKeys.has(fieldKey)) continue;
        const expected = String(rawValue || '').trim().toLocaleLowerCase();
        if (!expected || expected === 'all') continue;
        filtered = filtered.filter((lead) => String(lead.qualification?.[fieldKey] || '').trim().toLocaleLowerCase() === expected);
      }

      const siteVisitStatus = String(req.query.siteVisitStatus || '').trim().toLowerCase();
      if (siteVisitStatus && siteVisitStatus !== 'all') {
        if (siteVisitStatus === 'none') {
          filtered = filtered.filter((l) => !l.siteVisitStatus);
        } else if (siteVisitStatus === 'requested') {
          filtered = filtered.filter((l) => ['requested', 'needs_confirmation', 'pending_verification', 'rescheduled'].includes(l.siteVisitStatus));
        } else {
          filtered = filtered.filter((l) => l.siteVisitStatus === siteVisitStatus);
        }
      }

      const eligibility = String(req.query.eligibility || '').trim().toLowerCase();
      if (eligibility && eligibility !== 'all') {
        filtered = filtered.filter((l) => l.communicationEligibility === eligibility);
      }

      const salesStage = String(req.query.salesStage || '').trim().toLowerCase();
      if (salesStage && salesStage !== 'all') {
        filtered = filtered.filter((l) => l.salesStage === salesStage);
      }

      const dateAddedPreset = String(req.query.dateAddedPreset || '').trim().toLowerCase();
      if (dateAddedPreset && dateAddedPreset !== 'all') {
        const range = resolveDateRangeWindow({ preset: dateAddedPreset });
        filtered = filtered.filter((l) => isIsoInIstRange(l.createdAt, range));
      }

      const lastContactedPreset = String(req.query.lastContactedPreset || '').trim().toLowerCase();
      if (lastContactedPreset && lastContactedPreset !== 'all') {
        const range = resolveDateRangeWindow({ preset: lastContactedPreset });
        filtered = filtered.filter((l) => l.lastCallAt && isIsoInIstRange(l.lastCallAt, range));
      }

      const q = String(req.query.q || '').trim();
      if (q) {
        const needle = q.toLowerCase();
        const digitsNeedle = needle.replace(/\D/g, '');
        filtered = filtered.filter((l) => {
          const customVals = l.customFields && typeof l.customFields === 'object'
            ? Object.values(l.customFields).join(' ')
            : '';
          const hay = [
            l.name,
            l.phone,
            l.normalizedPhone,
            l.email,
            l.businessName,
            l.businessType,
            l.website,
            l.city,
            l.preferredLocation,
            l.preferredPropertyLocation,
            l.project,
            (l.serviceInterests || []).join(' '),
            l.budget,
            l.budgetFormatted,
            l.propertyType,
            l.leadSource,
            l.assignedAgent,
            (l.tags || []).join(' '),
            customVals
          ].join(' ').toLowerCase();
          if (hay.includes(needle)) return true;
          if (digitsNeedle.length >= 3) {
            return String(l.phone || '').replace(/\D/g, '').includes(digitsNeedle) ||
              String(l.normalizedPhone || '').replace(/\D/g, '').includes(digitsNeedle);
          }
          return false;
        });
      }
    }

    return {
      rows: filtered,
      categoryCounts,
      duplicateGroupsCount,
      filterOptions: {
        projects: [...projectSet].sort(),
        services: [...serviceSet].sort(),
        leadSources: [...sourceSet].sort(),
        propertyTypes: [...propertyTypeSet].sort(),
        executives: [...execSet].sort(),
        qualificationFields
      }
    };
  }

  router.get('/', auth, async (req, res) => {
    const { rows, categoryCounts, duplicateGroupsCount, filterOptions } = await queryEnrichedLeads(req);
    const page = Math.max(1, Number(req.query.page || 1) || 1);
    const limit = Math.max(0, Math.min(200, Number(req.query.limit || 0) || 0));
    const total = rows.length;
    const totalPages = limit > 0 ? Math.max(1, Math.ceil(total / limit)) : 1;
    const safePage = Math.min(page, totalPages);
    const leads = limit > 0 ? rows.slice((safePage - 1) * limit, safePage * limit) : rows;
    res.json({
      leads,
      total,
      page: safePage,
      limit: limit || total,
      totalPages,
      categoryCounts,
      duplicateGroupsCount,
      filterOptions
    });
  });

  // Team executives available for customer assignment & filtering
  router.get('/executives', auth, async (_req, res) => {
    const users = store.listUsers ? await store.listUsers().catch(() => []) : [];
    res.json({
      executives: users.map((u) => ({
        userId: u.userId,
        name: u.name,
        role: u.role
      }))
    });
  });

  // Duplicate detection strictly by normalized phone number (never by matching names alone)
  router.get('/duplicates', auth, requireRole('admin', 'manager'), async (req, res) => {
    const role = req.user?.role || 'agent';
    const [allLeads, allCalls] = await Promise.all([
      store.listLeads({ includeArchived: false }),
      store.listCalls({ channel: 'telecom' })
    ]);
    const callsByLeadId = new Map();
    for (const c of allCalls) {
      if (!c.leadId) continue;
      callsByLeadId.set(c.leadId, (callsByLeadId.get(c.leadId) || 0) + 1);
    }

    const byPhone = new Map();
    for (const l of allLeads) {
      const pk = canonicalPhoneKey(l.normalizedPhone || l.phone);
      if (!pk) continue;
      const arr = byPhone.get(pk) || [];
      arr.push(l);
      byPhone.set(pk, arr);
    }

    const groups = [];
    for (const [normalizedPhone, records] of byPhone.entries()) {
      if (records.length < 2) continue;
      const projects = [...new Set(records.map((r) => String(r.project || '').trim()).filter(Boolean))];
      const sorted = [...records].sort((a, b) => {
        const aNamed = a.name && !/^caller\s+\d+$/i.test(a.name) ? 1 : 0;
        const bNamed = b.name && !/^caller\s+\d+$/i.test(b.name) ? 1 : 0;
        if (aNamed !== bNamed) return bNamed - aNamed;
        return (callsByLeadId.get(b.leadId) || 0) - (callsByLeadId.get(a.leadId) || 0);
      });
      groups.push({
        normalizedPhone: maskPhoneForRole(normalizedPhone, role),
        distinctProjects: projects,
        hasDistinctProjects: projects.length > 1,
        recommendedPrimaryId: sorted[0].leadId,
        records: sorted.map((r) => ({
          leadId: r.leadId,
          name: r.name,
          phone: maskPhoneForRole(r.phone || r.normalizedPhone, role),
          email: r.email || '',
          project: r.project || '',
          budget: formatIndianBudget(r).display,
          classification: r.classification,
          doNotCall: Boolean(r.doNotCall),
          leadSource: r.leadSource || '',
          callCount: callsByLeadId.get(r.leadId) || 0,
          notesCount: (r.notes || []).length,
          createdAt: r.createdAt
        }))
      });
    }

    res.json({ groups, totalGroups: groups.length });
  });

  // Authorised Duplicate Merge (preserves all calls, recordings, transcripts, notes, follow-ups, site visits, DNC & audit trail)
  router.post('/duplicates/merge', auth, requireRole('admin', 'manager'), validateZod(mergeDuplicateLeadsSchema), async (req, res) => {
    const { primaryLeadId, duplicateLeadIds, confirmDistinctProjects } = req.validated;
    const primary = await store.getLead(primaryLeadId);
    if (!primary || primary.archived) {
      return res.status(404).json({ error: 'Primary customer record not found.' });
    }

    const secondaries = [];
    for (const dupId of duplicateLeadIds) {
      if (dupId === primaryLeadId) continue;
      const doc = await store.getLead(dupId);
      if (doc && !doc.archived) secondaries.push(doc);
    }
    if (secondaries.length === 0) {
      return res.status(400).json({ error: 'Select at least one valid duplicate customer record to merge.' });
    }

    // Verify phone identity match — never allow merging unrelated phone numbers
    const primaryKey = canonicalPhoneKey(primary.normalizedPhone || primary.phone);
    for (const sec of secondaries) {
      const secKey = canonicalPhoneKey(sec.normalizedPhone || sec.phone);
      if (!primaryKey || !secKey || primaryKey !== secKey) {
        return res.status(400).json({
          error: 'Only customer records sharing the same normalized mobile number can be merged.',
          code: 'PHONE_MISMATCH_MERGE_BLOCKED'
        });
      }
    }

    const distinctProjects = new Set(
      [primary, ...secondaries].map((r) => String(r.project || '').trim()).filter(Boolean)
    );
    if (distinctProjects.size > 1 && !confirmDistinctProjects) {
      return res.status(409).json({
        error: `These records belong to different projects (${[...distinctProjects].join(', ')}). Confirm before merging.`,
        code: 'DISTINCT_PROJECTS_CONFIRM_REQUIRED'
      });
    }

    const actorName = req.user?.name || req.user?.email || 'Admin';
    const mergedAt = new Date().toISOString();

    // Preserve ALL data without losing anything
    const combinedNotes = [...(primary.notes || [])];
    const combinedTags = new Set(primary.tags || []);
    const combinedCustomFields = { ...(primary.customFields || {}) };
    const mergedIds = new Set(primary.mergedFromLeadIds || []);
    const anyDnc = Boolean(primary.doNotCall || primary.classification === 'DO_NOT_CALL' || secondaries.some((s) => s.doNotCall || s.classification === 'DO_NOT_CALL'));
    const bestName = (primary.name && !/^caller\s+\d+$/i.test(primary.name))
      ? primary.name
      : (secondaries.find((s) => s.name && !/^caller\s+\d+$/i.test(s.name))?.name || primary.name);

    const patch = {
      name: bestName,
      phone: primaryKey,
      normalizedPhone: primaryKey,
      email: primary.email || secondaries.find((s) => s.email)?.email || '',
      businessName: primary.businessName || secondaries.find((s) => s.businessName)?.businessName || '',
      businessType: primary.businessType || secondaries.find((s) => s.businessType)?.businessType || '',
      website: primary.website || secondaries.find((s) => s.website)?.website || '',
      serviceInterests: [...new Set([...(primary.serviceInterests || []), ...secondaries.flatMap((s) => s.serviceInterests || [])])],
      city: primary.city || secondaries.find((s) => s.city)?.city || '',
      preferredLocation: primary.preferredLocation || secondaries.find((s) => s.preferredLocation)?.preferredLocation || '',
      preferredPropertyLocation: primary.preferredPropertyLocation || secondaries.find((s) => s.preferredPropertyLocation)?.preferredPropertyLocation || '',
      budget: primary.budget || secondaries.find((s) => s.budget)?.budget || '',
      budgetMin: primary.budgetMin ?? secondaries.find((s) => s.budgetMin != null)?.budgetMin ?? null,
      budgetMax: primary.budgetMax ?? secondaries.find((s) => s.budgetMax != null)?.budgetMax ?? null,
      propertyType: primary.propertyType || secondaries.find((s) => s.propertyType)?.propertyType || '',
      requiredPlotSize: primary.requiredPlotSize || secondaries.find((s) => s.requiredPlotSize)?.requiredPlotSize || '',
      buyingPurpose: primary.buyingPurpose || secondaries.find((s) => s.buyingPurpose)?.buyingPurpose || '',
      purchaseTimeline: primary.purchaseTimeline || secondaries.find((s) => s.purchaseTimeline)?.purchaseTimeline || '',
      callbackTime: primary.callbackTime || secondaries.find((s) => s.callbackTime)?.callbackTime || '',
      preferredVisitTime: primary.preferredVisitTime || secondaries.find((s) => s.preferredVisitTime)?.preferredVisitTime || '',
      siteVisitRequested: Boolean(primary.siteVisitRequested || secondaries.some((s) => s.siteVisitRequested)),
      siteVisitConfirmed: Boolean(primary.siteVisitConfirmed || secondaries.some((s) => s.siteVisitConfirmed)),
      doNotCall: anyDnc,
      ...(anyDnc ? { classification: 'DO_NOT_CALL' } : {})
    };

    let relinkedCallsCount = 0;
    let relinkedAppointmentsCount = 0;
    const allCalls = await store.listCalls();
    const allAppointments = await store.listAppointments();

    for (const sec of secondaries) {
      mergedIds.add(sec.leadId);
      for (const n of (sec.notes || [])) combinedNotes.push(n);
      for (const t of (sec.tags || [])) combinedTags.add(t);
      if (sec.customFields && typeof sec.customFields === 'object') {
        for (const [k, v] of Object.entries(sec.customFields)) {
          if (!combinedCustomFields[k] && v) combinedCustomFields[k] = v;
        }
      }
      if (sec.leadSource && sec.leadSource !== primary.leadSource) {
        combinedNotes.push({
          noteId: `note-${randomUUID().slice(0, 8)}`,
          text: `Merged duplicate record (${sec.name || sec.leadId}, source: ${sec.leadSource}) into this profile.`,
          author: actorName,
          createdAt: mergedAt
        });
      }

      // Re-point calls & appointments cleanly without deleting or merging individual calls
      for (const c of allCalls) {
        if (c.leadId === sec.leadId) {
          await store.recordOrUpdateCall({ callId: c.callId, leadId: primary.leadId });
          relinkedCallsCount += 1;
        }
      }
      for (const ap of allAppointments) {
        if (ap.leadId === sec.leadId && store.updateAppointment) {
          await store.updateAppointment(ap.appointmentId, { leadId: primary.leadId });
          relinkedAppointmentsCount += 1;
        }
      }

      // Soft-archive merged duplicate (never silently hard-delete!)
      await store.updateLead(sec.leadId, {
        archived: true,
        notes: [
          ...(sec.notes || []),
          {
            noteId: `note-${randomUUID().slice(0, 8)}`,
            text: `Merged into primary customer ${primary.leadId} by ${actorName}.`,
            author: actorName,
            createdAt: mergedAt
          }
        ]
      });
    }

    patch.notes = combinedNotes;
    patch.tags = [...combinedTags];
    patch.customFields = combinedCustomFields;
    patch.mergedFromLeadIds = [...mergedIds];

    const updatedPrimary = await store.updateLead(primary.leadId, patch);
    return res.json({
      ok: true,
      primaryLead: updatedPrimary,
      mergedCount: secondaries.length,
      relinkedCallsCount,
      relinkedAppointmentsCount
    });
  });

  // Bulk Customer Management (Assign, Stage, Tag, Project, Follow-up, Archive, Restore, Draft Campaign)
  router.post('/bulk', auth, validateZod(bulkLeadsActionSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const { leadIds, action, assignedAgent, salesStage, tag, serviceInterest, callbackTime, followupNote, campaignName } = req.validated;
    if (['archive', 'restore', 'assign_executive'].includes(action) && !['admin', 'manager'].includes(role)) {
      return res.status(403).json({ error: 'Only authorised managers or administrators can perform this bulk action.' });
    }
    if (action === 'update_stage' && (!salesStage || !pipelineStageIdsForStore(store).has(salesStage))) {
      return res.status(400).json({ error: 'Select a valid sales stage.' });
    }
    if (action === 'change_service') {
      const approved = approvedCompanyServiceNames(store);
      if (!serviceInterest || (approved && !approved.has(serviceInterest.trim().toLowerCase()))) {
        return res.status(400).json({ error: 'Select a service from this company’s approved catalog.' });
      }
    }

    const actor = req.user?.name || req.user?.email || 'Team';
    const nowIso = new Date().toISOString();
    const contacts = await readOutboundContacts(store, { requireCurrent: false }).catch(() => null);

    let updatedCount = 0;
    let skippedCount = 0;
    const eligibleForCampaign = [];

    for (const id of leadIds) {
      const lead = await store.getLead(id);
      if (!lead) {
        skippedCount += 1;
        continue;
      }

      if (action === 'assign_executive' && assignedAgent) {
        const hist = Array.isArray(lead.assignmentHistory) ? lead.assignmentHistory : [];
        await store.updateLead(id, {
          assignedAgent,
          assignedAt: nowIso,
          assignmentHistory: [
            ...hist,
            { assignedTo: assignedAgent, previousAssignee: lead.assignedAgent || 'Unassigned', assignedBy: actor, assignedAt: nowIso }
          ]
        });
        updatedCount += 1;
      } else if (action === 'update_stage') {
        const hist = Array.isArray(lead.stageHistory) ? lead.stageHistory : [];
        await store.updateLead(id, {
          salesStage,
          stageHistory: [
            ...hist,
            { fromStage: lead.salesStage || 'new', toStage: salesStage, changedBy: actor, changedAt: nowIso, reason: 'Bulk stage update' }
          ]
        });
        updatedCount += 1;
      } else if (action === 'add_tag' && tag) {
        const nextTags = [...new Set([...(lead.tags || []), tag])];
        await store.updateLead(id, { tags: nextTags });
        updatedCount += 1;
      } else if (action === 'change_service' && serviceInterest) {
        await store.updateLead(id, { serviceInterests: [serviceInterest] });
        updatedCount += 1;
      } else if (action === 'schedule_followup' && callbackTime) {
        if (storedCallRestriction(lead)) {
          skippedCount += 1;
          continue;
        }
        await store.updateLead(id, { callbackTime, followUpStatus: 'scheduled' });
        if (followupNote) {
          await store.addLeadNote(id, { text: `Bulk follow-up (${callbackTime}): ${followupNote}`, author: actor });
        }
        updatedCount += 1;
      } else if (action === 'archive') {
        await store.updateLead(id, { archived: true });
        updatedCount += 1;
      } else if (action === 'restore') {
        await store.updateLead(id, { archived: false });
        updatedCount += 1;
      } else if (action === 'add_to_campaign') {
        const phone = outboundRecordPhone(lead);
        const pref = phone && contacts ? getOutboundContactPermission(contacts, phone, lead) : null;
        const isDnc = Boolean(pref ? pref.optOutStatus : storedCallRestriction(lead));
        if (!phone || isDnc || lead.archived) {
          skippedCount += 1;
        } else {
          eligibleForCampaign.push(lead);
        }
      }
    }

    if (action === 'add_to_campaign') {
      if (eligibleForCampaign.length === 0) {
        return res.status(400).json({
          error: 'No eligible customers selected (Do Not Call, archived, or invalid-phone records were excluded).',
          skippedCount
        });
      }
      const agent = await store.getAgent();
      const campaign = await store.createCampaign({
        name: campaignName || `Selected Customers (${eligibleForCampaign.length})`,
        purpose: 'Selected customer outreach (draft — start manually from Campaigns)',
        agentId: agent?.agentId || 'agent-default',
        leadIds: eligibleForCampaign.map((l) => l.leadId),
        status: 'draft',
        maxConcurrency: 1
      });
      return res.status(201).json({
        ok: true,
        updatedCount: eligibleForCampaign.length,
        skippedCount,
        campaign
      });
    }

    return res.json({ ok: true, updatedCount, skippedCount });
  });

  // Authorised Customer Export (CSV & Excel .xlsx, Filtered / Selected / All, Formula-Safe)
  router.get('/export', auth, requireRole('admin', 'manager'), async (req, res) => {
    const format = String(req.query.format || 'csv').toLowerCase();
    const scope = String(req.query.scope || 'filtered').toLowerCase();
    const selectedIds = req.query.leadIds
      ? new Set(String(req.query.leadIds).split(',').map((x) => x.trim()).filter(Boolean))
      : null;

    const { rows } = await queryEnrichedLeads(req, { ignoreFilters: scope === 'all' });
    const exportRows = scope === 'selected' && selectedIds && selectedIds.size > 0
      ? rows.filter((r) => selectedIds.has(r.leadId))
      : rows;

    const qualFields = getCompanyQualification({ store }).fields;
    const dateTag = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    if (format === 'xlsx' || format === 'excel') {
      const buf = await buildLeadsXlsxBuffer(exportRows, { qualificationFields: qualFields });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="customers-${dateTag}.xlsx"`);
      return res.send(buf);
    }

    const csv = buildLeadsCsv(exportRows, { qualificationFields: qualFields });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="customers-${dateTag}.csv"`);
    return res.send(csv);
  });

  router.post('/parse-sheet', auth, validateZod(parseSheetSchema), async (req, res) => {
    try {
      const parsed = await parseUploadedSheet(req.validated);
      return res.json({ ok: true, ...parsed });
    } catch (err) {
      return res.status(err?.statusCode || 400).json({
        ok: false,
        error: err?.message || 'Could not read the uploaded spreadsheet.',
        code: err?.code || 'SHEET_PARSE_FAILED'
      });
    }
  });

  router.post('/', auth, validateZod(createLeadSchema), async (req, res) => {
    const { preventDuplicate, initialNote, ...leadPayload } = req.validated;
    if (leadPayload.email && !EMAIL_RE.test(leadPayload.email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    const invalidServices = unapprovedServiceNames(store, leadPayload.serviceInterests);
    if (invalidServices.length) return res.status(400).json({ error: `Select services from this company's approved catalog: ${invalidServices.join(', ')}.` });

    const normalized = leadPayload.phone ? canonicalPhoneKey(leadPayload.phone) : '';
    if (preventDuplicate && normalized) {
      const existing = await store.findLeadByPhone(normalized);
      if (existing && !existing.archived) {
        return res.status(409).json({
          code: 'DUPLICATE_CUSTOMER',
          error: `A customer with this mobile number already exists (${existing.name || normalized}).`,
          existingLead: {
            leadId: existing.leadId,
            name: existing.name,
            phone: maskPhoneForRole(existing.phone || existing.normalizedPhone, req.user?.role || 'agent')
          }
        });
      }
    }

    const budgetInfo = formatIndianBudget({
      budget: leadPayload.budget,
      budgetMin: leadPayload.budgetMin,
      budgetMax: leadPayload.budgetMax
    });

    const lead = await store.createLead({
      ...leadPayload,
      phone: normalized || leadPayload.phone,
      normalizedPhone: normalized,
      budgetMin: budgetInfo.budgetMin,
      budgetMax: budgetInfo.budgetMax,
      budget: leadPayload.budget || (budgetInfo.display !== 'Not Discussed' ? budgetInfo.display : ''),
      ...(leadPayload.assignedAgent && leadPayload.assignedAgent !== 'Unassigned'
        ? { assignedAt: new Date().toISOString() }
        : {}),
      isSample: false
    });

    if (initialNote && initialNote.trim()) {
      await store.addLeadNote(lead.leadId, {
        text: initialNote.trim(),
        author: req.user?.name || 'Team'
      });
    }
    const refreshed = (await store.getLead(lead.leadId)) || lead;
    res.status(201).json({ lead: refreshed });
  });

  router.post('/import', auth, validateZod(importLeadsSchema), async (req, res) => {
    const duplicateStrategy = req.validated.duplicateStrategy || 'skip';
    const existingList = await store.listLeads({ includeArchived: true });
    const existingByPhone = new Map();
    for (const l of existingList) {
      const pk = canonicalPhoneKey(l.normalizedPhone || l.phone);
      if (pk && !existingByPhone.has(pk)) existingByPhone.set(pk, l);
    }

    const seenInBatch = new Set();
    const imported = [];
    const updated = [];
    const skippedDuplicates = [];
    const invalidRows = [];

    for (const item of req.validated.leads) {
      const cleanName = String(item.name || '').trim();
      const rawPhone = String(item.phone || '').trim();
      const cleanEmail = String(item.email || '').trim();

      if (!cleanName) {
        invalidRows.push({ name: '', phone: rawPhone, email: cleanEmail, reason: 'Missing customer name' });
        continue;
      }
      if (!rawPhone) {
        invalidRows.push({ name: cleanName, phone: '', email: cleanEmail, reason: 'Missing mobile number' });
        continue;
      }
      if (cleanEmail && !EMAIL_RE.test(cleanEmail)) {
        invalidRows.push({ name: cleanName, phone: rawPhone, email: cleanEmail, reason: 'Invalid email address format' });
        continue;
      }

      const strictPhone = normalizeOutboundPhone(rawPhone);
      const fallbackPhone = isValidPhoneNumber(rawPhone) ? normalizePhoneNumber(rawPhone) : '';
      const normalizedPhone = strictPhone || (fallbackPhone.startsWith('+') ? fallbackPhone : '');
      if (!normalizedPhone) {
        invalidRows.push({ name: cleanName, phone: rawPhone, email: cleanEmail, reason: 'Invalid phone number format' });
        continue;
      }

      if (seenInBatch.has(normalizedPhone)) {
        skippedDuplicates.push({ name: cleanName, phone: normalizedPhone, reason: 'Duplicate row inside uploaded file' });
        continue;
      }
      seenInBatch.add(normalizedPhone);

      const existingLead = existingByPhone.get(normalizedPhone);
      const invalidServices = unapprovedServiceNames(store, item.serviceInterests, existingLead?.serviceInterests || []);
      if (invalidServices.length) {
        invalidRows.push({ name: cleanName, phone: normalizedPhone, email: cleanEmail, reason: `Service is not in this company's approved catalog: ${invalidServices.join(', ')}` });
        continue;
      }
      if (existingLead) {
        if (duplicateStrategy === 'update_empty') {
          // Never overwrite existing verified fields or DNC restrictions automatically
          const verifiedSet = new Set(existingLead.manuallyVerifiedFields || []);
          const safePatch = {};
          if (!existingLead.email && cleanEmail && !verifiedSet.has('email')) safePatch.email = cleanEmail;
          if (!existingLead.businessName && item.businessName && !verifiedSet.has('businessName')) safePatch.businessName = item.businessName;
          if (!existingLead.businessType && item.businessType && !verifiedSet.has('businessType')) safePatch.businessType = item.businessType;
          if (!existingLead.website && item.website && !verifiedSet.has('website')) safePatch.website = item.website;
          if (!existingLead.city && item.city && !verifiedSet.has('city')) safePatch.city = item.city;
          if (!existingLead.project && item.project && !verifiedSet.has('project')) safePatch.project = item.project;
          if (!(existingLead.serviceInterests || []).length && item.serviceInterests?.length && !verifiedSet.has('serviceInterests')) {
            safePatch.serviceInterests = item.serviceInterests;
          }
          if (!existingLead.budget && item.budget && !verifiedSet.has('budget')) {
            const bi = formatIndianBudget({ budget: item.budget });
            safePatch.budget = item.budget;
            if (bi.budgetMin) safePatch.budgetMin = bi.budgetMin;
            if (bi.budgetMax) safePatch.budgetMax = bi.budgetMax;
          }
          if (!existingLead.propertyType && item.propertyType && !verifiedSet.has('propertyType')) safePatch.propertyType = item.propertyType;
          if (Object.keys(safePatch).length > 0) {
            const up = await store.updateLead(existingLead.leadId, safePatch);
            updated.push(up);
            continue;
          }
        }
        skippedDuplicates.push({ name: cleanName, phone: normalizedPhone, reason: 'Already exists in CRM' });
        continue;
      }

      // Imports never create call or WhatsApp permission, regardless of uploaded columns.
      const consentBasis = 'pending_verification';
      const cleanCustomFields = {};
      if (item.customFields && typeof item.customFields === 'object') {
        for (const [k, v] of Object.entries(item.customFields)) {
          const ck = String(k || '').trim().slice(0, 80);
          const cv = String(v || '').trim().slice(0, 500);
          if (ck && cv) cleanCustomFields[ck] = cv;
        }
      }

      const budgetInfo = formatIndianBudget({ budget: item.budget });
      const lead = await store.createLead({
        ...item,
        name: cleanName,
        phone: normalizedPhone,
        normalizedPhone,
        email: cleanEmail,
        project: String(item.project || '').trim(),
        budget: item.budget || '',
        budgetMin: budgetInfo.budgetMin,
        budgetMax: budgetInfo.budgetMax,
        followUpStatus: 'none',
        customFields: cleanCustomFields,
        consentBasis,
        leadSource: item.leadSource || 'csv_import',
        isSample: false
      });
      existingByPhone.set(normalizedPhone, lead);
      imported.push(lead);
    }

    res.status(201).json({
      count: imported.length,
      imported: imported.length,
      updatedCount: updated.length,
      skippedDuplicatesCount: skippedDuplicates.length,
      duplicatesSkipped: skippedDuplicates.length,
      invalidCount: invalidRows.length,
      invalidSkipped: invalidRows.length,
      leads: imported,
      updatedLeads: updated,
      skippedDuplicates,
      invalidRows
    });
  });

  // Lazy-loaded Full Customer Profile (Overview, Calls, Recordings & Transcripts, Follow-ups, Site Visits, Notes, Activity Timeline)
  router.get('/:id', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const lead = await store.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found.' });

    const phoneKey = canonicalPhoneKey(lead.normalizedPhone || lead.phone);
    const [allCalls, allAppointments, customer, memory, allSummaries, allRecordings, allTranscripts, allTransfers, allFollowUps, contacts] = await Promise.all([
      store.listCalls(),
      store.listAppointments(),
      lead.customerId ? store.getCustomer(lead.customerId) : store.findCustomerByPhone(lead.phone),
      lead.customerId ? store.getMemoryByCustomerId(lead.customerId) : store.findMemoryByPhone(lead.phone),
      store.listCallSummaries ? store.listCallSummaries() : Promise.resolve([]),
      store.listRecordings ? store.listRecordings() : Promise.resolve([]),
      store.listTranscripts ? store.listTranscripts() : Promise.resolve([]),
      store.listTransfers ? store.listTransfers() : Promise.resolve([]),
      store.listFollowUps ? store.listFollowUps() : Promise.resolve([]),
      readOutboundContacts(store, { requireCurrent: false }).catch(() => null)
    ]);

    // Associate all genuine individual calls for this lead/phone without merging them
    const callsMap = new Map();
    for (const c of allCalls) {
      if (c.leadId === lead.leadId || (phoneKey && canonicalPhoneKey(c.normalizedPhone || c.userPhoneNumber) === phoneKey)) {
        callsMap.set(c.callId, c);
      }
    }
    const calls = [...callsMap.values()].sort(
      (a, b) => new Date(b.startedAt || b.createdAt || 0).getTime() - new Date(a.startedAt || a.createdAt || 0).getTime()
    );
    const callIdSet = new Set(calls.map((c) => c.callId));

    const appointments = allAppointments
      .filter((a) => a.leadId === lead.leadId || (phoneKey && canonicalPhoneKey(a.leadPhone) === phoneKey))
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

    const transfers = allTransfers
      .filter((t) => t.leadId === lead.leadId || callIdSet.has(t.callId) || (phoneKey && canonicalPhoneKey(t.customerPhone) === phoneKey));
    const transferByCallId = new Map(transfers.map((t) => [t.callId, t]));
    const transferById = new Map(transfers.map((t) => [t.transferId, t]));
    const leadFollowUps = allFollowUps
      .filter((f) => f.leadId === lead.leadId || (phoneKey && canonicalPhoneKey(f.normalizedPhone || f.phone) === phoneKey))
      .map((f) => {
        const enriched = enrichFollowUpTask(f, { lead, customer, transfer: f.transferId ? transferById.get(f.transferId) : null });
        const copy = { ...enriched };
        delete copy._sort;
        copy.phone = maskPhoneForRole(copy.phone, role);
        copy.normalizedPhone = maskPhoneForRole(copy.normalizedPhone, role);
        return copy;
      })
      .sort(compareActionableFollowUps);

    const openLeadFollowUps = leadFollowUps.filter((f) => ['pending', 'scheduled', 'in_progress'].includes(f.status));
    const nextScheduledFollowUp = openLeadFollowUps.find((f) => f.scheduledDateIso) || openLeadFollowUps[0] || null;
    const latestCompletedFollowUp = leadFollowUps.find((f) => f.status === 'completed') || null;
    const pendingExecutiveFollowUps = openLeadFollowUps.filter((f) => f.isSeniorExecutive);

    const summaryByCallId = new Map(allSummaries.map((s) => [s.callId, s]));
    const matchingSummaries = allSummaries
      .filter((s) => s.leadId === lead.leadId || callIdSet.has(s.callId))
      .map((s) => maskCallSummaryForRole(s, role));

    const recByCallId = new Map();
    for (const r of allRecordings) {
      if (!callIdSet.has(r.callId)) continue;
      const prev = recByCallId.get(r.callId);
      if (!prev || (r.status === 'stored' && prev.status !== 'stored')) recByCallId.set(r.callId, r);
    }
    const transcriptByCallId = new Map();
    for (const tr of allTranscripts) {
      if (callIdSet.has(tr.callId)) transcriptByCallId.set(tr.callId, tr);
    }

    const latestAppt = appointments.find((a) => a.status !== 'cancelled') || null;
    const enrichedLead = serializeLead(lead, contacts, role, {
      calls: calls.filter((c) => c.channel === 'samvaad_inbound' || c.channel === 'samvaad_outbound'),
      callCount: calls.filter((c) => c.channel === 'samvaad_inbound' || c.channel === 'samvaad_outbound').length,
      lastCallAt: calls[0]?.startedAt || '',
      latestAppt,
      siteVisitStatus: latestAppt?.status || '',
      stageLabelMap: Object.fromEntries([...SALES_STAGES, ...pipelineStagesForStore(store)].map((stage) => [stage.id, stage.label])),
      includeFull: true
    });

    const enrichedCalls = calls.map((c) => {
      const s = summaryByCallId.get(c.callId);
      const rec = recByCallId.get(c.callId) || null;
      const tr = transferByCallId.get(c.callId) || null;
      const tDoc = transcriptByCallId.get(c.callId) || null;
      const delivery = resolveCallDeliveryStatus(c);
      const callInt = resolveCallIndividualInterest(c, s);
      const trInfo = resolveHumanTransferStatus(c, tr);
      const hasRecording = Boolean(rec && rec.status === 'stored' && (rec.storagePath || rec.filePath));
      return {
        ...c,
        userPhoneNumber: maskPhoneForRole(c.userPhoneNumber, role),
        agentPhoneNumber: maskPhoneForRole(c.agentPhoneNumber, role),
        callDeliveryStatus: delivery.code,
        callDeliveryLabel: delivery.label,
        callInterest: callInt.code,
        callInterestLabel: callInt.label,
        humanTransferStatus: trInfo.code,
        humanTransferLabel: trInfo.label,
        summaryStatus: s?.analysisStatus || c.summaryStatus || '',
        callOutcome: s?.callOutcome || c.callOutcome || '',
        aiSummary: s?.summaryText || c.aiSummary || '',
        sentiment: s?.sentiment || c.sentiment || '',
        hasRecording,
        recordingId: rec?.recordingId || '',
        recordingStatus: rec?.status || '',
        playbackUrl: hasRecording ? `/api/recordings/${rec.recordingId}/audio` : '',
        transcriptText: tDoc?.fullText || s?.transcript || c.transcriptText || '',
        transcriptTurns: s?.transcriptTurns?.length ? s.transcriptTurns : (tDoc?.turns?.length ? tDoc.turns : (c.transcriptTurns || []))
      };
    });

    // Clean business-facing Activity Timeline (no developer/webhook noise)
    const timeline = [];
    if (lead.createdAt) {
      timeline.push({
        id: `created-${lead.leadId}`,
        type: String(lead.leadSource || '').includes('import') ? 'customer_imported' : 'customer_created',
        title: String(lead.leadSource || '').includes('import') ? 'Customer imported' : 'Customer created',
        detail: lead.project ? `Project: ${lead.project}` : 'Added to Customers & Leads',
        timestamp: lead.createdAt,
        source: lead.leadSource || 'CRM'
      });
    }
    for (const c of enrichedCalls) {
      timeline.push({
        id: `call-${c.callId}`,
        type: c.direction === 'inbound' ? 'incoming_call' : 'outgoing_call',
        title: `${c.direction === 'inbound' ? 'Incoming call received' : 'Outgoing call'} (${c.callDeliveryLabel})`,
        detail: c.aiSummary || `Duration: ${Math.round(c.durationSeconds || 0)}s · Interest: ${c.callInterestLabel}`,
        timestamp: c.startedAt || c.createdAt,
        source: c.channel === 'browser_mic' ? 'Browser Test' : 'Phone Call',
        callId: c.callId
      });
    }
    for (const sh of (lead.stageHistory || [])) {
      timeline.push({
        id: `stage-${sh.changedAt}`,
        type: 'stage_changed',
        title: `Sales stage updated to ${pipelineStageLabelForStore(store, sh.toStage)}`,
        detail: sh.reason || `Updated by ${sh.changedBy || 'Team'}`,
        timestamp: sh.changedAt,
        source: sh.changedBy || 'Team'
      });
    }
    for (const ah of (lead.assignmentHistory || [])) {
      timeline.push({
        id: `assign-${ah.assignedAt}`,
        type: 'executive_assigned',
        title: `Assigned to ${ah.assignedTo}`,
        detail: `Changed from ${ah.previousAssignee || 'Unassigned'} by ${ah.assignedBy || 'Admin'}`,
        timestamp: ah.assignedAt,
        source: ah.assignedBy || 'Admin'
      });
    }
    for (const ap of appointments) {
      timeline.push({
        id: `appointment-${ap.appointmentId}`,
        type: 'appointment',
        title: ap.status === 'confirmed' ? 'Appointment confirmed' : 'Appointment requested',
        detail: [ap.appointmentType, ap.subject, ap.confirmedDateIso ? `${ap.confirmedDateIso} ${ap.confirmedTimeSlot || ''}`.trim() : (ap.requestedTime || 'Date pending confirmation')].filter(Boolean).join(' · '),
        timestamp: ap.createdAt,
        source: 'Appointments'
      });
    }
    for (const n of (lead.notes || [])) {
      timeline.push({
        id: `note-${n.noteId}`,
        type: 'note_added',
        title: 'Internal note added',
        detail: n.text,
        timestamp: n.createdAt,
        source: n.author || 'Team'
      });
    }
    for (const fu of leadFollowUps) {
      timeline.push({
        id: `fu-${fu.followUpId}`,
        type: fu.status === 'completed' ? 'followup_completed' : 'followup_scheduled',
        title: fu.status === 'completed'
          ? `Follow-up completed (${fu.followUpTypeLabel})`
          : `Follow-up ${fu.statusLabel.toLowerCase()}: ${fu.followUpTypeLabel}`,
        detail: `${fu.reason || 'Callback task'} · ${fu.dueDisplay}`,
        timestamp: fu.completedAt || fu.updatedAt || fu.createdAt,
        source: fu.assignedExecutive || fu.createdBy || 'Team'
      });
    }
    timeline.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());

    return res.json({
      lead: enrichedLead,
      customer: customer ? { ...customer, phone: maskPhoneForRole(customer.phone, role), normalizedPhone: maskPhoneForRole(customer.normalizedPhone, role) } : null,
      memory: memory ? { ...memory, normalizedPhone: maskPhoneForRole(memory.normalizedPhone, role) } : null,
      calls: enrichedCalls,
      callSummaries: matchingSummaries,
      appointments: appointments.map((a) => ({ ...a, leadPhone: maskPhoneForRole(a.leadPhone, role) })),
      transfers,
      followUps: leadFollowUps,
      followUpSummary: {
        nextScheduledFollowUp,
        latestCompletedFollowUp,
        pendingExecutiveCount: pendingExecutiveFollowUps.length,
        openCount: openLeadFollowUps.length,
        completedCount: leadFollowUps.filter((f) => f.status === 'completed').length
      },
      timeline
    });
  });

  router.patch('/:id', auth, validateZod(updateLeadSchema), async (req, res) => {
    const current = await store.getLead(req.params.id);
    if (!current) return res.status(404).json({ error: 'Lead not found.' });
    const { stageReason, markVerified, initialNote: _dropInitial, ...patch } = req.validated;

    if (patch.email && !EMAIL_RE.test(patch.email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    const invalidServices = patch.serviceInterests === undefined ? [] : unapprovedServiceNames(store, patch.serviceInterests, current.serviceInterests);
    if (invalidServices.length) return res.status(400).json({ error: `Select services from this company's approved catalog: ${invalidServices.join(', ')}.` });

    const before = storedCallRestriction(current);
    const after = storedCallRestriction({ ...current, ...patch });
    const changedPhone = patch.phone !== undefined && outboundRecordPhone({ phone: patch.phone }) !== outboundRecordPhone(current);
    if (before && (!after || patch.doNotCall === false || changedPhone)) {
      return res.status(409).json({
        error: 'Keep the opt-out tied to its original phone. Record verified renewed permission in Make a Call to change calling eligibility.',
        code: 'DNC_PREFERENCE_REVIEW_REQUIRED'
      });
    }

    const actor = req.user?.name || req.user?.email || 'Team';
    const nowIso = new Date().toISOString();

    if (patch.qualification && typeof patch.qualification === 'object') {
      const mergedQual = { ...(current.qualification && typeof current.qualification === 'object' ? current.qualification : {}) };
      for (const [k, v] of Object.entries(patch.qualification)) {
        const cleanVal = String(v ?? '').trim();
        if (cleanVal) mergedQual[k] = cleanVal;
        else delete mergedQual[k];
      }
      patch.qualification = mergedQual;
    }

    if (patch.phone !== undefined) {
      const norm = canonicalPhoneKey(patch.phone);
      if (norm) {
        patch.phone = norm;
        patch.normalizedPhone = norm;
      }
    }

    if (patch.budget !== undefined || patch.budgetMin !== undefined || patch.budgetMax !== undefined) {
      const bi = formatIndianBudget({
        budget: patch.budget !== undefined ? patch.budget : current.budget,
        budgetMin: patch.budgetMin !== undefined ? patch.budgetMin : undefined,
        budgetMax: patch.budgetMax !== undefined ? patch.budgetMax : undefined
      });
      if (patch.budgetMin === undefined) patch.budgetMin = bi.budgetMin;
      if (patch.budgetMax === undefined) patch.budgetMax = bi.budgetMax;
    }

    if (patch.salesStage !== undefined && patch.salesStage !== current.salesStage) {
      if (patch.salesStage && !pipelineStageIdsForStore(store).has(patch.salesStage)) {
        return res.status(400).json({ error: 'Invalid sales stage.' });
      }
      const hist = Array.isArray(current.stageHistory) ? current.stageHistory : [];
      patch.stageHistory = [
        ...hist,
        {
          fromStage: current.salesStage || 'new',
          toStage: patch.salesStage,
          changedBy: actor,
          changedAt: nowIso,
          reason: stageReason || 'Updated manually'
        }
      ];
    }

    if (patch.assignedAgent !== undefined && patch.assignedAgent !== current.assignedAgent) {
      const hist = Array.isArray(current.assignmentHistory) ? current.assignmentHistory : [];
      patch.assignedAt = nowIso;
      patch.assignmentHistory = [
        ...hist,
        {
          assignedTo: patch.assignedAgent,
          previousAssignee: current.assignedAgent || 'Unassigned',
          assignedBy: actor,
          assignedAt: nowIso
        }
      ];
    }

    // Track manually verified fields so delayed/uncertain AI extraction won't overwrite them
    if (markVerified !== false) {
      const verified = new Set(current.manuallyVerifiedFields || []);
      for (const f of EDITABLE_VERIFIED_FIELDS) {
        if (patch[f] !== undefined) verified.add(f);
      }
      if (verified.size > 0) patch.manuallyVerifiedFields = [...verified];
    }

    const optOut = storedCallRestriction(patch) ? optOutFields(`lead:${randomUUID()}`, nowIso) : {};
    const lead = await store.updateLead(req.params.id, { ...patch, ...optOut });
    return res.json({ lead });
  });

  router.post('/:id/notes', auth, validateZod(leadNoteSchema), async (req, res) => {
    const lead = await store.addLeadNote(req.params.id, { text: req.validated.text, author: req.user?.name || 'Team' });
    if (!lead) return res.status(404).json({ error: 'Lead not found.' });
    return res.json({ lead });
  });

  router.delete('/:id', auth, requireRole('admin', 'manager'), async (req, res) => {
    const existing = await store.getLead(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Lead not found.' });
    if (storedCallRestriction(existing)) {
      return res.status(409).json({ error: 'Archive this lead to retain its Do Not Call request.', code: 'DNC_PREFERENCE_REVIEW_REQUIRED' });
    }
    const deleted = await store.deleteLead(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'Lead not found.' });
    return res.json({ ok: true });
  });

  return router;
}
