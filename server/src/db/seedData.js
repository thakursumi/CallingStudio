import { buildBaseSystemPrompt } from '../prompt.js';
import { cloneDefaultPronunciations } from '../utils/pronunciations.js';

const nowIso = () => new Date().toISOString();

export function createSeedData(config) {
  const ts = nowIso();

  const seed = {
    users: [],
    platformRecords: [],
    platformAudit: [],
    customers: [],
    transcripts: [],
    recordings: [],
    agentMemories: [],
    outboundPermissions: [],
    callEvents: [],
    promptProposals: [],
    transfers: [],
    followUps: [],
    // Neutral install: no company-specific script versions, knowledge, leads, calls or appointments.
    scriptVersions: [],
    agents: [
      {
        agentId: 'agent-default',
        name: 'AI Voice Agent',
        business: 'Your Company',
        role: 'AI Voice Assistant',
        languages: ['Hindi', 'English', 'Hinglish'],
        primaryLanguage: 'hi-IN',
        ttsModel: config?.sarvamTtsModel || 'bulbul:v4-flash',
        voice: config?.sarvamTtsSpeaker || 'simran_enhi_customer',
        sarvamVoiceInternalId: '01a0cf17-12bd-7de3-9df0-f607db604d52',
        voicePace: 1.03,
        voicePitch: 0,
        voiceLoudness: 1.0,
        interruptionEnabled: true,
        interruptionSensitivity: 'medium',
        silenceDetectionMs: 850,
        minSpeechDurationMs: 180,
        silenceNudgeMessages: [
          'Ji, kya aap meri aawaz sun pa rahe hain?',
          'Lagta hai call par network break ho raha hai. Main Your Company se baad mein connect karungi. Namaste.'
        ],
        inboundGreeting: 'Namaste! Your Company mein aapka swagat hai. Bataiye, main aapki kaise madad kar sakti hoon?',
        outboundGreeting: 'Namaste {{user_name}} ji, main Your Company se baat kar rahi hoon. Kya abhi do minute baat kar sakte hain?',
        systemPrompt: buildBaseSystemPrompt({ business: 'Your Company' }),
        objectives: [],
        knowledgeNotes: '',
        maxDurationSeconds: 420,
        silenceTimeoutSeconds: 12,
        maxSilencePrompts: 2,
        transferFallbackBehavior: 'schedule_callback',
        fallbackPhone: '',
        humanTransferConfig: {
          enabled: false,
          triggers: ['explicit_request', 'ai_unable_to_answer'],
          destinationType: 'phone',
          executiveName: 'Senior Executive',
          executivePhone: '',
          availabilityHours: '09:30 - 19:00 IST (Mon-Sun)',
          unansweredBehavior: 'callback_task_and_notify',
          callbackOption: 'offer_human_callback',
          transferMode: 'blind',
          sarvamSyncStatus: 'not_synced',
          sarvamDraftVerified: false,
          sarvamLiveVerified: false,
          sarvamDraftDestination: '',
          sarvamLiveDestination: '',
          lastSyncedAt: '',
          lastVerifiedAt: '',
          updatedBy: '',
          updatedAt: ''
        },
        pronunciations: cloneDefaultPronunciations(),
        active: true,
        isDefault: true,
        createdAt: ts,
        updatedAt: ts
      }
    ],
    knowledge: [],
    leads: [],
    calls: [],
    callSummaries: [],
    appointments: [],
    campaigns: [],
    campaignQueue: [],
    settings: {
      key: 'default',
      retentionDays: config?.dataRetentionDays || 90,
      recordingEnabledByDefault: false,
      requireExplicitRecordingConsent: config?.recordingConsentRequired ?? true,
      defaultN8nMode: 'production',
      telephonyConfig: {
        provider: 'sarvam_samvaad',
        callerId: config?.telephonyCallerId || config?.sarvamAgentPhoneNumber || '',
        inboundRoutingMode: 'sarvam_vobiz_managed',
        ivrProviderNote: 'Calling number is managed by the configured Sarvam Voice Agents workspace.'
      },
      sarvamVoiceStatus: {
        verified: false,
        verifiedAt: '',
        appId: config?.samvaadExpectedAppId || '',
        deploymentId: config?.samvaadExpectedDeploymentId || '',
        appVersion: config?.sarvamAppVersion || null,
        connectionId: config?.sarvamConnectionId || '',
        agentPhoneNumber: config?.sarvamAgentPhoneNumber || config?.telephonyCallerId || '',
        deploymentStatus: 'unverified',
        lastError: 'Live Sarvam Voice Agents deployment verification has not succeeded yet.'
      },
      privacyNotice: 'Your Company stores call transcripts and lead consent flags subject to retention policy. Never treat WhatsApp detail requests as marketing consent without explicit approval.',
      businessProfile: {
        businessName: 'Your Company',
        projectName: '',
        city: '',
        supportPhone: ''
      },
      callingHours: {
        start: config?.callingHoursStart || '09:30',
        end: config?.callingHoursEnd || '19:00',
        timezone: 'Asia/Kolkata',
        workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
        respectDnd: true
      },
      automationPreferences: {
        saveCallDetails: true,
        qualifyInterestedLeads: true,
        notifyTeamOnSiteVisit: true, // legacy key name (means: notify team on appointment request)
        trackCampaignResults: true
      },
      notificationPreferences: {
        alertOnHotLeads: true,
        alertOnHumanHandoff: true,
        alertOnSiteVisitPending: true, // legacy key name (means: unconfirmed appointment alert)
        alertOnIntegrationIssue: true
      },
      sarvamMcpAuth: {
        status: 'not_connected',
        authMethod: 'none',
        mcpUrl: config?.sarvamMcpUrl || 'https://mcp.sarvam.ai/voice-agents',
        accessToken: '',
        refreshToken: '',
        tokenType: 'Bearer',
        clientId: '',
        redirectUri: '',
        obtainedAt: '',
        expiresAt: '',
        lastVerifiedAt: '',
        lastError: '',
        oauthClients: {},
        verifiedWorkspace: null
      },
      updatedAt: ts
    },
    activities: []
  };

  return seed;
}

