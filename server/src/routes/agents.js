import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { buildAgentSystemPrompt } from '../prompt.js';
import { requireAuth, requireRole, requireWorkspaceAdminSession, validateZod } from '../middleware/auth.js';
import {
  commitScriptVersionSchema,
  createAgentSchema,
  createCallScriptSchema,
  deployScriptVersionSchema,
  importSarvamScriptSchema,
  importScriptSchema,
  knowledgeSchema,
  pronunciationsInputSchema,
  rollbackScriptVersionSchema,
  saveScriptDraftSchema,
  syncPronunciationsRequestSchema,
  syncSarvamDraftSchema,
  testChatSchema,
  testHumanTransferSchema,
  testSarvamChatSchema,
  testScriptVersionSchema,
  updateAgentSchema,
  updateCallScriptSchema,
  updateHumanTransferSchema,
  updateKnowledgeSchema
} from '../validation/schemas.js';
import { maskPhoneForRole } from '../utils/phone.js';
import { resolveAgentPronunciations } from '../utils/pronunciations.js';
import { maskHumanTransferConfigForRole } from '../services/callTransfer.js';
import { inspectCompanyAgentIdentity } from '../services/companyAgentIdentity.js';
import { withSharedLineLease, leaseOptionsForProviderConfig } from '../services/sharedLineLease.js';
import { providerConfigForStore } from '../services/customerAccounts.js';
import { getCurrentPublishedCompanyScript } from '../services/publishedCompanyScript.js';
import {
  chatCompletion,
  resolveSarvamVoiceMetadata,
  SARVAM_FEMALE_SPEAKERS,
  SARVAM_TTS_MODEL_CAPABILITIES
} from '../services/sarvam.js';
import {
  composeSystemInstructionsFromSections,
  detectDisputedClaimReason,
  detectTechnicalClaimReason,
  extractStructuredScriptSections,
  extractTextFromScriptInput,
  insertUnverifiedClaimsToKnowledge,
  quarantineInvalidKnowledgeClaims
} from '../services/scriptImport.js';
import {
  buildVersionStatusSummary,
  checkSarvamEvalRunStatus,
  commitVersionOnSarvam,
  compareDraftWithSarvam,
  deployApprovedVersion,
  getAgentPronunciationsState,
  getHumanTransferState,
  importCurrentSarvamScript,
  inspectSarvamLiveState,
  previewSarvamScriptImport,
  rollbackDeploymentVersion,
  runSarvamRemoteChatTest,
  runVersionConversationalTests,
  saveAgentPronunciations,
  saveLocalDraftVersion,
  syncAgentPronunciationsToSarvam,
  syncDraftToSarvam,
  syncHumanTransferWithSarvam,
  updateHumanTransferSettings,
  verifyHumanTransferReadiness,
  verifySyncedSarvamDraft
} from '../services/scriptLifecycle.js';
import {
  inspectSarvamKnowledgeBaseState,
  syncVerifiedKnowledgeBaseToSarvam
} from '../services/sarvamMcp.js';

function maskAgentForRole(agent, role) {
  if (!agent) return agent;
  return {
    ...agent,
    pronunciations: resolveAgentPronunciations(agent.pronunciations),
    fallbackPhone: agent.fallbackPhone ? maskPhoneForRole(agent.fallbackPhone, role) : '',
    humanTransferConfig: maskHumanTransferConfigForRole(agent.humanTransferConfig || {}, role)
  };
}

function maskTransferStateForRole(state, role) {
  if (!state) return state;
  return {
    ...state,
    config: maskHumanTransferConfigForRole(state.config || {}, role),
    sarvamStatus: state.sarvamStatus
      ? {
          ...state.sarvamStatus,
          draftDestination: state.sarvamStatus.draftDestination
            ? maskPhoneForRole(state.sarvamStatus.draftDestination, role)
            : ''
        }
      : state.sarvamStatus
  };
}

function maskLiveStateForRole(liveState, role) {
  if (!liveState || !liveState.mcpAgentInspection) return liveState;
  const ct = liveState.mcpAgentInspection.draftCallTransfer;
  if (!ct) return liveState;
  return {
    ...liveState,
    mcpAgentInspection: {
      ...liveState.mcpAgentInspection,
      draftCallTransfer: {
        configured: Boolean(ct.configured),
        type: ct.type || '',
        destinationType: ct.destinationType || '',
        destinationPhone: ct.destinationPhone ? maskPhoneForRole(ct.destinationPhone, role) : ''
      }
    }
  };
}

const chatSessions = new Map();
const SESSION_TTL_MS = 60 * 60 * 1000;
const MAX_HISTORY = 14;

