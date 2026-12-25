import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Bot,
  Building2,
  CheckCircle2,
  Clock,
  FileText,
  History,
  Lock,
  Phone,
  PhoneForwarded,
  Play,
  RefreshCw,
  Rocket,
  Save,
  Sparkles,
  Undo2,
  Volume2,
  X
} from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import {
  chooseInitialAgentVersion,
  findCurrentAgentDraft,
  sanitizeRejectedLocationClaims
} from '../lib/agentDraftSelection.js';
import {
  DEFAULT_VOICE_SPEAKERS,
  humanizeError,
  normalizeVoiceModelsCatalog
} from '../lib/friendlyErrors.js';
import { FriendlyErrorNotice, StatusNotice } from '../components/UI.jsx';
import CallingScriptTab from '../components/agents/CallingScriptTab.jsx';
import BusinessInfoTab from '../components/agents/BusinessInfoTab.jsx';
import VoiceLanguageTab from '../components/agents/VoiceLanguageTab.jsx';
import HumanTransferCard from '../components/agents/HumanTransferCard.jsx';
import AiImprovementsTab from '../components/agents/AiImprovementsTab.jsx';
import VersionHistoryTab from '../components/agents/VersionHistoryTab.jsx';
import DraftConflictModal from '../components/agents/DraftConflictModal.jsx';
import ImportScriptModal from '../components/agents/ImportScriptModal.jsx';
import TestAssistantModal from '../components/agents/TestAssistantModal.jsx';
import PublishChangesModal from '../components/agents/PublishChangesModal.jsx';

const TABS = [
  { id: 'overview', label: 'Overview', icon: Bot },
  { id: 'conversation', label: 'Conversation', icon: FileText },
  { id: 'knowledge', label: 'Knowledge', icon: Building2 },
  { id: 'voice', label: 'Voice & Language', icon: Volume2 },
  { id: 'transfer', label: 'Call Transfer', icon: PhoneForwarded },
  { id: 'improvements', label: 'AI Improvements', icon: Sparkles },
  { id: 'history', label: 'Version History', icon: History }
];

// Detect prompt guardrail sentences that must NOT be shown as Business Information values
const GUARDRAIL_META_RE = /\b(?:must\s+be\s+taken\s+from|do\s+not\s+describe|describe\s+amenities\s+only\s+when|do\s+not\s+invent|quote\s+pricing\s+only\s+when|approved\s+crm\s+\w+\s+information|current\s+approved\s+crm\s+fact)\b/i;

function cleanBusinessValue(raw) {
  const val = String(raw || '').trim();
  if (!val || GUARDRAIL_META_RE.test(val)) return '';
  return val;
}

function parseCleanBusinessInfo(notes = '', storedInfo = null, defaultProject = '') {
  const raw = String(notes || '');
  const extract = (label) => {
    const m = raw.match(new RegExp(`^\\s*(?:-\\s*)?${label}\\s*:\\s*(.+)$`, 'im'));
    return cleanBusinessValue(m ? m[1] : '');
  };
  const base = storedInfo && typeof storedInfo === 'object' ? storedInfo : {};
  return {
    projectName: cleanBusinessValue(base.projectName) || extract('(?:Company|Business|Project) Name') || defaultProject,
    location: cleanBusinessValue(base.location) || extract('Location'),
    propertyType: cleanBusinessValue(base.propertyType) || extract('Industry(?:\\s*/\\s*Services)?') || extract('Services'),
    projectDescription: cleanBusinessValue(base.projectDescription) || extract('(?:Company Overview|Project Description)'),
    plotSizes: cleanBusinessValue(base.plotSizes) || extract('Plans(?:\\s*/\\s*Packages)?'),
    pricing: cleanBusinessValue(base.pricing) || extract('Verified Pricing Details') || extract('Pricing'),
    amenities: cleanBusinessValue(base.amenities) || extract('Amenities'),
    availability: cleanBusinessValue(base.availability) || extract('Availability'),
    siteVisitInfo: cleanBusinessValue(base.siteVisitInfo) || extract('Appointment(?:\\s+Information)?'),
    contactDetails: cleanBusinessValue(base.contactDetails) || extract('Contact Details')
  };
}

function buildKnowledgeNotesFromBusinessInfo(info = {}, existingNotes = '') {
  const lines = [
    info.projectName ? `Company Name: ${info.projectName.trim()}` : '',
    info.location ? `Location: ${info.location.trim()}` : '',
    info.propertyType ? `Industry / Services: ${info.propertyType.trim()}` : '',
    info.projectDescription ? `Company Overview: ${info.projectDescription.trim()}` : '',
    info.plotSizes ? `Plans / Packages: ${info.plotSizes.trim()}` : '',
    info.pricing ? `Verified Pricing Details: ${info.pricing.trim()}` : '',
    info.amenities ? `Amenities: ${info.amenities.trim()}` : '',
    info.availability ? `Availability: ${info.availability.trim()}` : '',
    info.siteVisitInfo ? `Appointment Information: ${info.siteVisitInfo.trim()}` : '',
    info.contactDetails ? `Contact Details: ${info.contactDetails.trim()}` : ''
  ].filter(Boolean);
  return lines.join('\n') || String(existingNotes || '').trim();
}