export function createAgentsRouter({ config, store }) {
  const router = Router();
  const auth = requireAuth(config, store);
  const workspaceAdminOnly = requireWorkspaceAdminSession(config, store);


  router.get('/voices', auth, (_req, res) => {
    const models = Object.entries(SARVAM_FEMALE_SPEAKERS).map(([model, speakers]) => {
      const cap = SARVAM_TTS_MODEL_CAPABILITIES[model] || {};
      return {
        model,
        label: cap.label || model,
        recommended: Boolean(cap.recommended),
        capabilities: cap,
        speakers
      };
    });
    res.json({ models, byModel: SARVAM_FEMALE_SPEAKERS, capabilitiesByModel: SARVAM_TTS_MODEL_CAPABILITIES });
  });

  router.get('/', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const agents = await store.listAgents();
    res.json({ agents: agents.map((a) => maskAgentForRole(a, role)) });
  });

  router.post('/', auth, workspaceAdminOnly, requireRole('admin', 'manager'), validateZod(createAgentSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const payload = { ...req.validated };
    const voiceMeta = resolveSarvamVoiceMetadata(payload.ttsModel, payload.voice);
    payload.ttsModel = voiceMeta.model;
    payload.voice = voiceMeta.speaker;
    if (!payload.sarvamVoiceInternalId && voiceMeta.internalId) {
      payload.sarvamVoiceInternalId = voiceMeta.internalId;
    }
    const agent = await store.createAgent(payload);
    res.status(201).json({ agent: maskAgentForRole(agent, role) });
  });

  router.get('/knowledge/items', auth, workspaceAdminOnly, async (req, res) => {
    await quarantineInvalidKnowledgeClaims({ store });
    const items = await store.listKnowledge(req.query.project);
    res.json({ items });
  });

  // Only the original (default) company may adopt the pre-multi-company remote KB name; other companies
  // always get their own "<Company> Verified Facts" KB so no facts leak across companies.
  async function legacyKbNameAllowed() {
    const ctx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
    return ctx ? ctx.isDefault !== false : true;
  }

  router.get('/knowledge/items/sarvam', auth, workspaceAdminOnly, async (_req, res) => {
    await quarantineInvalidKnowledgeClaims({ store });
    const [items, settings] = await Promise.all([
      store.listKnowledge(),
      store.getSettings()
    ]);
    const providerConfig = typeof store.resolveProviderConfig === 'function'
      ? await store.resolveProviderConfig(config)
      : config;
    const verifiedItems = items.filter((i) => i.verificationStatus === 'verified' && i.allowedToStateOnCall);
    const unverifiedItems = items.filter((i) => !(i.verificationStatus === 'verified' && i.allowedToStateOnCall));
    const sarvamState = await inspectSarvamKnowledgeBaseState({
      config: providerConfig,
      store,
      appId: providerConfig.samvaadExpectedAppId,
      allowLegacyKbName: await legacyKbNameAllowed()
    }).catch((err) => ({
      ok: false,
      connected: false,
      error: err?.message || 'Unable to inspect Sarvam Knowledge Bases.',
      kbs: [],
      attachedKbs: [],
      files: []
    }));

    return res.json({
      ok: true,
      localSummary: {
        totalCount: items.length,
        verifiedCount: verifiedItems.length,
        blockedOrPendingCount: unverifiedItems.length
      },
      lastSync: settings?.sarvamKbSync || null,
      sarvam: sarvamState
    });
  });

  router.post('/knowledge/items/sarvam/sync', auth, workspaceAdminOnly, requireRole('admin'), async (req, res) => {
    await quarantineInvalidKnowledgeClaims({ store });
    const items = await store.listKnowledge();
    const providerConfig = typeof store.resolveProviderConfig === 'function'
      ? await store.resolveProviderConfig(config)
      : config;
    const result = await syncVerifiedKnowledgeBaseToSarvam({
      config: providerConfig,
      store,
      appId: providerConfig.samvaadExpectedAppId,
      allowLegacyKbName: await legacyKbNameAllowed(),
      knowledgeItems: items,
      attachToAgent: req.body?.attachToAgent !== false
    });
    if (!result.ok) {
      const codeStatus = result.code === 'NO_VERIFIED_FACTS'
        ? 400
        : result.requiresSarvamSso
          ? 401
          : 502;
      return res.status(codeStatus).json(result);
    }
    return res.json(result);
  });

  router.post('/knowledge/items', auth, workspaceAdminOnly, requireRole('admin', 'manager'), validateZod(knowledgeSchema), async (req, res) => {
    const payload = { ...req.validated };
    const wantsVerified = payload.verificationStatus === 'verified' || payload.allowedToStateOnCall === true;
    if (wantsVerified && !['admin', 'manager'].includes(req.user?.role || '')) {
      return res.status(403).json({ error: 'Only authorised managers or administrators can approve company information for live calls.' });
    }
    const techReason = detectTechnicalClaimReason(payload.claim, payload.sourceReference);
    if (techReason) {
      if (wantsVerified) {
        return res.status(400).json({ error: `This entry cannot be approved for customers (${techReason}).` });
      }
      payload.verificationStatus = 'quarantined';
      payload.quarantineReason = techReason;
      payload.allowedToStateOnCall = false;
    }
    const disputedReason = detectDisputedClaimReason(payload.claim);
    if (disputedReason) {
      if (wantsVerified) {
        return res.status(400).json({ error: `This entry contains a disputed claim and cannot be approved for customer calls (${disputedReason}).` });
      }
      payload.verificationStatus = 'disputed';
      payload.quarantineReason = disputedReason;
      payload.allowedToStateOnCall = false;
    }
    if (payload.verificationStatus === 'verified' && payload.allowedToStateOnCall) {
      payload.approvedBy = req.user?.email || req.user?.name || 'Admin';
      payload.approvedAt = new Date().toISOString();
    }
    const item = await store.createKnowledge(payload);
    return res.status(201).json({ item });
  });

  router.patch('/knowledge/items/:itemId', auth, workspaceAdminOnly, requireRole('admin', 'manager'), validateZod(updateKnowledgeSchema), async (req, res) => {
    const existing = await store.getKnowledge(req.params.itemId);
    if (!existing) return res.status(404).json({ error: 'Knowledge item not found.' });

    const patch = Object.fromEntries(Object.keys(req.body || {}).map((key) => [key, req.validated[key]]));
    const nextClaim = patch.claim !== undefined ? patch.claim : existing.claim;
    const nextSrc = patch.sourceReference !== undefined ? patch.sourceReference : existing.sourceReference;
    const nextStatus = patch.verificationStatus !== undefined ? patch.verificationStatus : existing.verificationStatus;
    const nextAllowed = patch.allowedToStateOnCall !== undefined ? patch.allowedToStateOnCall : existing.allowedToStateOnCall;

    if ((patch.verificationStatus === 'verified' || patch.allowedToStateOnCall === true) && !['admin', 'manager'].includes(req.user?.role || '')) {
      return res.status(403).json({ error: 'Only authorised managers or administrators can approve company information for live calls.' });
    }

    const techReason = detectTechnicalClaimReason(nextClaim, nextSrc);
    if (techReason && (nextStatus === 'verified' || nextAllowed === true)) {
      return res.status(400).json({ error: `Technical or workflow content cannot be approved for live customer calls (${techReason}).` });
    }
    const disputedReason = detectDisputedClaimReason(nextClaim);
    if ((disputedReason || existing.verificationStatus === 'disputed') && (nextStatus === 'verified' || nextAllowed === true)) {
      return res.status(400).json({ error: `Disputed claims cannot be approved for live customer calls${disputedReason ? ` (${disputedReason})` : ''}.` });
    }
    if (nextStatus === 'disputed' || nextStatus === 'quarantined') {
      patch.allowedToStateOnCall = false;
    }
    if (nextStatus === 'verified' && nextAllowed === true) {
      patch.approvedBy = req.user?.email || req.user?.name || 'Admin';
      patch.approvedAt = new Date().toISOString();
    }

    const item = await store.updateKnowledge(req.params.itemId, patch);
    return res.json({ item });
  });

  router.delete('/knowledge/items/:itemId', auth, workspaceAdminOnly, requireRole('admin', 'manager'), async (req, res) => {
    const deleted = await store.deleteKnowledge(req.params.itemId);
    if (!deleted) return res.status(404).json({ error: 'Knowledge item not found.' });
    return res.json({ ok: true });
  });

  router.get('/:id/calling-options', auth, async (req, res) => {
    const agent = await store.getAgent(req.params.id);
    if (!agent || agent.agentId !== req.params.id) return res.status(404).json({ error: 'AI agent not found.' });
    const [scripts, versions, providerConfig] = await Promise.all([
      store.listCallScripts(agent.agentId, { includeArchived: false }),
      store.listScriptVersions(agent.agentId),
      providerConfigForStore(store, config)
    ]);
    const customerAccount = providerConfig.providerAccountMode === 'customer_account';
    const current = customerAccount ? await getCurrentPublishedCompanyScript(store) : null;
    const currentVersion = current?.agent.agentId === agent.agentId ? current.version : null;
    const companyContext = customerAccount && typeof store.companyContext === 'function'
      ? await store.companyContext().catch(() => null)
      : null;
    const published = customerAccount ? [] : scripts.filter((script) =>
      script.status !== 'archived' && !script.archived && !script.isArchived && Number(script.publishedVersion) >= 1);
    const publishedVersions = customerAccount
      ? (currentVersion ? [currentVersion] : [])
      : versions.filter((version) => Number(version.sarvamAppVersion) >= 1
        && ['live', 'committed', 'tested'].includes(version.lifecycleStatus));
    return res.json({
      scripts: published.map(({ scriptId, name, callDirection, assistantName, isDefault, publishedVersion, linkedVersionId, outboundGreeting }) => ({
        scriptId, name, callDirection, assistantName, isDefault, publishedVersion, linkedVersionId, outboundGreeting
      })),
      versions: publishedVersions.map(({ versionId, label, sarvamAppVersion, lifecycleStatus, editedConfig }) => ({
        versionId,
        label: customerAccount
          ? `${companyContext?.name || agent.business || 'Company'} — Published CRM script (Sarvam v${sarvamAppVersion})`
          : label,
        sarvamAppVersion, lifecycleStatus,
        editedConfig: {
          assistantName: editedConfig?.assistantName,
          outboundGreeting: editedConfig?.outboundGreeting,
          voice: editedConfig?.voice,
          primaryLanguage: editedConfig?.primaryLanguage
        }
      })),
      transfer: { config: { enabled: Boolean(agent.humanTransferConfig?.enabled), executiveName: agent.humanTransferConfig?.executiveName || '' } }
    });
  });

  router.get('/:id', auth, workspaceAdminOnly, async (req, res) => {
    const role = req.user?.role || 'agent';
    const agent = await store.getAgent(req.params.id);
    if (!agent || agent.agentId !== req.params.id) {
      return res.status(404).json({ error: 'AI agent not found.' });
    }
    return res.json({ agent: maskAgentForRole(agent, role) });
  });

  router.patch('/:id', auth, workspaceAdminOnly, requireRole('admin', 'manager'), validateZod(updateAgentSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    if (
      role !== 'admin' &&
      (req.validated.fallbackPhone !== undefined || req.validated.humanTransferConfig !== undefined)
    ) {
      return res.status(403).json({
        error: 'Only an Admin can modify executive forwarding destination numbers or transfer routing.',
        code: 'ADMIN_ONLY_TRANSFER_DESTINATION'
      });
    }
    const existingAgent = await store.getAgent(req.params.id);
    if (!existingAgent) return res.status(404).json({ error: 'AI agent not found.' });
    const patch = { ...req.validated };
    if (patch.ttsModel !== undefined || patch.voice !== undefined) {
      const voiceMeta = resolveSarvamVoiceMetadata(
        patch.ttsModel ?? existingAgent.ttsModel,
        patch.voice ?? existingAgent.voice
      );
      patch.ttsModel = voiceMeta.model;
      patch.voice = voiceMeta.speaker;
      if (!patch.sarvamVoiceInternalId && voiceMeta.internalId) {
        patch.sarvamVoiceInternalId = voiceMeta.internalId;
      }
    }
    const agent = await store.updateAgent(req.params.id, patch);
    if (!agent) return res.status(404).json({ error: 'AI agent not found.' });
    return res.json({ agent: maskAgentForRole(agent, role) });
  });

  router.delete('/:id', auth, workspaceAdminOnly, requireRole('admin', 'manager'), async (req, res) => {
    const all = await store.listAgents();
    if (all.length <= 1) {
      return res.status(400).json({ error: 'Cannot delete the last remaining AI agent.' });
    }
    const deleted = await store.deleteAgent(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'AI agent not found.' });
    return res.json({ ok: true });
  });

  const handleAgentTextChat = async (req, res) => {
    const { message, sessionId: incomingId, agentId, scriptVersionId, customerMemorySummary, direction } = req.validated;
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    if (!providerConfig.sarvamApiKey) {
      return res.status(503).json({ error: 'SARVAM_API_KEY is missing in server/.env' });
    }

    const agent = await store.getAgent(agentId || req.params.id);
    if (!agent) return res.status(404).json({ error: 'No active AI agent configured.' });
    const versionDoc = scriptVersionId ? await store.getScriptVersion(scriptVersionId) : null;
    if (scriptVersionId && !versionDoc) {
      return res.status(404).json({ error: 'Selected script version was not found.' });
    }
    const knowledge = await store.listKnowledge();
    const systemPrompt = buildAgentSystemPrompt(agent, knowledge, {
      direction,
      versionConfig: versionDoc?.editedConfig || null,
      customerMemorySummary: customerMemorySummary || ''
    });

    const sessionId = incomingId || randomUUID();
    const prev = chatSessions.get(sessionId);
    const history = prev && Date.now() - prev.updatedAt < SESSION_TTL_MS ? prev.messages : [];
    const nextMessage = { role: 'user', content: message };

    try {
      const result = await chatCompletion({
        apiKey: providerConfig.sarvamApiKey,
        model: providerConfig.sarvamChatModel,
        messages: [{ role: 'system', content: systemPrompt }, ...history, nextMessage],
        temperature: 0.5,
        maxTokens: 350
      });

      chatSessions.set(sessionId, {
        messages: [...history, nextMessage, { role: 'assistant', content: result.reply }].slice(-MAX_HISTORY),
        updatedAt: Date.now()
      });

      return res.json({
        sessionId,
        reply: result.reply,
        model: result.model,
        agentId: agent.agentId,
        agentName: agent.name
      });
    } catch (err) {
      return res.status(err.statusCode || 502).json({ error: err.message });
    }
  };

  router.post('/:id/test-chat', auth, workspaceAdminOnly, validateZod(testChatSchema), handleAgentTextChat);

  // Live Sarvam Deployment Inspection (read-only)
  router.get('/:id/sarvam-live', auth, workspaceAdminOnly, async (req, res) => {
    const role = req.user?.role || 'agent';
    const agent = await store.getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'AI agent not found.' });
    const liveState = await inspectSarvamLiveState({ config, store });
    return res.json(maskLiveStateForRole(liveState, role));
  });

  // List Script Versions + Authoring & CRM endpoints overview
  router.get('/:id/versions', auth, workspaceAdminOnly, async (req, res) => {
    const role = req.user?.role || 'agent';
    const agent = await store.getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'AI agent not found.' });
    const [liveState, versions, audits, providerConfig, selectedCompany] = await Promise.all([
      inspectSarvamLiveState({ config, store }),
      store.listScriptVersions(agent.agentId),
      typeof store.listScriptAudits === 'function' ? store.listScriptAudits(agent.agentId, 40) : Promise.resolve([]),
      providerConfigForStore(store, config),
      typeof store.companyContext === 'function' ? store.companyContext() : Promise.resolve(null)
    ]);
    const deploymentOwnerCompanyId = String(providerConfig.sarvamDeploymentOwnerCompanyId || '');
    const publicationScope = providerConfig.providerAccountMode !== 'customer_account'
      || Boolean(deploymentOwnerCompanyId && selectedCompany?.companyId === deploymentOwnerCompanyId)
      ? 'inbound_and_instant_outbound'
      : 'instant_outbound';
    const persistence = typeof store.getMode === 'function' ? store.getMode() : null;
    const maskedAudits = role === 'admin' || role === 'manager'
      ? audits
      : audits.map((a) => ({ ...a, editorEmail: '' }));
    const statusSummary = buildVersionStatusSummary({
      versions,
      liveState,
      persistence,
      activeVersionId: String(req.query?.versionId || '')
    });
    return res.json({
      versions,
      liveState: maskLiveStateForRole(liveState, role),
      statusSummary,
      publicationScope,
      audits: maskedAudits,
      persistence,
      crmEndpoints: {
        onStartPath: '/api/crm/on-start',
        onEndWebhookPath: '/api/webhooks/samvaad',
        publicWebhookBaseUrlConfigured: Boolean(config.publicWebhookBaseUrl),
        crmLookupTokenConfigured: Boolean(config.crmLookupToken)
      }
    });
  });

  // Sales Script Import (Paste, .txt, .docx, .pdf) — NEVER auto-verifies extracted claims
  router.post('/:id/scripts/import', auth, workspaceAdminOnly, requireRole('admin', 'manager'), validateZod(importScriptSchema), async (req, res) => {
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    const agent = await store.getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'AI agent not found.' });

    const {
      filename,
      mimeType,
      fileBase64,
      rawText,
      useSarvamAi,
      addClaimsToKnowledgeAsUnverified,
      createDraftVersion,
      draftLabel
    } = req.validated;

    const extractedDoc = await extractTextFromScriptInput({ filename, mimeType, fileBase64, rawText });
    const { sections, quarantinedClaims, qualityWarnings, looksTechnicalDocument, extractionEngine } = await extractStructuredScriptSections({
      rawText: extractedDoc.rawText,
      filename: extractedDoc.filename,
      config: providerConfig,
      useSarvamAi
    });

    const isFullMultiSectionPrompt =
      (extractedDoc.rawText.match(/^#{2,3}\s+/gm) || []).length >= 4 &&
      extractedDoc.rawText.length >= 1500;
    const suggestedSystemPrompt = isFullMultiSectionPrompt
      ? extractedDoc.rawText
      : composeSystemInstructionsFromSections({ baseAgent: agent, sections });

    let kbInsertSummary = { created: [], quarantined: [], skippedExisting: 0 };
    if (addClaimsToKnowledgeAsUnverified && (sections.candidateClaims.length > 0 || quarantinedClaims.length > 0)) {
      kbInsertSummary = await insertUnverifiedClaimsToKnowledge({
        store,
        candidateClaims: sections.candidateClaims,
        quarantinedClaims,
        filename: extractedDoc.filename
      });
    }

    let draftVersion = null;
    if (createDraftVersion) {
      draftVersion = await saveLocalDraftVersion({
        store,
        config,
        agentId: agent.agentId,
        createdBy: req.user?.email || req.user?.name || 'Admin',
        input: {
          label: draftLabel || '',
          commitNotes: `Imported sales script from ${extractedDoc.filename} (${extractedDoc.parserUsed}, ${extractionEngine}). Live Sarvam agent untouched.`,
          sourceImport: {
            filename: extractedDoc.filename,
            fileType: extractedDoc.fileType,
            rawText: extractedDoc.rawText,
            importedAt: new Date().toISOString(),
            parserUsed: extractedDoc.parserUsed,
            byteSize: extractedDoc.byteSize
          },
          extractedSections: sections,
          editedConfig: {
            inboundGreeting: sections.inboundGreeting || agent.inboundGreeting,
            outboundGreeting: sections.outboundGreeting || agent.outboundGreeting,
            systemPrompt: suggestedSystemPrompt,
            promptMode: isFullMultiSectionPrompt ? 'exact_sarvam' : 'structured',
            salesPitch: sections.salesPitch || '',
            discoveryQuestions: sections.discoveryQuestions || [],
            objectionHandling: sections.objectionHandling || [],
            faqs: sections.faqs || [],
            handoffConditions: sections.handoffConditions || [],
            closing: sections.closing || '',
            onStartToolEnabled: true,
            onEndWebhookEnabled: true
          }
        }
      });
    }

    return res.status(201).json({
      ok: true,
      sourceImport: {
        filename: extractedDoc.filename,
        fileType: extractedDoc.fileType,
        rawText: extractedDoc.rawText,
        parserUsed: extractedDoc.parserUsed,
        byteSize: extractedDoc.byteSize
      },
      extractionEngine,
      qualityWarnings,
      looksTechnicalDocument,
      extractedSections: sections,
      quarantinedClaims,
      suggestedSystemPrompt,
      knowledgeAddedAsUnverified: kbInsertSummary.created.length,
      knowledgeQuarantined: kbInsertSummary.quarantined.length,
      knowledgeSkippedExisting: kbInsertSummary.skippedExisting,
      draftVersion
    });
  });

  // Save Draft (Local Draft ONLY — never pushes to live Sarvam)
  router.post('/:id/versions/draft', auth, workspaceAdminOnly, requireRole('admin', 'manager'), validateZod(saveScriptDraftSchema), async (req, res) => {
    try {
      const version = await saveLocalDraftVersion({
        store,
        config,
        agentId: req.params.id,
        input: req.validated,
        createdBy: req.user?.email || req.user?.name || 'Admin',
        actor: req.user
      });
      return res.status(201).json({ ok: true, version });
    } catch (err) {
      return res.status(err?.statusCode || 400).json({
        ok: false,
        error: err?.message || 'Unable to save script draft.',
        code: err?.code || 'SAVE_DRAFT_FAILED',
        currentVersion: err?.currentVersion || null,
        persistenceError: err?.persistenceError || '',
        pronunciationCompliance: err?.pronunciationCompliance || null
      });
    }
  });

  // Sync to Sarvam Draft (admin only; uses Sarvam MCP OAuth if configured; never fakes synced state)
  router.post('/:id/versions/:versionId/sync-sarvam', auth, workspaceAdminOnly, requireRole('admin'), validateZod(syncSarvamDraftSchema), async (req, res) => {
    try {
      const pcfg = await providerConfigForStore(store, config);
      const result = await withSharedLineLease(store, () => syncDraftToSarvam({
          store,
          config,
          agentId: req.params.id,
          versionId: req.params.versionId,
          sarvamAccessToken: req.validated.sarvamAccessToken,
          expectedRevision: req.validated.expectedRevision ?? null,
          expectedRemotePromptSha: req.validated.expectedRemotePromptSha || '',
          forceRemoteOverwrite: Boolean(req.validated.forceRemoteOverwrite),
          hasUnsavedChanges: Boolean(req.validated.hasUnsavedChanges),
          actor: req.user
        }), leaseOptionsForProviderConfig(pcfg));
      await store.claimRemoteScript?.();
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        synced: false,
        error: err?.message || 'Sarvam draft sync failed.',
        code: err?.code || 'SARVAM_SYNC_FAILED',
        requiresSarvamSso: Boolean(err?.requiresSarvamSso),
        expired: Boolean(err?.expired),
        unsupportedOperation: Boolean(err?.unsupportedOperation),
        workspaceMismatch: Boolean(err?.workspaceMismatch),
        currentVersion: err?.currentVersion || null,
        remotePromptSha: err?.remotePromptSha || '',
        expectedRemotePromptSha: err?.expectedRemotePromptSha || '',
        persistenceError: err?.persistenceError || '',
        version: err?.version || null,
        draftVerification: err?.draftVerification || null,
        preservedSummary: err?.preservedSummary || null,
        authoringBundle: err?.authoringBundle || null,
        liveSnapshot: err?.liveSnapshot || null
      });
    }
  });

  // Read back and verify Sarvam draft contents before offering Commit (admin only)
  router.get('/:id/versions/:versionId/compare-sarvam', auth, workspaceAdminOnly, requireRole('admin', 'manager'), async (req, res) => {
    try {
      const role = req.user?.role || 'agent';
      const comparison = await compareDraftWithSarvam({
        store,
        config,
        agentId: req.params.id,
        versionId: req.params.versionId
      });
      if (role !== 'admin' && Array.isArray(comparison?.diffs)) {
        comparison.diffs = comparison.diffs.map((row) =>
          row.key === 'humanTransfer'
            ? {
                ...row,
                localValue: String(row.localValue || '').replace(/\+\d[\d\s-]{6,}\d/g, (m) => maskPhoneForRole(m, role)),
                sarvamValue: String(row.sarvamValue || '').replace(/\+\d[\d\s-]{6,}\d/g, (m) => maskPhoneForRole(m, role))
              }
            : row
        );
      }
      return res.json(comparison);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        error: err?.message || 'Unable to compare Local Draft against Sarvam Draft.',
        code: err?.code || 'SARVAM_DRAFT_COMPARE_FAILED'
      });
    }
  });

  router.get('/:id/versions/:versionId/verify-sarvam-draft', auth, workspaceAdminOnly, requireRole('admin'), async (req, res) => {
    try {
      const result = await verifySyncedSarvamDraft({
        store,
        config,
        agentId: req.params.id,
        versionId: req.params.versionId
      });
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        error: err?.message || 'Unable to verify Sarvam draft.',
        code: err?.code || 'SARVAM_DRAFT_VERIFY_FAILED',
        requiresSarvamSso: Boolean(err?.requiresSarvamSso),
        expired: Boolean(err?.expired),
        workspaceMismatch: Boolean(err?.workspaceMismatch)
      });
    }
  });

  // Automated 8-Case Conversational Safety/Quality Tests (+ optional paid Sarvam Cloud Evals after commit + approval)
  router.post('/:id/versions/:versionId/test', auth, workspaceAdminOnly, validateZod(testScriptVersionSchema), async (req, res) => {
    try {
      const result = await runVersionConversationalTests({
        store,
        config,
        agentId: req.params.id,
        versionId: req.params.versionId,
        includeSarvamEvals: Boolean(req.validated.includeSarvamEvals),
        confirmPaidSarvamEvals: Boolean(req.validated.confirmPaidSarvamEvals),
        retryAfterProviderIssue: Boolean(req.validated.retryAfterProviderIssue),
        approvedBy: req.user?.email || req.user?.name || 'Admin'
      });
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 400).json({
        ok: false,
        error: err?.message || 'Unable to run conversational tests.',
        code: err?.code || 'TEST_RUN_FAILED',
        requiresPaidEvalApproval: Boolean(err?.requiresPaidEvalApproval || err?.code === 'PAID_SARVAM_EVAL_APPROVAL_REQUIRED'),
        requiresCommitFirst: Boolean(err?.requiresCommitFirst)
      });
    }
  });

  // Poll Sarvam Cloud Eval run status & results
  router.get('/:id/versions/:versionId/eval-status', auth, workspaceAdminOnly, async (req, res) => {
    try {
      const result = await checkSarvamEvalRunStatus({
        store,
        config,
        agentId: req.params.id,
        versionId: req.params.versionId
      });
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        error: err?.message || 'Unable to fetch Sarvam Cloud Eval run status.',
        code: err?.code || 'SARVAM_EVAL_STATUS_FAILED'
      });
    }
  });

  // Commit New Version on Sarvam (admin only; requires explicit confirmCommit: true approval)
  router.post('/:id/versions/:versionId/commit', auth, workspaceAdminOnly, requireRole('admin'), validateZod(commitScriptVersionSchema), async (req, res) => {
    try {
      const pcfg = await providerConfigForStore(store, config);
      const result = await withSharedLineLease(store, () => commitVersionOnSarvam({
          store,
          config,
          agentId: req.params.id,
          versionId: req.params.versionId,
          confirmCommit: Boolean(req.validated.confirmCommit),
          commitNotes: req.validated.commitNotes,
          approvedBy: req.user?.email || req.user?.name || 'Admin',
          sarvamAccessToken: req.validated.sarvamAccessToken,
          hasUnsavedChanges: Boolean(req.validated.hasUnsavedChanges),
          expectedRevision: req.validated.expectedRevision ?? null,
          actor: req.user
        }), leaseOptionsForProviderConfig(pcfg));
      await store.claimRemoteScript?.();
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        committed: false,
        error: err?.message || 'Sarvam commit failed.',
        code: err?.code || 'SARVAM_COMMIT_FAILED',
        requiresSarvamSso: Boolean(err?.requiresSarvamSso),
        expired: Boolean(err?.expired),
        unsupportedOperation: Boolean(err?.unsupportedOperation),
        workspaceMismatch: Boolean(err?.workspaceMismatch),
        currentVersion: err?.currentVersion || null,
        requiresCommitApproval: Boolean(err?.requiresCommitApproval || err?.code === 'EXPLICIT_COMMIT_APPROVAL_REQUIRED'),
        liveSnapshot: err?.liveSnapshot || null
      });
    }
  });

  // Deploy Approved Version (admin only; requires explicit confirmDeploy, committed Sarvam version, and passing test report)
  router.post('/:id/versions/:versionId/deploy', auth, workspaceAdminOnly, requireRole('admin'), validateZod(deployScriptVersionSchema), async (req, res) => {
    try {
      const pcfg = await providerConfigForStore(store, config);
      const result = await withSharedLineLease(store, async () => {
        const deployed = await deployApprovedVersion({
          store,
          config,
          agentId: req.params.id,
          versionId: req.params.versionId,
          confirmDeploy: req.validated.confirmDeploy,
          commitNotes: req.validated.commitNotes,
          approvedBy: req.user?.email || req.user?.name || 'Admin',
          hasUnsavedChanges: Boolean(req.validated.hasUnsavedChanges),
          expectedRevision: req.validated.expectedRevision ?? null,
          actor: req.user
        });
        if (deployed.deploymentUpdated) {
          const existingRoutes = typeof store.listPlatformRecords === 'function'
            ? await store.listPlatformRecords('inbound_calling_route').catch(() => [])
            : [];
          const activeCompany = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
          const pinnedElsewhere = existingRoutes.some((r) => r.value?.defaultCompanyId && activeCompany?.companyId && r.value.defaultCompanyId !== activeCompany.companyId);
          if (!pinnedElsewhere) {
            await store.markCompanyLive?.({ scriptVersionId: req.params.versionId });
          }
        }
        return deployed;
      }, leaseOptionsForProviderConfig(pcfg));
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        deployed: false,
        error: err?.message || 'Sarvam deployment update failed.',
        code: err?.code || 'SARVAM_DEPLOY_FAILED',
        currentVersion: err?.currentVersion || null,
        observedAppVersion: err?.observedAppVersion ?? null,
        persistenceError: err?.persistenceError || ''
      });
    }
  });

  // Roll Back Deployment Version (admin only)
  router.post('/:id/versions/rollback', auth, workspaceAdminOnly, requireRole('admin'), validateZod(rollbackScriptVersionSchema), async (req, res) => {
    try {
      const pcfg = await providerConfigForStore(store, config);
      const result = await withSharedLineLease(store, async () => {
        const rolledBack = await rollbackDeploymentVersion({
          store,
          config,
          agentId: req.params.id,
          targetVersionId: req.validated.targetVersionId,
          targetAppVersion: req.validated.targetAppVersion,
          confirmRollback: req.validated.confirmRollback,
          reason: req.validated.reason,
          approvedBy: req.user?.email || req.user?.name || 'Admin',
          actor: req.user
        });
        if (rolledBack.deploymentUpdated) {
          const existingRoutes = typeof store.listPlatformRecords === 'function'
            ? await store.listPlatformRecords('inbound_calling_route').catch(() => [])
            : [];
          const activeCompany = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
          const pinnedElsewhere = existingRoutes.some((r) => r.value?.defaultCompanyId && activeCompany?.companyId && r.value.defaultCompanyId !== activeCompany.companyId);
          if (!pinnedElsewhere) {
            await store.markCompanyLive?.({ claim: false, scriptVersionId: req.validated.targetVersionId });
          }
        }
        return rolledBack;
      }, leaseOptionsForProviderConfig(pcfg));
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        rolledBack: false,
        error: err?.message || 'Sarvam deployment rollback failed.',
        code: err?.code || 'SARVAM_ROLLBACK_FAILED',
        persistenceError: err?.persistenceError || ''
      });
    }
  });

  // Agent Pronunciation Dictionary (Hindi/English spoken forms + Sarvam MCP tts.json sync)
  router.get('/:id/pronunciations', auth, workspaceAdminOnly, async (req, res) => {
    try {
      const includeRemote = ['1', 'true', 'yes'].includes(String(req.query?.includeRemote || '').toLowerCase());
      const state = await getAgentPronunciationsState({
        store,
        config,
        agentId: req.params.id,
        includeRemote
      });
      return res.json(state);
    } catch (err) {
      return res.status(err?.statusCode || 500).json({ error: err?.message || 'Unable to load pronunciations.' });
    }
  });

  router.put(
    '/:id/pronunciations',
    auth,
    workspaceAdminOnly,
    requireRole('admin', 'manager'),
    validateZod(pronunciationsInputSchema),
    async (req, res) => {
      try {
        const result = await saveAgentPronunciations({
          store,
          config,
          agentId: req.params.id,
          pronunciations: req.validated,
          user: req.user
        });
        return res.json({
          ...result,
          agent: maskAgentForRole(result.agent, req.user?.role || 'agent')
        });
      } catch (err) {
        return res.status(err?.statusCode || 400).json({ error: err?.message || 'Unable to save pronunciations.' });
      }
    }
  );

  router.post(
    '/:id/pronunciations/sync-sarvam',
    auth,
    workspaceAdminOnly,
    requireRole('admin'),
    validateZod(syncPronunciationsRequestSchema),
    async (req, res) => {
      try {
        const result = await syncAgentPronunciationsToSarvam({
          store,
          config,
          agentId: req.params.id,
          pronunciations: req.validated.pronunciations,
          exactReplace: req.validated.exactReplace,
          sarvamAccessToken: req.validated.sarvamAccessToken,
          dryRun: req.validated.dryRun,
          user: req.user
        });
        return res.status(result.ok ? 200 : (result.requiresSarvamSso ? 409 : 502)).json(result);
      } catch (err) {
        return res.status(err?.statusCode || 502).json({
          ok: false,
          synced: false,
          error: err?.message || 'Unable to sync pronunciations to Sarvam draft.'
        });
      }
    }
  );

  // Human Call Transfer settings & Sarvam Call Forwarding integration
  router.get('/:id/human-transfer', auth, workspaceAdminOnly, async (req, res) => {
    const role = req.user?.role || 'agent';
    const state = await getHumanTransferState({ store, config, agentId: req.params.id });
    return res.json(maskTransferStateForRole(state, role));
  });

  router.put(
    '/:id/human-transfer',
    auth,
    workspaceAdminOnly,
    requireRole('admin', 'manager'),
    validateZod(updateHumanTransferSchema),
    async (req, res) => {
      const role = req.user?.role || 'agent';
      const state = await updateHumanTransferSettings({
        store,
        config,
        agentId: req.params.id,
        patch: req.validated,
        user: req.user
      });
      return res.json(maskTransferStateForRole(state, role));
    }
  );

  router.post('/:id/human-transfer/sync-sarvam', auth, workspaceAdminOnly, requireRole('admin'), async (req, res) => {
    const role = req.user?.role || 'agent';
    const result = await syncHumanTransferWithSarvam({
      store,
      config,
      agentId: req.params.id,
      user: req.user,
      sarvamAccessToken: String(req.body?.sarvamAccessToken || ''),
      dryRun: Boolean(req.body?.dryRun)
    });
    const maskedResult = {
      ...result,
      state: result.state ? maskTransferStateForRole(result.state, role) : result.state
    };
    return res.status(result.ok ? 200 : (result.requiresSarvamSso ? 409 : 502)).json(maskedResult);
  });

  router.post('/:id/human-transfer/test', auth, workspaceAdminOnly, validateZod(testHumanTransferSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const report = await verifyHumanTransferReadiness({
      store,
      config,
      agentId: req.params.id,
      scenario: req.validated.scenario
    });
    return res.json({
      ...report,
      state: report.state ? maskTransferStateForRole(report.state, role) : report.state
    });
  });

  // Import Current Sarvam Script: preview + comparison (admin only)
  router.get('/:id/scripts/import-sarvam/preview', auth, workspaceAdminOnly, requireRole('admin'), async (req, res) => {
    try {
      const target = req.query?.source === 'live' ? 'live' : 'draft';
      const appVersion = req.query?.appVersion ? Number(req.query.appVersion) : null;
      const preview = await previewSarvamScriptImport({
        store,
        config,
        agentId: req.params.id,
        target,
        appVersion: Number.isInteger(appVersion) ? appVersion : null
      });
      return res.json(preview);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        error: err?.message || 'Unable to inspect remote Sarvam script.',
        code: err?.code || 'SARVAM_IMPORT_PREVIEW_FAILED',
        requiresSarvamSso: Boolean(err?.requiresSarvamSso),
        expired: Boolean(err?.expired),
        unsupportedOperation: Boolean(err?.unsupportedOperation)
      });
    }
  });

  // Import Current Sarvam Script into CRM Draft (admin only; requires confirmOverwrite when overwriting existing CRM draft)
  router.post('/:id/scripts/import-sarvam', auth, workspaceAdminOnly, requireRole('admin'), validateZod(importSarvamScriptSchema), async (req, res) => {
    try {
      const result = await importCurrentSarvamScript({
        store,
        config,
        agentId: req.params.id,
        target: req.validated.source === 'live' ? 'live' : 'draft',
        appVersion: req.validated.appVersion ?? null,
        mode: req.validated.overwriteMode || 'new_draft',
        targetVersionId: req.validated.versionId || '',
        confirmOverwrite: Boolean(req.validated.confirmOverwrite),
        sarvamAccessToken: req.validated.sarvamAccessToken || '',
        actor: req.user
      });
      return res.status(201).json(result);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        imported: false,
        error: err?.message || 'Sarvam script import failed.',
        code: err?.code || 'SARVAM_IMPORT_FAILED',
        requiresSarvamSso: Boolean(err?.requiresSarvamSso),
        expired: Boolean(err?.expired),
        unsupportedOperation: Boolean(err?.unsupportedOperation),
        comparison: err?.comparison || null,
        remoteDraft: err?.remoteDraft || null,
        persistenceError: err?.persistenceError || ''
      });
    }
  });

  // Actual Sarvam Remote Agent Chat Test (MCP send_chat, zero paid phone calls)
  router.post('/:id/versions/:versionId/test-sarvam-chat', auth, workspaceAdminOnly, validateZod(testSarvamChatSchema), async (req, res) => {
    try {
      const result = await runSarvamRemoteChatTest({
        store,
        config,
        agentId: req.params.id,
        versionId: req.params.versionId === 'live' ? '' : req.params.versionId,
        text: req.validated.message,
        interactionId: req.validated.interactionId || '',
        startInteraction: req.validated.interactionId ? false : (req.validated.startInteraction ?? true),
        endInteraction: Boolean(req.validated.endInteraction),
        saveLogs: Boolean(req.validated.saveLogs),
        useLiveVersion: req.validated.target === 'live' || req.params.versionId === 'live',
        sarvamAccessToken: req.validated.sarvamAccessToken || '',
        actor: req.user
      });
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        error: err?.message || 'Actual Sarvam agent test failed.',
        code: err?.code || 'SARVAM_CHAT_TEST_FAILED',
        requiresSarvamSso: Boolean(err?.requiresSarvamSso),
        expired: Boolean(err?.expired),
        unsupportedOperation: Boolean(err?.unsupportedOperation)
      });
    }
  });

  // =========================================================================
  // Multiple Calling Scripts Management (Isolated per Company & Project)
  // =========================================================================
  async function ensureInitialCallScript(agent, versions, liveAppVersion = null) {
    if (typeof store.listCallScripts !== 'function') return [];
    const existing = await store.listCallScripts(agent.agentId, { includeArchived: true });
    if (existing.length > 0) return existing;

    const latestDraft = versions.find((v) => v.lifecycleStatus === 'local_draft' || v.lifecycleStatus === 'synced_draft');
    const liveVer = versions.find((v) => v.lifecycleStatus === 'live') || versions.find((v) => Number(v.sarvamAppVersion) >= 1);
    const sourceVer = latestDraft || liveVer || versions[0] || null;
    const cfg = sourceVer?.editedConfig || agent || {};
    const companyCtx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
    const companyName = cfg.business || agent.business || companyCtx?.name || 'the company';
    const projectName = companyName;
    const activeSystemPrompt = String(cfg.systemPrompt || agent.systemPrompt || '').trim();
    const publishedNum = Number(liveAppVersion || liveVer?.sarvamAppVersion || sourceVer?.sarvamAppVersion || 0) || null;

    const created = await store.createCallScript({
      agentId: agent.agentId,
      name: `${companyName} — Primary Calling Script`,
      companyName,
      project: projectName,
      callDirection: 'both',
      assistantName: cfg.assistantName || agent.assistantName || companyCtx?.agentName || '',
      inboundGreeting: cfg.inboundGreeting || agent.inboundGreeting || '',
      outboundGreeting: cfg.outboundGreeting || agent.outboundGreeting || '',
      inboundScript: cfg.inboundScript || '',
      outboundScript: cfg.outboundScript || '',
      commonInstructions: cfg.commonInstructions || cfg.salesPitch || activeSystemPrompt,
      systemPrompt: activeSystemPrompt,
      propertyInfo: cfg.propertyInfo || {}, // legacy stored field name
      faqs: Array.isArray(cfg.faqs) ? cfg.faqs : [],
      voice: cfg.voice || agent.voice || 'simran_enhi_customer',
      ttsModel: cfg.ttsModel || agent.ttsModel || 'bulbul:v4-flash',
      primaryLanguage: cfg.primaryLanguage || agent.primaryLanguage || 'hi-IN',
      voicePace: Number(cfg.voicePace || agent.voicePace || 1.03),
      pronunciations: cfg.pronunciations || agent.pronunciations || null,
      status: 'active',
      isDefault: true,
      draftVersion: Number(sourceVer?.revision || 1),
      publishedVersion: publishedNum,
      linkedVersionId: sourceVer?.versionId || '',
      notes: 'Restored automatically from existing active calling script.',
      createdBy: 'System',
      updatedBy: 'System'
    });
    return created ? [created] : [];
  }

  router.get('/:id/scripts', auth, workspaceAdminOnly, async (req, res) => {
    const agent = await store.getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'AI agent not found.' });
    const [versions, settings] = await Promise.all([
      store.listScriptVersions(agent.agentId),
      store.getSettings().catch(() => null)
    ]);
    const liveAppVer = settings?.sarvamVoiceStatus?.appVersion || null;
    const includeArchived = req.query.includeArchived === 'true';
    await ensureInitialCallScript(agent, versions, liveAppVer);
    const scripts = await store.listCallScripts(agent.agentId, { includeArchived });
    return res.json({ scripts });
  });

  router.post('/:id/scripts', auth, workspaceAdminOnly, requireRole('admin', 'manager'), validateZod(createCallScriptSchema), async (req, res) => {
    const agent = await store.getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'AI agent not found.' });
    const companyCtx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
    const payload = req.validated;
    const companyName = companyCtx?.name || agent.business || 'the company';
    if (payload.companyName && companyCtx?.name && payload.companyName.toLowerCase() !== companyCtx.name.toLowerCase()) {
      return res.status(409).json({ error: 'A calling script must use this workspace company identity.', code: 'COMPANY_IDENTITY_MISMATCH' });
    }
    const editor = req.user?.email || req.user?.name || 'Admin';

    const combinedPrompt = String(payload.systemPrompt || '').trim() || [
      payload.commonInstructions,
      payload.inboundScript ? `## Incoming Call Script\n${payload.inboundScript}` : '',
      payload.outboundScript ? `## Outgoing Call Script\n${payload.outboundScript}` : ''
    ].filter(Boolean).join('\n\n').trim() || String(agent.systemPrompt || '');

    const assistantName = companyCtx?.agentName || agent.assistantName || 'AI Assistant';
    const canonicalDraft = await saveLocalDraftVersion({
      store,
      config,
      agentId: agent.agentId,
      createdBy: editor,
      actor: req.user,
      input: {
        label: payload.name || `${companyName} conversation draft`,
        commitNotes: 'Created from the Conversation Builder in AI Agent Studio.',
        editedConfig: {
          name: agent.name,
          assistantName,
          business: companyName,
          role: agent.role || `AI voice assistant for ${companyName}`,
          primaryLanguage: payload.primaryLanguage || agent.primaryLanguage || 'hinglish',
          ttsModel: payload.ttsModel || agent.ttsModel,
          voice: payload.voice || agent.voice,
          voicePace: Number(payload.voicePace || agent.voicePace || 1.03),
          inboundGreeting: payload.inboundGreeting || agent.inboundGreeting || '',
          outboundGreeting: payload.outboundGreeting || agent.outboundGreeting || '',
          systemPrompt: combinedPrompt,
          promptMode: 'exact_sarvam',
          objectives: agent.objectives || [],
          knowledgeNotes: agent.knowledgeNotes || ''
        }
      }
    });

    const created = await store.createCallScript({
      ...payload,
      agentId: agent.agentId,
      companyName,
      project: payload.project || companyName,
      assistantName,
      inboundGreeting: payload.inboundGreeting || agent.inboundGreeting || '',
      outboundGreeting: payload.outboundGreeting || agent.outboundGreeting || '',
      commonInstructions: payload.commonInstructions || combinedPrompt,
      systemPrompt: combinedPrompt,
      voice: payload.voice || agent.voice || 'simran_enhi_customer',
      ttsModel: payload.ttsModel || agent.ttsModel || 'bulbul:v4-flash',
      primaryLanguage: payload.primaryLanguage || agent.primaryLanguage || 'hi-IN',
      voicePace: Number(payload.voicePace || agent.voicePace || 1.03),
      status: 'active',
      publishedVersion: null,
      linkedVersionId: canonicalDraft.versionId,
      createdBy: editor,
      updatedBy: editor
    });
    return res.status(201).json({ ok: true, script: created });
  });

  router.patch('/:id/scripts/:scriptId', auth, workspaceAdminOnly, requireRole('admin', 'manager'), validateZod(updateCallScriptSchema), async (req, res) => {
    const agent = await store.getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'AI agent not found.' });
    const existing = await store.getCallScript(req.params.scriptId);
    if (!existing || existing.agentId !== agent.agentId) {
      return res.status(404).json({ error: 'Calling script not found.' });
    }
    const patch = Object.fromEntries(Object.keys(req.body || {}).map((key) => [key, req.validated[key]]));
    // Never silently wipe out an existing non-empty calling script
    if (
      patch.commonInstructions !== undefined &&
      !String(patch.commonInstructions || '').trim() &&
      !String(patch.inboundScript ?? existing.inboundScript ?? '').trim() &&
      !String(patch.outboundScript ?? existing.outboundScript ?? '').trim() &&
      !String(patch.systemPrompt ?? '').trim() &&
      String(existing.commonInstructions || existing.systemPrompt || '').trim()
    ) {
      return res.status(400).json({
        error: 'Cannot save an empty script over an existing calling script. Keep your conversation instructions or edit them instead.',
        code: 'EMPTY_SCRIPT_BLOCKED'
      });
    }
    const contentEdited = [
      'inboundGreeting', 'outboundGreeting', 'inboundScript', 'outboundScript',
      'commonInstructions', 'systemPrompt', 'propertyInfo', 'faqs',
      'assistantName', 'voice', 'ttsModel', 'primaryLanguage', 'voicePace'
    ].some((k) => patch[k] !== undefined);

    if (contentEdited) {
      const context = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
      const companyName = context?.name || agent.business || 'the company';
      const assistantName = context?.agentName || agent.assistantName || 'AI Assistant';
      if (patch.companyName && context?.name && patch.companyName.toLowerCase() !== context.name.toLowerCase()) {
        return res.status(409).json({ error: 'A calling script must use this workspace company identity.', code: 'COMPANY_IDENTITY_MISMATCH' });
      }
      const linkedDraft = patch.linkedVersionId ? await store.getScriptVersion(patch.linkedVersionId) : null;
      if (patch.linkedVersionId && (!linkedDraft || linkedDraft.agentId !== agent.agentId)) {
        return res.status(409).json({ error: 'The selected script version does not belong to this company agent.', code: 'SCRIPT_VERSION_AGENT_MISMATCH' });
      }
      if (linkedDraft) {
        const identity = inspectCompanyAgentIdentity({ company: context, agent, version: linkedDraft });
        if (!identity.ok) return res.status(409).json({ error: identity.reasons.join(' '), code: identity.code });
      } else {
        const baseVersion = existing.linkedVersionId ? await store.getScriptVersion(existing.linkedVersionId) : null;
        const base = baseVersion?.editedConfig || agent;
        const common = patch.commonInstructions ?? patch.systemPrompt ?? existing.commonInstructions ?? existing.systemPrompt ?? base.systemPrompt ?? '';
        const systemPrompt = patch.systemPrompt ?? [
          common,
          patch.inboundScript || existing.inboundScript ? `## Incoming Call Instructions\n${patch.inboundScript ?? existing.inboundScript}` : '',
          patch.outboundScript || existing.outboundScript ? `## Outgoing Call Instructions\n${patch.outboundScript ?? existing.outboundScript}` : ''
        ].filter(Boolean).join('\n\n');
        const canonicalDraft = await saveLocalDraftVersion({
          store,
          config,
          agentId: agent.agentId,
          createdBy: req.user?.email || req.user?.name || 'Admin',
          actor: req.user,
          input: {
            versionId: baseVersion?.versionId,
            label: patch.name || existing.name || `${companyName} conversation draft`,
            commitNotes: 'Conversation Builder edits saved into the canonical agent version history.',
            editedConfig: {
              ...base,
              name: agent.name,
              assistantName,
              business: companyName,
              inboundGreeting: patch.inboundGreeting ?? existing.inboundGreeting ?? base.inboundGreeting ?? '',
              outboundGreeting: patch.outboundGreeting ?? existing.outboundGreeting ?? base.outboundGreeting ?? '',
              systemPrompt,
              promptMode: 'exact_sarvam',
              voice: patch.voice ?? base.voice ?? agent.voice,
              ttsModel: patch.ttsModel ?? base.ttsModel ?? agent.ttsModel,
              primaryLanguage: patch.primaryLanguage ?? base.primaryLanguage ?? agent.primaryLanguage,
              voicePace: Number(patch.voicePace ?? base.voicePace ?? agent.voicePace ?? 1.03),
              faqs: patch.faqs ?? existing.faqs ?? base.faqs ?? []
            }
          }
        });
        patch.linkedVersionId = canonicalDraft.versionId;
      }
    }

    const updated = await store.updateCallScript(existing.scriptId, {
      ...patch,
      updatedBy: req.user?.email || req.user?.name || 'Admin',
      bumpDraftVersion: contentEdited
    });
    return res.json({ ok: true, script: updated });
  });

  router.post('/:id/scripts/:scriptId/duplicate', auth, workspaceAdminOnly, requireRole('admin', 'manager'), async (req, res) => {
    const agent = await store.getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'AI agent not found.' });
    const source = await store.getCallScript(req.params.scriptId);
    if (!source || source.agentId !== agent.agentId) {
      return res.status(404).json({ error: 'Calling script not found.' });
    }
    const editor = req.user?.email || req.user?.name || 'Admin';
    const newName = String(req.body?.name || `${source.name} (Copy)`).trim().slice(0, 140);
    const context = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
    const sourceVersion = source.linkedVersionId ? await store.getScriptVersion(source.linkedVersionId) : null;
    const canonicalDraft = await saveLocalDraftVersion({
      store,
      config,
      agentId: agent.agentId,
      createdBy: editor,
      actor: req.user,
      input: {
        label: newName,
        commitNotes: `Conversation template copied from ${source.name} into a new canonical agent draft.`,
        editedConfig: {
          ...(sourceVersion?.editedConfig || agent),
          name: agent.name,
          assistantName: context?.agentName || agent.assistantName || 'AI Assistant',
          business: context?.name || agent.business || 'the company',
          systemPrompt: sourceVersion?.editedConfig?.systemPrompt || source.systemPrompt || source.commonInstructions || agent.systemPrompt || '',
          inboundGreeting: sourceVersion?.editedConfig?.inboundGreeting || source.inboundGreeting || agent.inboundGreeting || '',
          outboundGreeting: sourceVersion?.editedConfig?.outboundGreeting || source.outboundGreeting || agent.outboundGreeting || '',
          promptMode: 'exact_sarvam'
        }
      }
    });
    const { scriptId: _dropId, createdAt: _dropCreated, updatedAt: _dropUpdated, ...rest } = source;
    const copy = await store.createCallScript({
      ...rest,
      name: newName,
      isDefault: false,
      status: 'active',
      draftVersion: 1,
      publishedVersion: null,
      linkedVersionId: canonicalDraft.versionId,
      createdBy: editor,
      updatedBy: editor
    });
    return res.status(201).json({ ok: true, script: copy });
  });

  router.get('/:id/scripts/:scriptId/export', auth, workspaceAdminOnly, async (req, res) => {
    const agent = await store.getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'AI agent not found.' });
    const script = await store.getCallScript(req.params.scriptId);
    if (!script || script.agentId !== agent.agentId) {
      return res.status(404).json({ error: 'Calling script not found.' });
    }
    const format = String(req.query.format || 'md').toLowerCase();
    const safeName = script.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'calling-script';
    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}.json"`);
      return res.send(JSON.stringify(script, null, 2));
    }
    const md = [
      `# ${script.name}`,
      `Company: ${script.companyName || agent.business || ''}`,
      `Project: ${script.project || ''}`,
      `Assistant Name: ${script.assistantName || agent.assistantName || ''}`,
      `Call Direction: ${script.callDirection || 'both'}`,
      `Published Version: ${script.publishedVersion ? `v${script.publishedVersion}` : 'Draft only'}`,
      '',
      '## Incoming Greeting',
      script.inboundGreeting || '',
      '',
      '## Outgoing Greeting',
      script.outboundGreeting || '',
      '',
      ...(script.inboundScript ? ['## Incoming Call Script', script.inboundScript, ''] : []),
      ...(script.outboundScript ? ['## Outgoing Call Script', script.outboundScript, ''] : []),
      '## Common Conversation Instructions',
      script.commonInstructions || script.systemPrompt || ''
    ].join('\n');
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.md"`);
    return res.send(md);
  });

  // Restore any historical AgentScriptVersion into a new editable draft (non-destructive)
  router.post('/:id/versions/:versionId/restore-draft', auth, workspaceAdminOnly, requireRole('admin', 'manager'), async (req, res) => {
    try {
      const agent = await store.getAgent(req.params.id);
      if (!agent) return res.status(404).json({ error: 'AI agent not found.' });
      const source = await store.getScriptVersion(req.params.versionId);
      if (!source || source.agentId !== agent.agentId) {
        return res.status(404).json({ error: 'Historical script version not found.' });
      }
      const restored = await saveLocalDraftVersion({
        store,
        config,
        agentId: agent.agentId,
        input: {
          label: `${source.label || `v${source.versionNumber}`} (Restored Draft)`,
          commitNotes: `Restored from ${source.label || `v${source.versionNumber}`} (Sarvam v${source.sarvamAppVersion ?? 'draft'})`,
          editedConfig: {
            ...(source.editedConfig || {}),
            systemPrompt: source.editedConfig?.systemPrompt || agent.systemPrompt
          }
        },
        createdBy: req.user?.email || req.user?.name || 'Admin',
        actor: req.user
      });
      return res.status(201).json({ ok: true, version: restored });
    } catch (err) {
      return res.status(err?.statusCode || 400).json({
        ok: false,
        error: err?.message || 'Could not restore script version as draft.'
      });
    }
  });

  // Script & Deployment Audit Trail
  router.get('/:id/audit', auth, workspaceAdminOnly, async (req, res) => {
    const role = req.user?.role || 'agent';
    const agent = await store.getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'AI agent not found.' });
    const limit = Math.min(100, Math.max(1, Number(req.query?.limit) || 40));
    const audits = typeof store.listScriptAudits === 'function'
      ? await store.listScriptAudits(agent.agentId, limit)
      : [];
    const masked = role === 'admin' || role === 'manager'
      ? audits
      : audits.map((a) => ({ ...a, editorEmail: '' }));
    return res.json({
      audits: masked,
      persistence: typeof store.getMode === 'function' ? store.getMode() : null
    });
  });

  return { router, handleAgentTextChat };
}