// Merge user-edited business script cleanly while preserving protected runtime/transfer blocks
function composeFinalSystemPrompt({ commonInstructions = '', inboundScript = '', outboundScript = '', baseSystemPrompt = '' }) {
  let body = String(commonInstructions || '').trim();
  if (!body) body = String(baseSystemPrompt || '').trim();

  // Append optional direction-specific scripts if not already embedded
  if (String(inboundScript || '').trim() && !body.includes('## Incoming Call Script')) {
    body = `${body}\n\n## Incoming Call Script\n${String(inboundScript).trim()}`;
  }
  if (String(outboundScript || '').trim() && !body.includes('## Outgoing Call Script')) {
    body = `${body}\n\n## Outgoing Call Script\n${String(outboundScript).trim()}`;
  }

  // Re-attach protected LIVE HUMAN CALL TRANSFER RULES block if baseSystemPrompt had it and user didn't include call_transfer
  const transferMatch = String(baseSystemPrompt || '').match(/(##\s*LIVE HUMAN CALL TRANSFER RULES[\s\S]*?)(?=\n##\s|\n###\s|$)/i);
  if (transferMatch && !/call_transfer/i.test(body)) {
    body = `${body}\n\n${transferMatch[1].trim()}`;
  }

  return body.trim();
}

export default function AgentsPage({ user, uiMode = 'simple', company = null, telephonyStatus = null, health = null, initialTab = 'overview' }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const isDefaultCompany = !company || company.isDefault !== false;
  const activeCompanyId = company?.companyId || '';
  const activeCompanyIdRef = useRef(activeCompanyId);
  activeCompanyIdRef.current = activeCompanyId;
  const loadWorkspaceSeqRef = useRef(0);
  const workspaceAbortRef = useRef(null);
  const companyName = company?.name || 'Your Company';
  const defaultProject = companyName;
  const defaultAssistantName = company?.agentName || 'Priya';

  const role = user?.role || 'agent';
  const isAdmin = role === 'admin';
  const canEdit = isAdmin || role === 'manager' || ['owner', 'company_admin', 'manager'].includes(company?.accessRole);

  const [activeTab, setActiveTab] = useState(initialTab);
  const [loading, setLoading] = useState(true);
  const [retrievalError, setRetrievalError] = useState('');
  const [agents, setAgents] = useState([]);
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [versionsData, setVersionsData] = useState({
    versions: [],
    liveState: null,
    statusSummary: null,
    persistence: null
  });
  const [scripts, setScripts] = useState([]);
  const [activeScriptId, setActiveScriptId] = useState('');
  const [showArchivedScripts, setShowArchivedScripts] = useState(false);
  const [knowledgeItems, setKnowledgeItems] = useState([]);
  const [voicesCatalog, setVoicesCatalog] = useState([]);
  const [pronunciationData, setPronunciationData] = useState(null);
  const [pendingImprovementsCount, setPendingImprovementsCount] = useState(0);

  const [fields, setFields] = useState({
    assistantDisplayName: defaultAssistantName,
    companyName,
    inboundGreeting: '',
    outboundGreeting: '',
    inboundScript: '',
    outboundScript: '',
    commonInstructions: '',
    systemPrompt: '',
    propertyInfo: parseCleanBusinessInfo('', null, defaultProject),
    faqs: [],
    voice: 'simran_enhi_customer',
    ttsModel: 'bulbul:v4-flash',
    primaryLanguage: 'hi-IN',
    voicePace: 1.03,
    customPronunciations: []
  });

  const [baselineFields, setBaselineFields] = useState(null);
  const [undoStack, setUndoStack] = useState([]);
  const [isDirty, setIsDirty] = useState(false);
  const [saveState, setSaveState] = useState('saved'); // 'saved' | 'unsaved' | 'saving' | 'error'
  const [lastSavedAt, setLastSavedAt] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [playingPreview, setPlayingPreview] = useState('');
  const [togglingKnowledgeId, setTogglingKnowledgeId] = useState('');

  // Modals
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [testModalOpen, setTestModalOpen] = useState(false);

  useEffect(() => () => {
    workspaceAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    const requestedTab = searchParams.get('tab');
    const tabAliases = { script: 'conversation', business: 'knowledge' };
    const resolvedTab = tabAliases[requestedTab] || requestedTab;
    if (resolvedTab && TABS.some((tab) => tab.id === resolvedTab)) setActiveTab(resolvedTab);
    if (searchParams.get('test') === '1') {
      setTestModalOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('test');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);
  const [publishModalOpen, setPublishModalOpen] = useState(false);
  const [conflictState, setConflictState] = useState(null);
  const [conflictBusy, setConflictBusy] = useState(false);

  const hydratingRef = useRef(false);

  const selectedAgent = useMemo(
    () => agents.find((a) => a.agentId === selectedAgentId) || agents[0] || null,
    [agents, selectedAgentId]
  );

  const activeScript = useMemo(
    () => scripts.find((s) => s.scriptId === activeScriptId) || scripts.find((s) => s.isDefault) || scripts[0] || null,
    [scripts, activeScriptId]
  );

  const activeDraftOrLiveVersion = useMemo(() => {
    const versions = versionsData.versions || [];
    const currentDraft = findCurrentAgentDraft(versions, versionsData.statusSummary);
    const activeScripts = scripts.filter((s) => s.status !== 'archived');
    if (activeScript?.linkedVersionId) {
      const linked = versions.find((v) => v.versionId === activeScript.linkedVersionId);
      if (linked && linked.lifecycleStatus !== 'archived') {
        const hasNewerCurrentDraft = Boolean(
          currentDraft &&
          currentDraft.versionId !== linked.versionId &&
          activeScripts.length <= 1 &&
          Number(currentDraft.versionNumber || 0) > Number(linked.versionNumber || 0)
        );
        if (!hasNewerCurrentDraft) return linked;
      }
    }
    return currentDraft || chooseInitialAgentVersion(versions, versionsData.statusSummary);
  }, [versionsData.versions, versionsData.statusSummary, activeScript?.linkedVersionId, scripts]);

  const hydrateFromSources = useCallback((agentDoc, versionDoc, scriptDoc, pronState) => {
    if (!agentDoc) return;
    hydratingRef.current = true;
    const cfg = versionDoc?.editedConfig || agentDoc || {};
    const src = scriptDoc || {};

    const rawSystemPrompt = sanitizeRejectedLocationClaims(
      String(src.systemPrompt || cfg.systemPrompt || agentDoc.systemPrompt || '')
    );
    const restoredCommon = sanitizeRejectedLocationClaims(
      String(src.commonInstructions || cfg.commonInstructions || cfg.salesPitch || rawSystemPrompt || '')
    );

    const hiMap =
      pronState?.pronunciations?.Hindi ||
      pronState?.pronunciations?.['hi-IN'] ||
      src.pronunciations?.Hindi ||
      cfg.pronunciations?.Hindi ||
      agentDoc?.pronunciations?.Hindi ||
      {};
    const customList = Object.entries(hiMap).map(([term, spoken]) => ({ term, spoken }));

    const rawLang = String(src.primaryLanguage || cfg.primaryLanguage || agentDoc.primaryLanguage || 'hi-IN').trim();
    const normalizedLang = rawLang === 'en-IN' ? 'en-IN' : rawLang === 'en-hi' ? 'en-hi' : 'hi-IN';

    const hydrated = {
      assistantDisplayName: src.assistantName || cfg.assistantName || agentDoc.assistantName || defaultAssistantName,
      companyName: src.companyName || cfg.business || agentDoc.business || companyName,
      inboundGreeting: src.inboundGreeting || cfg.inboundGreeting || agentDoc.inboundGreeting || '',
      outboundGreeting: src.outboundGreeting || cfg.outboundGreeting || agentDoc.outboundGreeting || '',
      inboundScript: src.inboundScript || cfg.inboundScript || '',
      outboundScript: src.outboundScript || cfg.outboundScript || '',
      commonInstructions: restoredCommon,
      systemPrompt: rawSystemPrompt,
      propertyInfo: parseCleanBusinessInfo(
        cfg.knowledgeNotes || agentDoc.knowledgeNotes || '',
        (src.propertyInfo && Object.keys(src.propertyInfo).length ? src.propertyInfo : cfg.propertyInfo),
        src.project || defaultProject
      ),
      faqs: Array.isArray(src.faqs) && src.faqs.length ? src.faqs : (Array.isArray(cfg.faqs) ? cfg.faqs : []),
      voice: src.voice || cfg.voice || agentDoc.voice || 'simran_enhi_customer',
      ttsModel: src.ttsModel || cfg.ttsModel || agentDoc.ttsModel || 'bulbul:v4-flash',
      primaryLanguage: normalizedLang,
      voicePace: Number(src.voicePace || cfg.voicePace || agentDoc.voicePace || 1.03),
      customPronunciations: customList
    };

    setFields(hydrated);
    setBaselineFields(hydrated);
    setUndoStack([]);
    setIsDirty(false);
    setSaveState('saved');
    setTimeout(() => { hydratingRef.current = false; }, 0);
  }, [companyName, defaultAssistantName, defaultProject, isDefaultCompany]);

  const loadWorkspace = useCallback(async (preferredAgentId = '', { preserveScriptId = '', includeArchived = showArchivedScripts } = {}) => {
    workspaceAbortRef.current?.abort();
    const controller = new AbortController();
    workspaceAbortRef.current = controller;
    const requestSeq = ++loadWorkspaceSeqRef.current;
    const requestCompanyId = activeCompanyId;
    setLoading(true);
    setRetrievalError('');
    try {
      const [agentsRes, voicesRes, kbRes, groupedRes] = await Promise.all([
        apiFetch('/api/agents', { signal: controller.signal }),
        apiFetch('/api/agents/voices', { signal: controller.signal }).catch(() => ({ models: [] })),
        apiFetch('/api/agents/knowledge/items', { signal: controller.signal }).catch(() => ({ items: [] })),
        apiFetch('/api/learning/proposals/grouped?status=pending&limit=1', { signal: controller.signal }).catch(() => null)
      ]);
      if (controller.signal.aborted || requestSeq !== loadWorkspaceSeqRef.current || activeCompanyIdRef.current !== requestCompanyId) return null;
      const agentList = agentsRes.agents || [];
      setAgents(agentList);
      setVoicesCatalog(normalizeVoiceModelsCatalog(voicesRes));
      setKnowledgeItems(kbRes.items || []);
      if (groupedRes?.counts?.pending != null) {
        setPendingImprovementsCount(groupedRes.counts.pending);
      }

      const targetAgent =
        agentList.find((a) => a.agentId === (preferredAgentId || selectedAgentId)) ||
        agentList.find((a) => a.isDefault) ||
        agentList[0] ||
        null;

      if (!targetAgent) {
        setRetrievalError('No AI assistant record was found in the database.');
        return null;
      }
      setSelectedAgentId(targetAgent.agentId);

      const [verRes, scriptsRes, pronRes] = await Promise.all([
        apiFetch(`/api/agents/${targetAgent.agentId}/versions`),
        apiFetch(`/api/agents/${targetAgent.agentId}/scripts?includeArchived=${includeArchived ? 'true' : 'false'}`),
        apiFetch(`/api/agents/${targetAgent.agentId}/pronunciations`).catch(() => null)
      ]);
      if (requestSeq !== loadWorkspaceSeqRef.current || activeCompanyIdRef.current !== requestCompanyId) return null;

      setVersionsData({
        versions: verRes.versions || [],
        liveState: verRes.liveState || null,
        statusSummary: verRes.statusSummary || null,
        publicationScope: verRes.publicationScope,
        persistence: verRes.persistence || null
      });
      setPronunciationData(pronRes);

      const scriptList = scriptsRes.scripts || [];
      setScripts(scriptList);
      const chosenScript =
        scriptList.find((s) => s.scriptId === (preserveScriptId || activeScriptId)) ||
        scriptList.find((s) => s.isDefault) ||
        scriptList[0] ||
        null;
      if (chosenScript) setActiveScriptId(chosenScript.scriptId);

      const currentDraft = findCurrentAgentDraft(verRes.versions || [], verRes.statusSummary);
      const activeScriptList = scriptList.filter((s) => s.status !== 'archived');
      const linkedVer = chosenScript?.linkedVersionId
        ? (verRes.versions || []).find((v) => v.versionId === chosenScript.linkedVersionId)
        : null;
      const preferCurrentDraft = Boolean(
        currentDraft &&
        (!linkedVer ||
          linkedVer.lifecycleStatus === 'archived' ||
          (currentDraft.versionId !== linkedVer.versionId &&
            activeScriptList.length <= 1 &&
            Number(currentDraft.versionNumber || 0) > Number(linkedVer.versionNumber || 0)))
      );
      const chosenVer = preferCurrentDraft
        ? currentDraft
        : (linkedVer || currentDraft || chooseInitialAgentVersion(verRes.versions || [], verRes.statusSummary));

      hydrateFromSources(targetAgent, chosenVer, chosenScript, pronRes);
      return { agent: targetAgent, versions: verRes.versions || [], scripts: scriptList };
    } catch (err) {
      if (requestSeq !== loadWorkspaceSeqRef.current || activeCompanyIdRef.current !== requestCompanyId) return null;
      const friendly = humanizeError(err);
      setRetrievalError(friendly.message || 'Unable to retrieve the saved calling script from the server.');
      setError(friendly);
      return null;
    } finally {
      if (requestSeq === loadWorkspaceSeqRef.current && activeCompanyIdRef.current === requestCompanyId) setLoading(false);
    }
  }, [activeCompanyId, activeScriptId, hydrateFromSources, selectedAgentId, showArchivedScripts]);

  useEffect(() => {
    setAgents([]);
    setSelectedAgentId('');
    setVersionsData({ versions: [], liveState: null, statusSummary: null, persistence: null });
    setScripts([]);
    setActiveScriptId('');
    setKnowledgeItems([]);
    setVoicesCatalog([]);
    setPronunciationData(null);
    setPendingImprovementsCount(0);
    setLoading(true);
    loadWorkspace();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCompanyId, companyName, defaultAssistantName, defaultProject, isDefaultCompany]);

  // Unsaved changes browser navigation protection
  useEffect(() => {
    const onBeforeUnload = (e) => {
      if (!isDirty) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  const updateField = useCallback((key, value) => {
    if (hydratingRef.current) return;
    setFields((prev) => {
      setUndoStack((stack) => [...stack.slice(-15), prev]);
      return { ...prev, [key]: value };
    });
    setIsDirty(true);
    setSaveState('unsaved');
    setNotice('');
  }, []);

  const updateBusinessField = useCallback((propKey, value) => {
    if (hydratingRef.current) return;
    setFields((prev) => {
      setUndoStack((stack) => [...stack.slice(-15), prev]);
      return { ...prev, propertyInfo: { ...(prev.propertyInfo || {}), [propKey]: value } };
    });
    setIsDirty(true);
    setSaveState('unsaved');
    setNotice('');
  }, []);

  const hasForbiddenPronunciation = false; // no company-specific pronunciation lock; each company manages its own dictionary

  const availableSpeakers = useMemo(() => {
    const entry = voicesCatalog.find((m) => m.model === fields.ttsModel) || voicesCatalog[0];
    return entry?.speakers?.length ? entry.speakers : DEFAULT_VOICE_SPEAKERS;
  }, [voicesCatalog, fields.ttsModel]);

  const currentVoiceLabel = useMemo(() => {
    const match = availableSpeakers.find((s) => s.id === fields.voice);
    return match?.label || fields.voice || 'Simran';
  }, [availableSpeakers, fields.voice]);

  const saveDraftToBackend = useCallback(async ({ overrideRevision = undefined, forceKeepMyChanges = false } = {}) => {
    if (!selectedAgent) {
      const err = new Error('No AI assistant is loaded yet. Please wait a moment and try again.');
      setError(humanizeError(err));
      throw err;
    }
    if (!canEdit) {
      const err = new Error('You do not have permission to edit or save calling scripts for this workspace.');
      setError(humanizeError(err));
      throw err;
    }
    if (
      !String(fields.commonInstructions || '').trim() &&
      !String(fields.inboundScript || '').trim() &&
      !String(fields.outboundScript || '').trim() &&
      !String(fields.systemPrompt || '').trim()
    ) {
      const err = new Error('Script cannot be empty. Please keep your calling script instructions before saving.');
      setError({ title: 'Script cannot be empty', message: err.message });
      throw err;
    }
    setSaveState('saving');
    setError(null);
    setNotice('');

    try {
      const hiMap = {};
      for (const row of fields.customPronunciations || []) {
        if (String(row.term || '').trim() && String(row.spoken || '').trim()) {
          hiMap[row.term.trim()] = row.spoken.trim();
        }
      }
      const pronunciations = {
        Hindi: hiMap,
        English: { [fields.companyName || companyName]: fields.companyName || companyName }
      };

      const finalSystemPrompt = composeFinalSystemPrompt({
        commonInstructions: fields.commonInstructions,
        inboundScript: fields.inboundScript,
        outboundScript: fields.outboundScript,
        baseSystemPrompt: fields.systemPrompt || selectedAgent.systemPrompt || ''
      });
      const knowledgeNotes = buildKnowledgeNotesFromBusinessInfo(fields.propertyInfo, selectedAgent.knowledgeNotes);

      const isEditingDraft =
        activeDraftOrLiveVersion &&
        ['local_draft', 'synced_draft'].includes(activeDraftOrLiveVersion.lifecycleStatus);

      const draftRes = await apiFetch(`/api/agents/${selectedAgent.agentId}/versions/draft`, {
        method: 'POST',
        body: JSON.stringify({
          versionId: isEditingDraft ? activeDraftOrLiveVersion.versionId : undefined,
          expectedRevision: overrideRevision !== undefined ? overrideRevision : (isEditingDraft ? activeDraftOrLiveVersion.revision : undefined),
          forceKeepMyChanges: Boolean(forceKeepMyChanges),
          label: activeScript?.name ? `${activeScript.name} (Draft)` : undefined,
          editedConfig: {
            name: selectedAgent.name,
            assistantName: fields.assistantDisplayName,
            business: fields.companyName || companyName,
            inboundGreeting: fields.inboundGreeting,
            outboundGreeting: fields.outboundGreeting,
            inboundScript: fields.inboundScript,
            outboundScript: fields.outboundScript,
            commonInstructions: fields.commonInstructions,
            systemPrompt: finalSystemPrompt,
            propertyInfo: fields.propertyInfo,
            knowledgeNotes,
            faqs: fields.faqs || [],
            voice: fields.voice,
            ttsModel: fields.ttsModel,
            primaryLanguage: fields.primaryLanguage,
            voicePace: Number(fields.voicePace || 1.03),
            pronunciations
          }
        })
      });

      const savedVersion = draftRes?.version || null;
      if (!savedVersion?.versionId) {
        throw new Error('The server did not return a saved draft version ID. Reload the AI Assistant page and try again.');
      }

      if (activeScript?.scriptId) {
        await apiFetch(`/api/agents/${selectedAgent.agentId}/scripts/${activeScript.scriptId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            assistantName: fields.assistantDisplayName,
            companyName: fields.companyName || companyName,
            project: fields.propertyInfo?.projectName || activeScript.project || defaultProject,
            inboundGreeting: fields.inboundGreeting,
            outboundGreeting: fields.outboundGreeting,
            inboundScript: fields.inboundScript,
            outboundScript: fields.outboundScript,
            commonInstructions: fields.commonInstructions,
            systemPrompt: finalSystemPrompt,
            propertyInfo: fields.propertyInfo,
            faqs: fields.faqs || [],
            voice: fields.voice,
            ttsModel: fields.ttsModel,
            primaryLanguage: fields.primaryLanguage,
            voicePace: Number(fields.voicePace || 1.03),
            linkedVersionId: savedVersion?.versionId || activeScript.linkedVersionId
          })
        });
      }

      setFields((prev) => ({ ...prev, systemPrompt: finalSystemPrompt }));
      setBaselineFields({ ...fields, systemPrompt: finalSystemPrompt });
      setIsDirty(false);
      setSaveState('saved');
      setLastSavedAt(new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }));
      setNotice('Draft saved safely to MongoDB. Live calling behaviour stays unchanged until you publish.');

      await loadWorkspace(selectedAgent.agentId, { preserveScriptId: activeScript?.scriptId || '' });
      return savedVersion;
    } catch (err) {
      if (err?.code === 'CONCURRENT_EDIT_CONFLICT' && err?.payload?.currentVersion) {
        setConflictState({
          serverVersion: err.payload.currentVersion,
          message: err.message
        });
      } else {
        setError(humanizeError(err));
      }
      setSaveState('error');
      throw err;
    }
  }, [activeDraftOrLiveVersion, activeScript, canEdit, companyName, defaultProject, fields, isDefaultCompany, loadWorkspace, selectedAgent]);

  const handleSelectScript = (scriptId) => {
    if (isDirty) {
      const ok = window.confirm('You have unsaved draft edits. Switch scripts without saving?');
      if (!ok) return;
    }
    const target = scripts.find((s) => s.scriptId === scriptId);
    if (!target || !selectedAgent) return;
    setActiveScriptId(target.scriptId);
    const ver = (versionsData.versions || []).find((v) => v.versionId === target.linkedVersionId) || activeDraftOrLiveVersion;
    hydrateFromSources(selectedAgent, ver, target, pronunciationData);
  };

  const handleCreateScript = async (payload) => {
    if (!selectedAgent) return;
    const res = await apiFetch(`/api/agents/${selectedAgent.agentId}/scripts`, {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        assistantName: fields.assistantDisplayName,
        inboundGreeting: fields.inboundGreeting,
        outboundGreeting: fields.outboundGreeting,
        commonInstructions: fields.commonInstructions,
        systemPrompt: fields.systemPrompt,
        propertyInfo: fields.propertyInfo,
        faqs: fields.faqs,
        voice: fields.voice,
        ttsModel: fields.ttsModel,
        primaryLanguage: fields.primaryLanguage,
        voicePace: fields.voicePace
      })
    });
    setNotice(`Created new draft script "${res.script.name}".`);
    await loadWorkspace(selectedAgent.agentId, { preserveScriptId: res.script.scriptId });
  };

  const handleRenameScript = async (scriptId, name) => {
    if (!selectedAgent) return;
    await apiFetch(`/api/agents/${selectedAgent.agentId}/scripts/${scriptId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name })
    });
    setNotice(`Renamed script to "${name}".`);
    await loadWorkspace(selectedAgent.agentId, { preserveScriptId: scriptId });
  };

  const handleDuplicateScript = async (scriptId) => {
    if (!selectedAgent) return;
    const res = await apiFetch(`/api/agents/${selectedAgent.agentId}/scripts/${scriptId}/duplicate`, {
      method: 'POST',
      body: JSON.stringify({})
    });
    setNotice(`Duplicated script as "${res.script.name}".`);
    await loadWorkspace(selectedAgent.agentId, { preserveScriptId: res.script.scriptId });
  };

  const handleArchiveScript = async (scriptId, status) => {
    if (!selectedAgent) return;
    await apiFetch(`/api/agents/${selectedAgent.agentId}/scripts/${scriptId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status })
    });
    setNotice(status === 'archived' ? 'Script archived safely.' : 'Script restored to active scripts.');
    await loadWorkspace(selectedAgent.agentId, { includeArchived: status === 'archived' ? showArchivedScripts : true });
  };

  const handleSetDefaultScript = async (scriptId) => {
    if (!selectedAgent) return;
    await apiFetch(`/api/agents/${selectedAgent.agentId}/scripts/${scriptId}`, {
      method: 'PATCH',
      body: JSON.stringify({ isDefault: true })
    });
    setNotice('Default calling script updated.');
    await loadWorkspace(selectedAgent.agentId, { preserveScriptId: scriptId });
  };

  const handleExportScript = async (scriptId) => {
    if (!selectedAgent) return;
    const resp = await apiRawFetch(`/api/agents/${selectedAgent.agentId}/scripts/${scriptId}/export?format=md`);
    if (!resp.ok) return;
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(activeScript?.name || 'calling-script').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePlayVoiceSample = async (customText = '', key = 'voice') => {
    setPlayingPreview(key);
    try {
      const sampleText = customText || fields.inboundGreeting || `Namaste! ${companyName} mein aapka swagat hai.`;
      const res = await apiFetch('/api/calls/tts', {
        method: 'POST',
        body: JSON.stringify({
          text: sampleText.slice(0, 350),
          languageCode: fields.primaryLanguage === 'en-IN' ? 'en-IN' : 'hi-IN',
          speaker: fields.voice,
          model: fields.ttsModel || 'bulbul:v4-flash',
          pace: Number(fields.voicePace || 1.03),
          agentId: selectedAgent?.agentId || ''
        })
      });
      if (res?.audioBase64) {
        const audio = new Audio(`data:${res.mimeType || 'audio/wav'};base64,${res.audioBase64}`);
        await audio.play().catch(() => {});
      }
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setPlayingPreview('');
    }
  };

  const handleAddKnowledgeFact = async (fact) => {
    await apiFetch('/api/agents/knowledge/items', {
      method: 'POST',
      body: JSON.stringify({
        project: fields.propertyInfo?.projectName || defaultProject,
        category: fact.category || 'project_overview',
        title: fact.title,
        claim: fact.claim,
        verificationStatus: 'verified',
        allowedToStateOnCall: true
      })
    });
    const kbRes = await apiFetch('/api/agents/knowledge/items').catch(() => ({ items: [] }));
    setKnowledgeItems(kbRes.items || []);
    setNotice('Approved business fact saved.');
  };

  const handleToggleKnowledgeStatus = async (item, approve) => {
    setTogglingKnowledgeId(item.itemId);
    try {
      await apiFetch(`/api/agents/knowledge/items/${item.itemId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          verificationStatus: approve ? 'verified' : 'unverified',
          allowedToStateOnCall: approve
        })
      });
      const kbRes = await apiFetch('/api/agents/knowledge/items').catch(() => ({ items: [] }));
      setKnowledgeItems(kbRes.items || []);
    } finally {
      setTogglingKnowledgeId('');
    }
  };

  if (loading && !selectedAgent) {
    return (
      <div className="py-16 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
        <RefreshCw className="w-4 h-4 animate-spin text-teal-600" />
        Loading AI Assistant configuration...
      </div>
    );
  }

  const liveAppVersion = versionsData.statusSummary?.publishedCompanyAppVersion
    ?? (telephonyStatus?.providerAccountMode !== 'customer_account' && telephonyStatus?.scriptIdentityVerified
      ? (telephonyStatus?.appVersion ?? versionsData.liveState?.summary?.appVersion ?? versionsData.statusSummary?.actualLiveDeploymentVersion ?? null)
      : null);
  const companyPublicationIsOutboundOnly = versionsData.statusSummary?.publishedScope === 'instant_outbound';
  const isLiveVerified = Boolean(versionsData.statusSummary?.companyPublicationVerified
    || (telephonyStatus?.providerAccountMode !== 'customer_account' && telephonyStatus?.scriptIdentityVerified
      && (versionsData.liveState?.ok || versionsData.statusSummary?.verifiedLive)));
  const isBackupStorage = versionsData.persistence?.mode && versionsData.persistence.mode !== 'mongodb';
  const callingNumber = telephonyStatus?.agentPhoneNumber || 'Provider number not verified';
  const lastPublishFailed = activeDraftOrLiveVersion?.lastPublishResult?.status === 'failed';
  const dbReconnecting = Boolean(health?.dbInitializing || ['connecting', 'reconnecting'].includes(String(health?.dbErrorCategory || '').toLowerCase()));
  const dbConnected = health?.dbMode === 'mongodb' && health?.dbVerified === true && health?.dbWriteReadVerified === true;
  const hasUnsyncedData = Number(health?.pendingEventsCount || 0) > 0
    || Number(versionsData.persistence?.pendingCloudSyncCount || 0) > 0
    || health?.dataSyncStatus === 'updating';
  const providerSyncState = lastPublishFailed
    ? 'Publish Failed'
    : dbReconnecting
      ? 'Reconnecting'
      : !dbConnected
        ? (activeDraftOrLiveVersion?.lifecycleStatus === 'local_draft' ? 'Local Draft' : 'Offline')
      : hasUnsyncedData
        ? 'Unsynchronized'
        : liveAppVersion && isLiveVerified
          ? 'Published'
          : activeDraftOrLiveVersion?.lifecycleStatus === 'local_draft' || isBackupStorage
            ? 'Local Draft'
            : 'Connected';

  return (
    <div className="space-y-5 pb-10">
      {/* COMPACT STICKY ASSISTANT HEADER */}
      <div className="sticky top-16 z-20 -mx-2 px-2 py-2 bg-slate-50/95 dark:bg-slate-950/95 backdrop-blur">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs p-4 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            {/* Identity & Live Metadata */}
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 grid place-items-center shrink-0">
                  <Bot className="w-4 h-4" />
                </div>
                <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                  {fields.assistantDisplayName || defaultAssistantName}
                </h1>
                <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                  isLiveVerified
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950/50 dark:border-emerald-800 dark:text-emerald-300'
                    : 'bg-amber-50 border-amber-200 text-amber-800'
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${isLiveVerified ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                  {isLiveVerified ? `${companyPublicationIsOutboundOnly ? 'Published outbound' : 'Live'} (v${liveAppVersion ?? '?'})` : 'Setup Needed'}
                </span>
                {isDirty ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                    <Clock className="w-3 h-3" /> Unsaved Changes
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                    Draft Saved{lastSavedAt ? ` (${lastSavedAt})` : ''}
                  </span>
                )}
                {!canEdit && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-500">
                    <Lock className="w-3 h-3" /> View &amp; Test Only
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5 text-teal-600" />
                  <strong>Company:</strong> {fields.propertyInfo?.projectName || defaultProject}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Phone className="w-3.5 h-3.5 text-teal-600" />
                  <strong>Number:</strong> {callingNumber}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Volume2 className="w-3.5 h-3.5 text-teal-600" />
                  <strong>Voice:</strong> {currentVoiceLabel}
                </span>
                <span className="inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5 text-teal-600" />
                  <strong>Published:</strong> {liveAppVersion ? `v${liveAppVersion}${companyPublicationIsOutboundOnly ? ' · outbound only' : ''}` : 'Not published'}
                </span>
              </div>
            </div>

            {/* Primary Actions */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {canEdit && isDirty && (
                <>
                  <button
                    type="button"
                    disabled={undoStack.length === 0}
                    onClick={() => {
                      const prev = undoStack[undoStack.length - 1];
                      if (!prev) return;
                      setUndoStack((s) => s.slice(0, -1));
                      setFields(prev);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                    title="Undo last edit"
                  >
                    <Undo2 className="w-3.5 h-3.5" /> Undo
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (baselineFields) setFields(baselineFields);
                      setIsDirty(false);
                      setSaveState('saved');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                  >
                    <X className="w-3.5 h-3.5" /> Discard
                  </button>
                </>
              )}

              {canEdit && (
                <button
                  type="button"
                  disabled={!isDirty || saveState === 'saving' || hasForbiddenPronunciation}
                  onClick={() => saveDraftToBackend()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-3.5 py-2 text-xs font-bold disabled:opacity-40 transition"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saveState === 'saving' ? 'Saving...' : 'Save Draft'}
                </button>
              )}

              <button
                type="button"
                onClick={() => setTestModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border-2 border-teal-600 bg-white dark:bg-slate-900 hover:bg-teal-50 dark:hover:bg-teal-950/40 px-3.5 py-2 text-xs font-bold text-teal-700 dark:text-teal-300 transition"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                Test Assistant
              </button>

              {canEdit && (
                <button
                  type="button"
                  disabled={isBackupStorage || hasForbiddenPronunciation}
                  onClick={() => setPublishModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white px-4 py-2 text-xs font-bold shadow-xs transition disabled:opacity-50"
                >
                  <Rocket className="w-3.5 h-3.5" />
                  Publish Changes
                </button>
              )}
            </div>
          </div>

        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[210px_minmax(0,1fr)_255px]">
      <nav role="tablist" aria-label="AI Agent Studio sections" className="flex gap-1.5 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-900 xl:sticky xl:top-36 xl:flex-col xl:overflow-visible">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          return (
            <button key={tab.id} type="button" role="tab" aria-selected={selected} onClick={() => setActiveTab(tab.id)}
              className={`inline-flex shrink-0 items-center gap-2 rounded-xl px-3 py-2.5 text-left text-xs font-semibold transition xl:w-full ${selected ? 'bg-teal-600 text-white shadow-xs' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
              <Icon className="h-4 w-4 shrink-0" />
              <span className="flex-1">{tab.label}</span>
              {tab.id === 'improvements' && pendingImprovementsCount > 0 && <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${selected ? 'bg-teal-700' : 'bg-amber-100 text-amber-800'}`}>{pendingImprovementsCount}</span>}
            </button>
          );
        })}
      </nav>

      <main className="min-w-0 space-y-4">
      {/* Global feedback notices */}
      {isBackupStorage && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 flex items-center gap-2.5 text-xs text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>Primary cloud database is temporarily unavailable. Publishing live changes is paused until connectivity restores.</span>
        </div>
      )}
      {error && <FriendlyErrorNotice error={error} showAdvanced={isAdmin && uiMode === 'advanced'} onDismiss={() => setError(null)} />}
      {notice && <StatusNotice type="success">{notice}</StatusNotice>}

      {activeTab === 'overview' && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900" aria-labelledby="agent-overview-title">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><p className="text-[10px] font-bold uppercase tracking-[.16em] text-teal-600">Agent workspace</p><h2 id="agent-overview-title" className="mt-1 text-lg font-bold text-slate-900 dark:text-white">{fields.assistantDisplayName || defaultAssistantName} for {companyName}</h2><p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-500">Review the live identity, edit the conversation draft, check company knowledge, or test this exact saved version.</p></div>
            <button type="button" onClick={() => setTestModalOpen(true)} className="inline-flex items-center gap-2 rounded-xl bg-teal-600 px-3 py-2 text-xs font-bold text-white"><Play className="h-3.5 w-3.5" /> Test Assistant</button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
            {[{ label: 'Published version', value: liveAppVersion ? `v${liveAppVersion}` : 'Not verified' }, { label: 'Calling readiness', value: telephonyStatus?.outboundReady ? 'Provider ready' : 'Blocked / setup needed' }, { label: 'Approved knowledge', value: `${knowledgeItems.filter((item) => item.verificationStatus === 'verified' && item.allowedToStateOnCall).length} facts` }].map((item) => <div key={item.label} className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/50"><div className="text-[10px] font-medium text-slate-500">{item.label}</div><div className="mt-1 text-sm font-bold text-slate-900 dark:text-white">{item.value}</div></div>)}
          </div>
          {telephonyStatus?.scriptIdentityError && <StatusNotice type="warning" title="Live publishing needs identity verification">{telephonyStatus.scriptIdentityError}</StatusNotice>}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setActiveTab('conversation')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold dark:border-slate-700">Edit conversation</button>
            <button type="button" onClick={() => setActiveTab('knowledge')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold dark:border-slate-700">Review company knowledge</button>
            <button type="button" onClick={() => setActiveTab('history')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold dark:border-slate-700">Open version history</button>
          </div>
        </section>
      )}

      {/* TAB 1: CONVERSATION */}
      {activeTab === 'conversation' && (
        <CallingScriptTab
          scripts={scripts}
          activeScript={activeScript}
          showArchived={showArchivedScripts}
          onToggleShowArchived={(next) => {
            setShowArchivedScripts(next);
            loadWorkspace(selectedAgent?.agentId, { includeArchived: next, preserveScriptId: activeScript?.scriptId || '' });
          }}
          onSelectScript={handleSelectScript}
          onCreateScript={handleCreateScript}
          onRenameScript={handleRenameScript}
          onDuplicateScript={handleDuplicateScript}
          onArchiveScript={handleArchiveScript}
          onSetDefaultScript={handleSetDefaultScript}
          onExportScript={handleExportScript}
          onOpenImport={() => setImportModalOpen(true)}
          fields={fields}
          onUpdateField={updateField}
          canEdit={canEdit}
          retrievalError={retrievalError}
          onRetryLoad={() => loadWorkspace(selectedAgent?.agentId)}
          companyName={companyName}
          projectDefault={defaultProject}
        />
      )}

      {/* TAB 2: BUSINESS INFORMATION */}
      {activeTab === 'knowledge' && (
        <BusinessInfoTab
          businessInfo={fields.propertyInfo}
          faqs={fields.faqs}
          knowledgeItems={knowledgeItems}
          canEdit={canEdit}
          onChangeBusinessField={updateBusinessField}
          onChangeFaqs={(nextFaqs) => updateField('faqs', nextFaqs)}
          onAddKnowledgeFact={handleAddKnowledgeFact}
          onToggleKnowledgeStatus={handleToggleKnowledgeStatus}
          togglingKnowledgeId={togglingKnowledgeId}
        />
      )}

      {/* TAB 3: VOICE & LANGUAGE */}
      {activeTab === 'voice' && (
        <VoiceLanguageTab
          fields={fields}
          availableSpeakers={availableSpeakers}
          canEdit={canEdit}
          isDefaultCompany={isDefaultCompany}
          playingPreview={playingPreview}
          hasForbiddenPronunciation={hasForbiddenPronunciation}
          onUpdateField={updateField}
          onPlayVoiceSample={handlePlayVoiceSample}
        />
      )}

      {/* TAB 4: CALL TRANSFER */}
      {activeTab === 'transfer' && selectedAgent && (
        <HumanTransferCard
          agent={selectedAgent}
          user={user}
          uiMode={uiMode}
          onAgentUpdated={() => loadWorkspace(selectedAgent.agentId, { preserveScriptId: activeScript?.scriptId || '' })}
        />
      )}

      {/* TAB 5: AI IMPROVEMENTS */}
      {activeTab === 'improvements' && selectedAgent && (
        <AiImprovementsTab
          agent={selectedAgent}
          activeScript={activeScript}
          currentScriptText={fields.commonInstructions || fields.systemPrompt}
          canEdit={canEdit}
          uiMode={uiMode}
          onAppliedToDraft={() => loadWorkspace(selectedAgent.agentId, { preserveScriptId: activeScript?.scriptId || '' })}
        />
      )}

      {/* TAB 6: VERSION HISTORY */}
      {activeTab === 'history' && selectedAgent && (
        <VersionHistoryTab
          agent={selectedAgent}
          versions={versionsData.versions || []}
          liveAppVersion={liveAppVersion}
          canEdit={canEdit}
          isAdmin={isAdmin}
          onRestored={() => loadWorkspace(selectedAgent.agentId, { preserveScriptId: activeScript?.scriptId || '' })}
          onPublished={() => loadWorkspace(selectedAgent.agentId, { preserveScriptId: activeScript?.scriptId || '' })}
        />
      )}

      {/* MODALS (Preserved & Wired to Verified Sarvam Lifecycle) */}
      <ImportScriptModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        agentId={selectedAgent?.agentId}
        onImported={async () => {
          setNotice('Script imported safely into your draft.');
          await loadWorkspace(selectedAgent?.agentId);
        }}
      />

      <TestAssistantModal
        open={testModalOpen}
        onClose={() => setTestModalOpen(false)}
        agent={selectedAgent}
        versionId={activeDraftOrLiveVersion?.versionId}
        versionDoc={activeDraftOrLiveVersion}
        onEnsureSavedDraft={async () => {
          if (isDirty && canEdit) {
            const saved = await saveDraftToBackend();
            return saved?.versionId || activeDraftOrLiveVersion?.versionId;
          }
          return activeDraftOrLiveVersion?.versionId;
        }}
        onVersionsReload={() => loadWorkspace(selectedAgent?.agentId, { preserveScriptId: activeScript?.scriptId || '' })}
      />

      <PublishChangesModal
        open={publishModalOpen}
        onClose={() => setPublishModalOpen(false)}
        agent={selectedAgent}
        versionDoc={activeDraftOrLiveVersion}
        isDirty={isDirty}
        user={user}
        persistence={versionsData.persistence}
        callingNumber={callingNumber}
        publicationScope={versionsData.publicationScope}
        onSaveCompleteDraft={async () => {
          if (
            !isDirty &&
            activeDraftOrLiveVersion &&
            ['local_draft', 'synced_draft', 'committed', 'tested'].includes(activeDraftOrLiveVersion.lifecycleStatus)
          ) {
            return activeDraftOrLiveVersion;
          }
          return saveDraftToBackend();
        }}
        onVersionsReload={() => loadWorkspace(selectedAgent?.agentId, { preserveScriptId: activeScript?.scriptId || '' })}
      />

      <DraftConflictModal
        open={Boolean(conflictState)}
        conflictState={conflictState}
        myFields={{
          inboundGreeting: fields.inboundGreeting,
          outboundGreeting: fields.outboundGreeting,
          salesPitch: fields.commonInstructions
        }}
        busy={conflictBusy}
        onReviewLatest={async () => {
          setConflictBusy(true);
          try {
            setConflictState(null);
            await loadWorkspace(selectedAgent?.agentId, { preserveScriptId: activeScript?.scriptId || '' });
          } finally {
            setConflictBusy(false);
          }
        }}
        onKeepMyChanges={async () => {
          setConflictBusy(true);
          try {
            setConflictState(null);
            await saveDraftToBackend({ forceKeepMyChanges: true });
          } finally {
            setConflictBusy(false);
          }
        }}
        onClose={() => setConflictState(null)}
      />
      </main>

      <aside className="space-y-3 xl:sticky xl:top-36" aria-label="Agent details and readiness">
        <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-3">
            <div className="grid h-11 w-11 place-items-center rounded-2xl bg-gradient-to-br from-teal-500 to-violet-600 text-sm font-bold text-white">{String(fields.assistantDisplayName || defaultAssistantName).split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()}</div>
            <div className="min-w-0"><h2 className="truncate text-sm font-bold text-slate-900 dark:text-white">{fields.assistantDisplayName || defaultAssistantName}</h2><p className="truncate text-[10px] text-slate-500">{companyName}</p></div>
          </div>
          <button type="button" onClick={() => handlePlayVoiceSample(`Namaste, main ${fields.assistantDisplayName || defaultAssistantName}, ${companyName} ki AI assistant hoon.`)} disabled={Boolean(playingPreview)} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200"><Volume2 className={`h-3.5 w-3.5 ${playingPreview ? 'animate-pulse text-teal-600' : ''}`} />{playingPreview ? 'Playing voice preview…' : 'Preview voice'}</button>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-[10px] font-bold uppercase tracking-[.14em] text-slate-400">Configuration</h2>
          <dl className="mt-3 space-y-3 text-xs">
            <div className="flex items-start justify-between gap-3"><dt className="text-slate-500">Company</dt><dd className="max-w-[62%] text-right font-semibold text-slate-800 dark:text-slate-100">{companyName}</dd></div>
            <div className="flex items-start justify-between gap-3"><dt className="text-slate-500">Language</dt><dd className="text-right font-semibold text-slate-800 dark:text-slate-100">{fields.primaryLanguage === 'en-IN' ? 'Indian English' : fields.primaryLanguage === 'en-hi' ? 'Hindi + English' : 'Hindi / Hinglish'}</dd></div>
            <div className="flex items-start justify-between gap-3"><dt className="text-slate-500">Voice</dt><dd className="text-right font-semibold text-slate-800 dark:text-slate-100">{currentVoiceLabel}</dd></div>
            <div className="flex items-start justify-between gap-3"><dt className="text-slate-500">Assigned number</dt><dd className="max-w-[62%] text-right font-semibold text-slate-800 dark:text-slate-100">{callingNumber}</dd></div>
            <div className="flex items-start justify-between gap-3"><dt className="text-slate-500">Published version</dt><dd className="text-right font-semibold text-slate-800 dark:text-slate-100">{liveAppVersion ? `v${liveAppVersion}${companyPublicationIsOutboundOnly ? ' · outbound calls' : ''}` : 'Not verified'}</dd></div>
          </dl>
          <div className={`mt-4 rounded-xl border px-3 py-2.5 ${telephonyStatus?.outboundReady ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200' : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200'}`}>
            <div className="text-[10px] font-bold uppercase tracking-wide">Calling readiness</div>
            <div className="mt-1 text-xs font-semibold">{telephonyStatus?.outboundReady ? 'Verified for live calls' : 'Setup or publication needed'}</div>
            {!telephonyStatus?.outboundReady && <p className="mt-1 text-[10px] leading-relaxed">{telephonyStatus?.scriptIdentityError || telephonyStatus?.lastError || 'Provider readiness has not been verified.'}</p>}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between gap-2"><h2 className="text-xs font-bold text-slate-900 dark:text-white">Provider sync</h2><span className={`rounded-full px-2 py-1 text-[9px] font-bold ${providerSyncState === 'Published' || providerSyncState === 'Connected' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' : providerSyncState === 'Publish Failed' || providerSyncState === 'Offline' ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300' : 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200'}`}>{providerSyncState}</span></div>
          <p className="mt-2 text-[10px] leading-relaxed text-slate-500">{!dbConnected ? (dbReconnecting ? 'The database connection is being retried. Live publishing waits for a verified write/read connection.' : 'Cloud database is not connected. Draft changes stay local and live publishing is blocked.') : 'Provider state comes from saved script versions and verified deployment checks.'}</p>
          <button type="button" onClick={() => setTestModalOpen(true)} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white dark:bg-slate-100 dark:text-slate-900"><Play className="h-3.5 w-3.5" /> Test this version</button>
        </section>
      </aside>
      </div>
    </div>
  );
}
