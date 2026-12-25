import { z } from 'zod';

export const LEAD_CLASSIFICATIONS = ['HOT', 'WARM', 'COLD', 'NOT_INTERESTED', 'DO_NOT_CALL', 'NEEDS_HUMAN', 'UNKNOWN'];
export const CALL_DIRECTIONS = ['inbound', 'outbound'];
const callingTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time between 00:00 and 23:59.');
const ianaTimezone = z.string().trim().max(80).refine((value) => {
  try { new Intl.DateTimeFormat('en', { timeZone: value }).format(); return true; } catch { return false; }
}, 'Use a valid IANA timezone.');
const workingDay = z.enum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

export const pronunciationEntriesSchema = z.record(z.string().max(160), z.string().max(320));
export const pronunciationsMapSchema = z.record(z.string().max(40), pronunciationEntriesSchema);
export const pronunciationsInputSchema = z.union([
  z.object({ pronunciations: pronunciationsMapSchema }),
  pronunciationsMapSchema
]);

export const syncPronunciationsRequestSchema = z.object({
  pronunciations: pronunciationsInputSchema.optional(),
  exactReplace: z.boolean().optional().default(false),
  dryRun: z.boolean().optional().default(false),
  sarvamAccessToken: z.string().trim().max(4096).optional().default('')
});

// Trigger ids (incl. 'ready_site_visit' = customer ready to book an appointment) are persisted identifiers; names kept for compatibility.
export const TRANSFER_TRIGGER_ENUM = [
  'explicit_request',
  'pricing_legal_negotiation',
  'ready_site_visit',
  'ai_unable_to_answer'
];

export const e164PhoneSchema = z.string().trim().regex(/^\+[1-9]\d{7,14}$/, {
  message: 'Transfer destination phone must be a valid E.164 number (e.g. +919876543210).'
});

const humanTransferBaseSchema = z.object({
  enabled: z.boolean().default(false),
  triggers: z.array(z.enum(TRANSFER_TRIGGER_ENUM)).default([
    'explicit_request',
    'pricing_legal_negotiation',
    'ready_site_visit',
    'ai_unable_to_answer'
  ]),
  destinationType: z.enum(['phone', 'sip_uri', 'dynamic']).default('phone'),
  executiveName: z.string().trim().max(120).default('Senior Executive'),
  executivePhone: z.union([e164PhoneSchema, z.literal('')]).optional().default(''),
  availabilityHours: z.string().trim().max(160).default('09:30 - 19:00 IST (Mon-Sun)'),
  unansweredBehavior: z.enum(['callback_task_and_notify', 'log_preferred_slot', 'polite_close']).default('callback_task_and_notify'),
  callbackOption: z.enum(['offer_human_callback', 'collect_preferred_time', 'notify_team_immediately']).default('offer_human_callback'),
  transferMode: z.enum(['blind', 'warm']).default('blind')
});

export const humanTransferConfigSchema = humanTransferBaseSchema.superRefine((data, ctx) => {
  if (data.enabled && data.destinationType === 'phone' && !String(data.executivePhone || '').trim()) {
    ctx.addIssue({
      code: 'custom',
      path: ['executivePhone'],
      message: 'An E.164 senior executive phone number (e.g. +919876543210) is required when Human Call Transfer is enabled.'
    });
  }
});

export const updateHumanTransferSchema = humanTransferBaseSchema.partial().superRefine((data, ctx) => {
  if (data.enabled === true && data.destinationType !== 'sip_uri' && data.executivePhone !== undefined && !String(data.executivePhone || '').trim()) {
    ctx.addIssue({
      code: 'custom',
      path: ['executivePhone'],
      message: 'Provide a valid E.164 senior executive mobile number before enabling live transfer.'
    });
  }
});

export const testHumanTransferSchema = z.object({
  confirmLiveTestCall: z.boolean().optional().default(false),
  scenario: z.enum(['explicit_human_request', 'unanswered_transfer', 'normal_enquiry_no_transfer']).optional().default('explicit_human_request'),
  testPhone: z.string().trim().max(32).optional().default('')
});

export const updateTransferRecordSchema = z.object({
  callbackStatus: z.enum(['none', 'pending', 'scheduled', 'completed']).optional(),
  callbackRequired: z.boolean().optional(),
  executiveName: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional()
});

export const setupAuthSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  password: z.string().min(8).max(128),
  setupToken: z.string().trim().max(256).optional()
});

export const registerAuthSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  password: z.string().min(12).max(72).refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Use a password under 73 bytes.')
});

export const accountTokenSchema = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/) });
export const passwordResetSchema = z.object({
  token: z.string().regex(/^[0-9a-f]{64}$/),
  password: z.string().min(12).max(72).refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Use a password under 73 bytes.')
});
export const accountEmailSchema = z.object({ email: z.string().trim().email().max(120) });
export const defaultWorkspaceSchema = z.object({ companyId: z.string().trim().min(1).max(100) });
export const workspaceAdminUnlockSchema = z.object({
  companyId: z.string().trim().min(1).max(100),
  password: z.string().min(1).max(128)
});
export const companyOnboardingDraftSchema = z.object({
  step: z.number().int().min(1).max(7),
  requestId: z.string().uuid(),
  name: z.string().trim().max(80).default(''),
  agentName: z.string().trim().max(40).default(''),
  profile: z.record(z.string(), z.any()).default({})
}).strict().refine((value) => Buffer.byteLength(JSON.stringify(value), 'utf8') <= 64 * 1024, 'Onboarding draft is too large.');
export const acceptWorkspaceInviteSchema = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/) });
export const previewCompanyAssistantSchema = z.object({
  name: z.string().trim().min(1).max(80), agentName: z.string().trim().max(40).optional().default('AI Assistant'),
  profile: z.record(z.string(), z.any()).default({}), message: z.string().trim().min(1).max(1200)
});

export const createUserSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  password: z.string().min(8).max(128),
  role: z.enum(['admin', 'manager', 'agent']).default('agent')
});

export const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  role: z.enum(['admin', 'manager', 'agent']).optional(),
  password: z.string().min(8).max(128).optional()
});

export const loginAuthSchema = z.object({
  email: z.string().trim().email().max(120),
  password: z.string().min(1).max(128)
});

export const createAgentSchema = z.object({
  name: z.string().trim().min(2).max(120),
  business: z.string().trim().min(2).max(100).default('Company'),
  role: z.string().trim().min(2).max(120).default('AI Voice Assistant'),
  languages: z.array(z.string().trim().min(2).max(40)).min(1).default(['Hindi', 'English', 'Hinglish']),
  primaryLanguage: z.string().trim().min(2).max(16).default('hi-IN'),
  ttsModel: z.enum(['bulbul:v3', 'bulbul:v4-flash', 'bulbul:v2']).default('bulbul:v4-flash'),
  voice: z.string().trim().min(2).max(80).default('simran_enhi_customer'),
  sarvamVoiceInternalId: z.string().trim().max(120).optional().default(''),
  voicePace: z.coerce.number().min(0.5).max(2.0).default(1.03),
  voicePitch: z.coerce.number().min(-0.75).max(0.75).default(0),
  voiceLoudness: z.coerce.number().min(0.3).max(3.0).default(1.0),
  interruptionEnabled: z.boolean().default(true),
  interruptionSensitivity: z.enum(['low', 'medium', 'high']).default('medium'),
  silenceDetectionMs: z.coerce.number().int().min(300).max(2500).default(850),
  minSpeechDurationMs: z.coerce.number().int().min(60).max(1000).default(180),
  silenceNudgeMessages: z.array(z.string().trim().min(1).max(300)).max(5).optional(),
  inboundGreeting: z.string().trim().min(5).max(800),
  outboundGreeting: z.string().trim().min(5).max(800),
  systemPrompt: z.string().trim().min(20).max(50000),
  objectives: z.array(z.string().trim().min(2).max(250)).default([]),
  knowledgeNotes: z.string().trim().max(4000).default(''),
  maxDurationSeconds: z.number().int().min(30).max(1800).default(420),
  silenceTimeoutSeconds: z.number().int().min(5).max(60).default(12),
  maxSilencePrompts: z.number().int().min(0).max(5).default(2),
  transferFallbackBehavior: z.enum(['schedule_callback', 'polite_close', 'warm_transfer_when_connected']).default('schedule_callback'),
  fallbackPhone: z.string().trim().max(40).default(''),
  humanTransferConfig: humanTransferConfigSchema.optional(),
  pronunciations: pronunciationsInputSchema.optional(),
  active: z.boolean().default(true),
  isDefault: z.boolean().default(false)
});

export const updateAgentSchema = createAgentSchema.partial();

export const testChatSchema = z.object({
  message: z.string().trim().min(1).max(1500),
  sessionId: z.string().regex(/^[a-f0-9-]{36}$/).optional(),
  agentId: z.string().trim().max(80).optional(),
  scriptVersionId: z.string().trim().max(120).optional(),
  customerMemorySummary: z.string().trim().max(1500).optional(),
  direction: z.enum(['inbound', 'outbound']).default('inbound')
});

export const KNOWLEDGE_CATEGORIES = [
  'company_overview',
  'services',
  'pricing',
  'faq',
  'process',
  'policies',
  'contact',
  'general',
  // Legacy categories kept valid for existing records
  'location',
  'project_overview',
  'amenities',
  'availability',
  'approvals',
  'legal_documents',
  'site_visits',
  'common_questions'
];

export const knowledgeSchema = z.object({
  project: z.string().trim().max(100).default(''),
  category: z.enum(KNOWLEDGE_CATEGORIES).default('faq'),
  title: z.string().trim().min(2).max(160),
  claim: z.string().trim().min(5).max(2000),
  verificationStatus: z.enum(['verified', 'unverified', 'disputed', 'quarantined']).default('unverified'),
  quarantineReason: z.string().trim().max(400).default(''),
  sourceReference: z.string().trim().max(300).default(''),
  allowedToStateOnCall: z.boolean().default(false),
  notes: z.string().trim().max(1000).default('')
});

export const updateKnowledgeSchema = knowledgeSchema.partial();

export const createLeadSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(40).default(''),
  email: z.string().trim().max(120).default(''),
  businessName: z.string().trim().max(120).default(''),
  businessType: z.string().trim().max(120).default(''),
  website: z.string().trim().max(300).refine((v) => !v || /^https?:\/\/[^\s]+$/i.test(v), 'Website must start with http:// or https://').default(''),
  city: z.string().trim().max(120).default(''),
  preferredLocation: z.string().trim().max(160).default(''),
  preferredPropertyLocation: z.string().trim().max(160).default(''),
  propertyInterest: z.string().trim().max(200).default(''),
  project: z.string().trim().max(120).default(''),
  serviceInterests: z.array(z.string().trim().min(1).max(160)).max(40).optional().default([]),
  // Company-specific qualification answers { fieldKey: value } (schema from the company profile).
  qualification: z.record(z.string().trim().min(1).max(80), z.string().trim().max(300)).optional().default({}),
  budget: z.string().trim().max(100).default(''),
  budgetMin: z.coerce.number().min(0).nullable().optional(),
  budgetMax: z.coerce.number().min(0).nullable().optional(),
  propertyType: z.string().trim().max(120).default(''),
  requiredPlotSize: z.string().trim().max(120).default(''),
  buyingPurpose: z.string().trim().max(80).default(''),
  purchaseTimeline: z.string().trim().max(120).default(''),
  financingRequirement: z.string().trim().max(120).default(''),
  referralSource: z.string().trim().max(160).default(''),
  referredBy: z.string().trim().max(140).default(''),
  requirementSummary: z.string().trim().max(2000).default(''),
  leadSource: z.string().trim().max(80).default('manual'),
  classification: z.enum(LEAD_CLASSIFICATIONS).default('WARM'),
  salesStage: z.string().trim().max(60).default(''),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional().default([]),
  callDirection: z.enum(['inbound', 'outbound', 'browser', 'manual']).default('manual'),
  followUpStatus: z.enum(['pending', 'scheduled', 'completed', 'cancelled', 'none']).default('none'),
  callbackTime: z.string().trim().max(150).default(''),
  siteVisitRequested: z.boolean().default(false),
  siteVisitConfirmed: z.boolean().default(false),
  preferredVisitTime: z.string().trim().max(150).default(''),
  whatsappConsent: z.boolean().default(false),
  doNotCall: z.boolean().default(false),
  consentBasis: z.string().trim().max(250).default('pending_verification'),
  assignedAgent: z.string().trim().max(120).default('Unassigned'),
  campaignId: z.string().trim().max(80).default(''),
  customFields: z.record(z.string().trim().min(1).max(80), z.string().trim().max(500)).optional().default({}),
  archived: z.boolean().default(false),
  preventDuplicate: z.boolean().optional(),
  initialNote: z.string().trim().max(1500).optional()
});

// Zod still applies defaults inside optional fields. Lead edits must keep
// omitted phone, consent and DNC fields untouched.
export const updateLeadSchema = z.object(Object.fromEntries(
  Object.entries(createLeadSchema.shape).map(([key, rule]) => [
    key,
    (rule instanceof z.ZodDefault ? rule.removeDefault() : rule).optional()
  ])
)).extend({
  stageReason: z.string().trim().max(300).optional(),
  markVerified: z.boolean().optional()
});

export const leadNoteSchema = z.object({
  text: z.string().trim().min(1).max(1500)
});

// Imported rows validate Name + Phone row-by-row so one incomplete row does not fail the entire sheet,
// and never force a default project name onto uploaded sheets.
export const importLeadItemSchema = createLeadSchema.omit({ consentBasis: true, whatsappConsent: true, doNotCall: true }).extend({
  name: z.string().trim().max(120).default(''),
  phone: z.string().trim().max(40).default(''),
  project: z.string().trim().max(120).default('')
});

export const importLeadsSchema = z.object({
  leads: z.array(importLeadItemSchema).min(1).max(5000),
  duplicateStrategy: z.enum(['skip', 'update_empty']).optional().default('skip')
});

export const bulkLeadsActionSchema = z.object({
  leadIds: z.array(z.string().trim().min(1).max(120)).min(1).max(500),
  action: z.enum([
    'assign_executive',
    'update_stage',
    'add_tag',
    'change_service',
    'schedule_followup',
    'archive',
    'restore',
    'add_to_campaign'
  ]),
  assignedAgent: z.string().trim().max(120).optional(),
  salesStage: z.string().trim().max(60).optional(),
  tag: z.string().trim().max(40).optional(),
  project: z.string().trim().max(120).optional(),
  serviceInterest: z.string().trim().max(160).optional(),
  callbackTime: z.string().trim().max(150).optional(),
  followupNote: z.string().trim().max(500).optional(),
  campaignName: z.string().trim().max(120).optional()
});

export const mergeDuplicateLeadsSchema = z.object({
  primaryLeadId: z.string().trim().min(1).max(120),
  duplicateLeadIds: z.array(z.string().trim().min(1).max(120)).min(1).max(20),
  confirmDistinctProjects: z.boolean().optional().default(false)
});

export const parseSheetSchema = z.object({
  filename: z.string().trim().max(240).optional().default(''),
  fileBase64: z.string().min(1).max(12_000_000),
  sheetIndex: z.coerce.number().int().min(0).max(50).optional().default(0)
});

export const analyzeCallSchema = z.object({
  transcript: z.string().trim().min(10).max(20000),
  direction: z.enum(CALL_DIRECTIONS).default('inbound'),
  call_id: z.string().trim().min(1).max(120).optional(),
  duration_seconds: z.coerce.number().min(0).max(86400).default(0),
  from_number: z.string().trim().max(40).default(''),
  to_number: z.string().trim().max(40).default(''),
  mode: z.enum(['auto', 'n8n', 'direct']).default('auto'),
  webhookTarget: z.enum(['production', 'test']).default('production')
});

export const endBrowserCallSchema = z.object({
  callId: z.string().trim().min(1).max(120),
  direction: z.enum(CALL_DIRECTIONS).default('inbound'),
  durationSeconds: z.coerce.number().min(0).max(86400).default(0),
  transcriptText: z.string().trim().max(20000).default(''),
  agentId: z.string().trim().max(80).optional()
});

export const ttsRequestSchema = z.object({
  text: z.string().trim().min(1).max(2000),
  languageCode: z.string().trim().min(2).max(16).default('hi-IN'),
  speaker: z.string().trim().min(2).max(80).default('simran_enhi_customer'),
  model: z.enum(['bulbul:v3', 'bulbul:v4-flash', 'bulbul:v2']).default('bulbul:v4-flash'),
  pace: z.coerce.number().min(0.5).max(2.0).default(1.03),
  pitch: z.coerce.number().min(-0.75).max(0.75).optional(),
  loudness: z.coerce.number().min(0.3).max(3.0).optional(),
  agentId: z.string().trim().max(80).optional().default(''),
  pronunciations: pronunciationsInputSchema.optional()
});

export const createAppointmentSchema = z.object({
  leadId: z.string().trim().max(80).default(''),
  leadName: z.string().trim().min(1).max(120),
  leadPhone: z.string().trim().max(40).default(''),
  project: z.string().trim().max(120).default(''),
  appointmentType: z.string().trim().max(100).default(''),
  subject: z.string().trim().max(200).default(''),
  requestedTime: z.string().trim().min(1).max(200),
  requestedDateIso: z.string().trim().max(40).default(''),
  requestedLocalTime: z.string().trim().max(10).default(''),
  confirmedTime: z.string().trim().max(200).default(''),
  confirmedDateIso: z.string().trim().max(40).default(''),
  confirmedTimeSlot: z.string().trim().max(80).default(''),
  timezone: z.string().trim().min(1).max(80).default('Asia/Kolkata'),
  durationMinutes: z.coerce.number().int().min(5).max(480).default(30),
  meetingMode: z.enum(['phone', 'video', 'in_person']).default('phone'),
  meetingLocation: z.string().trim().max(300).default(''),
  meetingLink: z.string().trim().max(500).refine((value) => !value || /^https?:\/\/[^\s]+$/i.test(value), 'Meeting link must start with http:// or https://').default(''),
  resolvedDateIso: z.string().trim().max(40).default(''),
  dateNeedsConfirmation: z.boolean().optional(),
  notificationSent: z.boolean().optional(),
  notificationChannel: z.string().trim().max(40).default(''),
  confirmedBy: z.string().trim().max(120).default(''),
  confirmedAt: z.string().trim().max(40).default(''),
  status: z.enum(['requested', 'needs_confirmation', 'pending_verification', 'confirmed', 'rescheduled', 'completed', 'cancelled']).default('requested'),
  siteVisitConfirmed: z.boolean().default(false),
  sourceCallId: z.string().trim().max(120).default(''),
  assignedTo: z.string().trim().max(120).default('Sales Coordinator'),
  notes: z.string().trim().max(1500).default('')
});

export const updateAppointmentSchema = createAppointmentSchema.partial();

export const FOLLOWUP_TYPE_ENUM = [
  'customer_callback',
  'senior_executive_callback',
  'pricing_discussion',
  'property_information',
  'site_visit_confirmation',
  'site_visit_followup',
  'customer_objection',
  'missed_call_followup',
  'general_followup'
];

export const FOLLOWUP_STATUS_ENUM = ['pending', 'scheduled', 'in_progress', 'completed', 'cancelled'];
export const FOLLOWUP_PRIORITY_ENUM = ['high', 'normal', 'low'];
export const FOLLOWUP_METHOD_ENUM = ['human_executive_callback', 'ai_callback'];
export const FOLLOWUP_SOURCE_ENUM = ['ai_generated', 'manual', 'human_transfer', 'imported', 'campaign'];
export const REMINDER_PREF_ENUM = ['none', 'at_time', '15m', '30m', '1h', '1d'];
export const COMPLETION_OUTCOME_ENUM = [
  'customer_contacted',
  'information_provided',
  'senior_executive_connected',
  'site_visit_scheduled',
  'customer_declined',
  'no_longer_required'
];

export const createFollowUpSchema = z.object({
  leadId: z.string().trim().max(120).optional().default(''),
  customerId: z.string().trim().max(120).optional().default(''),
  callId: z.string().trim().max(120).optional().default(''),
  customerName: z.string().trim().max(120).optional().default(''),
  phone: z.string().trim().max(40).optional().default(''),
  project: z.string().trim().max(120).optional().default(''),
  serviceInterest: z.string().trim().max(400).optional().default(''),
  category: z.string().trim().max(100).optional().default(''),
  reason: z.string().trim().max(600).optional().default(''),
  originalCustomerStatement: z.string().trim().max(1000).optional().default(''),
  followUpType: z.enum(FOLLOWUP_TYPE_ENUM).optional().default('customer_callback'),
  priority: z.enum(FOLLOWUP_PRIORITY_ENUM).optional().default('normal'),
  priorityReason: z.string().trim().max(240).optional().default(''),
  method: z.enum(FOLLOWUP_METHOD_ENUM).optional().default('human_executive_callback'),
  source: z.enum(FOLLOWUP_SOURCE_ENUM).optional().default('manual'),
  scheduledDateIso: z.string().trim().regex(/^$|^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.').optional().default(''),
  scheduledTime: z.string().trim().regex(/^$|^\d{2}:\d{2}$/, 'Use HH:mm 24-hour time format.').optional().default(''),
  preferredTimeWindow: z.string().trim().max(40).optional().default(''),
  assignedExecutive: z.string().trim().max(120).optional().default('Unassigned'),
  requestedExecutive: z.string().trim().max(120).optional().default(''),
  reminderPreference: z.enum(REMINDER_PREF_ENUM).optional().default('15m'),
  autoCallbackEnabled: z.boolean().optional().default(false),
  autoCallbackScriptId: z.string().trim().max(120).optional().default(''),
  autoCallbackMaxRetries: z.coerce.number().int().min(0).max(5).optional().default(2),
  notes: z.string().trim().max(1500).optional().default(''),
  allowDuplicate: z.boolean().optional().default(false)
});

export const updateFollowUpSchema = z.object({
  reason: z.string().trim().max(600).optional(),
  project: z.string().trim().max(120).optional(),
  serviceInterest: z.string().trim().max(400).optional(),
  category: z.string().trim().max(100).optional(),
  followUpType: z.enum(FOLLOWUP_TYPE_ENUM).optional(),
  priority: z.enum(FOLLOWUP_PRIORITY_ENUM).optional(),
  priorityReason: z.string().trim().max(240).optional(),
  method: z.enum(FOLLOWUP_METHOD_ENUM).optional(),
  assignedExecutive: z.string().trim().max(120).optional(),
  requestedExecutive: z.string().trim().max(120).optional(),
  reminderPreference: z.enum(REMINDER_PREF_ENUM).optional(),
  reminderStatus: z.enum(['none', 'scheduled', 'sent', 'acknowledged', 'cancelled']).optional(),
  autoCallbackEnabled: z.boolean().optional(),
  autoCallbackScriptId: z.string().trim().max(120).optional(),
  autoCallbackMaxRetries: z.coerce.number().int().min(0).max(5).optional(),
  status: z.enum(['pending', 'scheduled', 'in_progress']).optional()
});

export const rescheduleFollowUpSchema = z.object({
  scheduledDateIso: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Select a valid date (YYYY-MM-DD).'),
  scheduledTime: z.string().trim().regex(/^$|^\d{2}:\d{2}$/, 'Use HH:mm time format.').optional().default(''),
  preferredTimeWindow: z.string().trim().max(40).optional().default(''),
  reason: z.string().trim().max(400).optional().default(''),
  note: z.string().trim().max(1000).optional().default(''),
  reminderPreference: z.enum(REMINDER_PREF_ENUM).optional()
});

export const completeFollowUpSchema = z.object({
  completionOutcome: z.enum(COMPLETION_OUTCOME_ENUM).default('customer_contacted'),
  completionNotes: z.string().trim().max(1500).optional().default(''),
  completedCallId: z.string().trim().max(120).optional().default(''),
  scheduleNext: z.boolean().optional().default(false),
  nextScheduledDateIso: z.string().trim().regex(/^$|^\d{4}-\d{2}-\d{2}$/).optional().default(''),
  nextScheduledTime: z.string().trim().regex(/^$|^\d{2}:\d{2}$/).optional().default(''),
  nextReason: z.string().trim().max(400).optional().default(''),
  nextFollowUpType: z.enum(FOLLOWUP_TYPE_ENUM).optional(),
  nextPriority: z.enum(FOLLOWUP_PRIORITY_ENUM).optional(),
  nextMethod: z.enum(FOLLOWUP_METHOD_ENUM).optional(),
  nextAssignedExecutive: z.string().trim().max(120).optional()
});

export const cancelFollowUpSchema = z.object({
  cancellationReason: z.string().trim().max(500).optional().default('')
});

export const reopenFollowUpSchema = z.object({
  reopenReason: z.string().trim().max(500).optional().default(''),
  scheduledDateIso: z.string().trim().regex(/^$|^\d{4}-\d{2}-\d{2}$/).optional().default(''),
  scheduledTime: z.string().trim().regex(/^$|^\d{2}:\d{2}$/).optional().default('')
});

export const followUpNoteSchema = z.object({
  text: z.string().trim().min(1).max(1500)
});

export const bulkFollowUpsSchema = z.object({
  followUpIds: z.array(z.string().trim().min(1).max(120)).min(1).max(200),
  action: z.enum(['assign_executive', 'change_priority', 'reschedule', 'cancel']),
  assignedExecutive: z.string().trim().max(120).optional(),
  priority: z.enum(FOLLOWUP_PRIORITY_ENUM).optional(),
  scheduledDateIso: z.string().trim().regex(/^$|^\d{4}-\d{2}-\d{2}$/).optional(),
  scheduledTime: z.string().trim().regex(/^$|^\d{2}:\d{2}$/).optional(),
  reason: z.string().trim().max(400).optional(),
  confirmOverrideAgreedTimes: z.boolean().optional().default(false)
});

export const createCampaignSchema = z.object({
  name: z.string().trim().min(2).max(150),
  purpose: z.string().trim().max(240).default('Customer outreach'),
  objective: z.string().trim().max(500).default(''),
  serviceName: z.string().trim().max(160).default(''),
  templateId: z.string().trim().max(120).default(''),
  language: z.string().trim().max(20).default('hi-IN'),
  agentId: z.string().trim().min(1).max(80),
  scriptVersionId: z.string().trim().max(120).default(''),
  callingHoursStart: z.string().regex(/^\d{2}:\d{2}$/).default('09:30'),
  callingHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).default('19:00'),
  timezone: z.string().trim().max(60).default('Asia/Kolkata'),
  maxConcurrentCalls: z.coerce.number().int().min(1).max(10).default(2),
  maxRetries: z.coerce.number().int().min(0).max(5).default(2),
  retryDelayMinutes: z.coerce.number().int().min(1).max(1440).default(30),
  requireExplicitConsent: z.boolean().default(true),
  respectDnd: z.boolean().default(true),
  dltTemplateId: z.string().trim().max(120).default(''),
  leadIds: z.array(z.string().trim().min(1)).default([]),
  scheduledAt: z.string().trim().max(60).default('')
});

export const confirmCampaignLaunchSchema = z.object({ confirmLiveExecution: z.literal(true) });

export const updateCampaignSchema = createCampaignSchema.partial().extend({
  status: z.enum(['draft', 'scheduled', 'running', 'paused', 'completed', 'failed', 'cancelled']).optional()
});

export const updateSettingsSchema = z.object({
  retentionDays: z.coerce.number().int().min(7).max(3650).optional(),
  recordingEnabledByDefault: z.boolean().optional(),
  requireExplicitRecordingConsent: z.boolean().optional(),
  defaultN8nMode: z.enum(['production', 'test']).optional(),
  privacyNotice: z.string().trim().max(2000).optional(),
  telephonyConfig: z.object({
    provider: z.enum(['sarvam_samvaad', 'none']).optional(),
    callerId: z.string().trim().regex(/^\+[1-9]\d{7,14}$/).optional(),
    inboundRoutingMode: z.string().trim().max(80).optional(),
    ivrProviderNote: z.string().trim().max(1000).optional()
  }).optional(),
  businessProfile: z.object({
    businessName: z.string().trim().min(1).max(120).optional(),
    projectName: z.string().trim().min(1).max(120).optional(),
    city: z.string().trim().max(120).optional(),
    supportPhone: z.string().trim().max(40).optional()
  }).optional(),
  callingHours: z.object({
    start: callingTime.optional(),
    end: callingTime.optional(),
    timezone: ianaTimezone.optional(),
    workingDays: z.array(workingDay).min(1).max(7).refine((days) => new Set(days).size === days.length, 'Working days cannot repeat.').optional(),
    breaks: z.array(z.object({ start: callingTime, end: callingTime }).strict()).max(12).optional(),
    holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD holiday dates.')).max(100).optional(),
    respectDnd: z.boolean().optional()
  }).optional(),
  automationPreferences: z.object({
    saveCallDetails: z.boolean().optional(),
    qualifyInterestedLeads: z.boolean().optional(),
    notifyTeamOnSiteVisit: z.boolean().optional(),
    trackCampaignResults: z.boolean().optional()
  }).optional(),
  notificationPreferences: z.object({
    alertOnHotLeads: z.boolean().optional(),
    alertOnHumanHandoff: z.boolean().optional(),
    alertOnSiteVisitPending: z.boolean().optional(),
    alertOnIntegrationIssue: z.boolean().optional()
  }).optional()
});

const outboundConsentEvidenceSchema = z.object({
  source: z.enum(['customer_enquiry', 'written_opt_in', 'recorded_opt_in', 'carrier_consent']),
  reference: z.string().trim().min(3).max(240),
  occurredAt: z.iso.datetime({ offset: true })
});

export const outboundCallSchema = z.object({
  leadId: z.string().trim().max(120).optional().default(''),
  followUpId: z.string().trim().max(120).optional().default(''),
  phone: z.string().trim().max(32).optional().default(''),
  customerName: z.string().trim().max(120).optional().default(''),
  destinationToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  consentConfirmed: z.boolean().optional().default(false),
  consentEvidence: outboundConsentEvidenceSchema.optional(),
  overrideCallingHours: z.boolean().optional().default(false),
  appVersion: z.coerce.number().int().min(1).max(999).optional(),
  scriptId: z.string().trim().max(120).optional().default(''),
  scriptVersionId: z.string().trim().max(120).optional().default('')
});

export const outboundPreferenceSchema = outboundCallSchema.pick({ leadId: true, phone: true, destinationToken: true }).extend({
  action: z.enum(['renewed', 'revoked']),
  reviewKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  verifiedEvidence: z.literal(true),
  evidence: outboundConsentEvidenceSchema.extend({
    source: z.enum(['written_opt_in', 'recorded_opt_in', 'carrier_consent', 'customer_opt_out'])
  })
}).refine(({ action, evidence }) => (action === 'revoked') === (evidence.source === 'customer_opt_out'), {
  path: ['evidence', 'source'],
  message: 'Choose the appropriate customer evidence for this preference change.'
});

export const importScriptSchema = z.object({
  filename: z.string().trim().max(240).optional().default(''),
  mimeType: z.string().trim().max(160).optional().default(''),
  fileBase64: z.string().max(8_000_000).optional().default(''),
  rawText: z.string().max(6_000_000).optional().default(''),
  useSarvamAi: z.boolean().optional().default(true),
  addClaimsToKnowledgeAsUnverified: z.boolean().optional().default(true),
  createDraftVersion: z.boolean().optional().default(true),
  draftLabel: z.string().trim().max(100).optional().default('')
});

export const saveScriptDraftSchema = z.object({
  versionId: z.string().trim().max(120).optional().default(''),
  label: z.string().trim().max(100).optional().default(''),
  commitNotes: z.string().trim().max(1000).optional().default(''),
  expectedRevision: z.coerce.number().int().min(1).optional(),
  expectedUpdatedAt: z.string().trim().max(80).optional().default(''),
  forceKeepMyChanges: z.boolean().optional().default(false),
  linkedProposalIds: z.array(z.string().trim().max(120)).optional().default([]),
  sourceImport: z.object({
    filename: z.string().trim().max(240).optional().default(''),
    fileType: z.string().trim().max(40).optional().default('manual'),
    rawText: z.string().max(6_000_000).optional().default(''),
    parserUsed: z.string().trim().max(80).optional().default('manual'),
    byteSize: z.coerce.number().int().min(0).optional().default(0),
    source: z.string().trim().max(80).optional().default(''),
    sarvamAppVersion: z.coerce.number().int().min(1).nullable().optional(),
    sarvamPromptSha: z.string().trim().max(120).optional().default('')
  }).optional(),
  editedConfig: z.object({
    name: z.string().trim().min(2).max(120).optional(),
    assistantName: z.preprocess((v) => (v === null ? '' : v), z.string().trim().max(80).optional()),
    business: z.preprocess((v) => (v === null ? '' : v), z.string().trim().max(120).optional()),
    role: z.string().trim().max(120).optional(),
    primaryLanguage: z.string().trim().max(16).optional(),
    ttsModel: z.enum(['bulbul:v3', 'bulbul:v4-flash', 'bulbul:v2']).optional(),
    voice: z.string().trim().max(80).optional(),
    sarvamVoiceInternalId: z.string().trim().max(120).optional(),
    voicePace: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.coerce.number().min(0.5).max(2.0).optional()),
    voicePitch: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.coerce.number().min(-0.75).max(0.75).optional()),
    voiceLoudness: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.coerce.number().min(0.3).max(3.0).optional()),
    interruptionEnabled: z.preprocess((v) => (v === null ? undefined : v), z.boolean().optional()),
    interruptionSensitivity: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.enum(['low', 'medium', 'high']).optional()),
    silenceDetectionMs: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.coerce.number().int().min(300).max(2500).optional()),
    minSpeechDurationMs: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.coerce.number().int().min(60).max(1000).optional()),
    silenceNudgeMessages: z.preprocess((v) => (v === null ? undefined : v), z.array(z.string().trim().min(1).max(300)).max(5).optional()),
    inboundGreeting: z.string().trim().min(5).max(4000).optional(),
    outboundGreeting: z.preprocess((v) => (v === null ? '' : v), z.string().trim().max(4000).optional()),
    inboundScript: z.preprocess((v) => (v === null ? '' : v), z.string().trim().max(30000).optional()),
    outboundScript: z.preprocess((v) => (v === null ? '' : v), z.string().trim().max(30000).optional()),
    commonInstructions: z.preprocess((v) => (v === null ? '' : v), z.string().trim().max(40000).optional()),
    systemPrompt: z.string().trim().min(20).max(50000).optional(),
    promptMode: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.enum(['structured', 'exact_sarvam']).optional()),
    conversationRules: z.preprocess((v) => (v === null ? undefined : v), z.array(z.string().trim().max(2000)).optional()),
    pronunciationInstructions: z.preprocess((v) => (v === null ? '' : v), z.string().trim().max(12000).optional()),
    objectives: z.preprocess((v) => (v === null ? undefined : v), z.array(z.string().trim().max(500)).optional()),
    knowledgeNotes: z.preprocess((v) => (v === null ? '' : v), z.string().trim().max(30000).optional()),
    propertyInfo: z.record(z.string(), z.string().max(4000)).optional(),
    salesPitch: z.preprocess((v) => (v === null ? '' : v), z.string().trim().max(12000).optional()),
    discoveryQuestions: z.preprocess((v) => (v === null ? undefined : v), z.array(z.string().trim().max(1000)).optional()),
    objectionHandling: z.preprocess((v) => (v === null ? undefined : v), z.array(z.string().trim().max(2000)).optional()),
    faqs: z.preprocess((v) => (v === null ? undefined : v), z.array(z.object({
      question: z.string().trim().min(1).max(500),
      answer: z.string().trim().max(2000).default(''),
      verificationStatus: z.enum(['verified', 'unverified', 'disputed']).optional().default('unverified')
    })).optional()),
    handoffConditions: z.preprocess((v) => (v === null ? undefined : v), z.array(z.string().trim().max(2000)).optional()),
    closing: z.preprocess((v) => (v === null ? '' : v), z.string().trim().max(12000).optional()),
    humanTransferConfig: z.preprocess((v) => (v === null ? undefined : v), humanTransferConfigSchema.optional()),
    pronunciations: z.preprocess((v) => (v === null ? undefined : v), pronunciationsInputSchema.optional()),
    sarvamVariables: z.array(z.any()).optional(),
    sarvamTools: z.array(z.any()).optional(),
    sarvamKnowledgeBases: z.array(z.any()).optional(),
    sarvamVoicemailConfig: z.any().optional(),
    sarvamPromptSha: z.string().trim().max(120).optional(),
    sarvamSourceVersion: z.coerce.number().int().min(1).nullable().optional(),
    sarvamOutboundGreetingMode: z.string().trim().max(120).optional(),
    onStartToolEnabled: z.boolean().optional(),
    onEndWebhookEnabled: z.boolean().optional()
  })
});

export const importSarvamScriptSchema = z.object({
  source: z.enum(['draft', 'live', 'version']).optional().default('draft'),
  appVersion: z.coerce.number().int().min(1).max(999).optional(),
  versionId: z.string().trim().max(120).optional().default(''),
  overwriteMode: z.enum(['overwrite_draft', 'new_draft']).optional().default('new_draft'),
  confirmOverwrite: z.boolean().optional().default(false),
  expectedRevision: z.coerce.number().int().min(1).optional(),
  draftLabel: z.string().trim().max(120).optional().default(''),
  sarvamAccessToken: z.string().trim().max(8000).optional().default('')
});

export const deployScriptVersionSchema = z.object({
  confirmDeploy: z.boolean(),
  commitNotes: z.string().trim().max(1000).optional().default(''),
  hasUnsavedChanges: z.boolean().optional().default(false),
  expectedRevision: z.coerce.number().int().min(1).optional()
});

export const rollbackScriptVersionSchema = z.object({
  confirmRollback: z.boolean(),
  targetVersionId: z.string().trim().max(120).optional().default(''),
  targetAppVersion: z.coerce.number().int().min(1).max(999).optional(),
  reason: z.string().trim().max(500).optional().default(''),
  hasUnsavedChanges: z.boolean().optional().default(false)
});

export const testScriptVersionSchema = z.object({
  includeSarvamEvals: z.boolean().optional().default(false),
  confirmPaidSarvamEvals: z.boolean().optional().default(false),
  retryAfterProviderIssue: z.boolean().optional().default(false)
});

export const testSarvamChatSchema = z.object({
  message: z.string().trim().min(1).max(1500),
  interactionId: z.string().trim().max(240).optional().default(''),
  startInteraction: z.boolean().optional(),
  endInteraction: z.boolean().optional().default(false),
  target: z.enum(['draft', 'live', 'version']).optional().default('draft'),
  appVersion: z.coerce.number().int().min(1).max(999).optional(),
  saveLogs: z.boolean().optional().default(false),
  sarvamAccessToken: z.string().trim().max(8000).optional().default('')
});

export const commitScriptVersionSchema = z.object({
  confirmCommit: z.boolean().optional().default(false),
  commitNotes: z.string().trim().max(1000).optional().default(''),
  hasUnsavedChanges: z.boolean().optional().default(false),
  expectedRevision: z.coerce.number().int().min(1).optional(),
  sarvamAccessToken: z.string().trim().max(8000).optional().default('')
});

export const syncSarvamDraftSchema = z.object({
  expectedRevision: z.coerce.number().int().min(1).optional(),
  expectedRemotePromptSha: z.string().trim().max(120).optional().default(''),
  forceRemoteOverwrite: z.boolean().optional().default(false),
  hasUnsavedChanges: z.boolean().optional().default(false),
  sarvamAccessToken: z.string().trim().max(8000).optional().default('')
});

export const sarvamOAuthStartSchema = z.object({
  redirectOrigin: z.string().trim().max(300).optional().default(''),
  returnPath: z.enum(['/agents', '/integrations']).optional().default('/agents')
});

export const sarvamMcpManualTokenSchema = z.object({
  accessToken: z.string().trim().min(10).max(8000)
});

export const createCallScriptSchema = z.object({
  name: z.string().trim().min(2).max(140),
  companyName: z.string().trim().max(120).optional().default(''),
  project: z.string().trim().max(120).optional().default(''),
  callDirection: z.enum(['inbound', 'outbound', 'both']).optional().default('both'),
  assistantName: z.string().trim().max(80).optional().default(''),
  inboundGreeting: z.string().trim().max(4000).optional().default(''),
  outboundGreeting: z.string().trim().max(4000).optional().default(''),
  inboundScript: z.string().trim().max(30000).optional().default(''),
  outboundScript: z.string().trim().max(30000).optional().default(''),
  commonInstructions: z.string().trim().max(40000).optional().default(''),
  systemPrompt: z.string().trim().max(50000).optional().default(''),
  propertyInfo: z.record(z.string(), z.string().max(4000)).optional().default({}),
  faqs: z.array(z.object({
    question: z.string().trim().min(1).max(500),
    answer: z.string().trim().max(2000).default('')
  })).optional().default([]),
  voice: z.string().trim().max(80).optional().default(''),
  ttsModel: z.string().trim().max(40).optional().default(''),
  primaryLanguage: z.string().trim().max(24).optional().default('hi-IN'),
  voicePace: z.coerce.number().min(0.5).max(2.0).optional().default(1.03),
  isDefault: z.boolean().optional().default(false),
  notes: z.string().trim().max(1000).optional().default('')
});

export const updateCallScriptSchema = createCallScriptSchema.partial().extend({
  status: z.enum(['active', 'archived']).optional(),
  linkedVersionId: z.string().trim().max(120).optional(),
  publishedVersion: z.coerce.number().int().min(1).nullable().optional()
});

export const reviewProposalSchema = z.object({
  status: z.enum(['approved', 'approved_for_next_version', 'rejected', 'pending_review', 'applied_to_local_draft']),
  reviewNotes: z.string().trim().max(1000).optional().default(''),
  createLocalDraftVersion: z.boolean().optional().default(false)
});

export const applyProposalGroupSchema = z.object({
  proposalIds: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
  editedSuggestion: z.string().trim().max(2000).optional().default(''),
  agentId: z.string().trim().max(120).optional().default(''),
  scriptId: z.string().trim().max(120).optional().default(''),
  reviewNotes: z.string().trim().max(1000).optional().default('')
});

export const ignoreProposalGroupSchema = z.object({
  proposalIds: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
  reviewNotes: z.string().trim().max(1000).optional().default('')
});

export const regenerateCallSummarySchema = z.object({
  mode: z.enum(['auto', 'n8n', 'direct']).optional().default('auto'),
  webhookTarget: z.enum(['production', 'test']).optional().default('production'),
  fetchRemoteTranscript: z.boolean().optional().default(true)
});

export const summaryCorrectionSchema = z.object({
  reason: z.string().trim().max(400).optional().default(''),
  summaryText: z.string().trim().max(4000).optional(),
  customer: z.object({
    customerName: z.string().trim().max(120).nullable().optional(),
    customerLocation: z.string().trim().max(150).nullable().optional(),
    existingOrNewCustomer: z.enum(['existing', 'new', 'unknown']).optional(),
    preferredLanguage: z.string().trim().max(60).nullable().optional()
  }).optional(),
  // Company qualification answers (flat map keyed by the company's qualification field keys).
  qualification: z.record(z.string().trim().min(1).max(80), z.string().trim().max(300)).optional(),
  // Legacy commercial fields: accepted so old records can still be corrected; not used for new work.
  property: z.object({
    propertyType: z.string().trim().max(160).nullable().optional(),
    preferredPropertyLocation: z.string().trim().max(160).nullable().optional(),
    requiredPlotSize: z.string().trim().max(120).nullable().optional(),
    buyingPurpose: z.enum(['weekend_home', 'investment', 'farming', 'retirement', 'resale', 'both', 'other', 'not_discussed']).optional(),
    budgetText: z.string().trim().max(120).nullable().optional(),
    budgetMin: z.number().nullable().optional(),
    budgetMax: z.number().nullable().optional(),
    budgetCurrency: z.enum(['INR']).nullable().optional(),
    rateQuoted: z.string().trim().max(120).nullable().optional(),
    rateUnit: z.string().trim().max(60).nullable().optional(),
    rateSource: z.enum(['Customer', 'Agent', 'Verified Listing']).nullable().optional(),
    purchaseTimeline: z.string().trim().max(120).nullable().optional(),
    referralSource: z.string().trim().max(160).nullable().optional(),
    referredBy: z.string().trim().max(140).nullable().optional(),
    propertyReferenceId: z.string().trim().max(120).nullable().optional(),
    amenitiesOrFeaturesRequested: z.array(z.string().trim().max(120)).max(12).optional()
  }).optional(),
  sales: z.object({
    interestLevel: z.enum(LEAD_CLASSIFICATIONS).optional(),
    sentiment: z.enum(['Positive', 'Neutral', 'Skeptical', 'Concerned', 'Negative', 'Unavailable']).optional(),
    callOutcome: z.string().trim().max(160).nullable().optional(),
    objections: z.array(z.string().trim().max(220)).max(12).optional(),
    siteVisitRequested: z.boolean().optional(),
    preferredSiteVisitDateTime: z.string().trim().max(180).nullable().optional(),
    callbackRequested: z.boolean().optional(),
    preferredCallbackDateTime: z.string().trim().max(180).nullable().optional(),
    whatsappConsent: z.boolean().optional(),
    brochureRequested: z.boolean().optional(),
    humanExecutiveRequested: z.boolean().optional(),
    doNotCall: z.boolean().optional(),
    nextActions: z.array(z.string().trim().max(220)).max(12).optional(),
    pendingTeamActions: z.array(z.string().trim().max(220)).max(12).optional()
  }).optional()
});

export const n8nEventTriggerSchema = z.object({
  test_mode: z.boolean().optional().default(false),
  call_id: z.string().trim().max(140).optional(),
  interaction_id: z.string().trim().max(140).optional(),
  idempotency_key: z.string().trim().max(160).optional(),
  customer_name: z.string().trim().max(140).optional(),
  leadName: z.string().trim().max(140).optional(),
  project: z.string().trim().max(120).optional().default(''),
  classification: z.string().trim().max(40).optional(),
  interest_level: z.string().trim().max(40).optional(),
  doNotCall: z.boolean().optional(),
  do_not_call: z.boolean().optional(),
  whatsapp_consent: z.boolean().optional(),
  whatsappConsent: z.boolean().optional(),
  callback_requested: z.boolean().optional(),
  transfer_requested: z.boolean().optional(),
  transfer_status: z.string().trim().max(80).optional(),
  transfer_callback_required: z.boolean().optional(),
  requestedTime: z.string().trim().max(200).optional(),
  preferred_visit_time: z.string().trim().max(200).optional(),
  appointment_requested: z.boolean().optional(),
  qualification: z.record(z.string(), z.string().max(300)).optional(),
  site_visit_requested: z.boolean().optional(),
  site_visit_confirmed: z.literal(false).optional().default(false),
  campaignId: z.string().trim().max(120).optional(),
  outcome: z.string().trim().max(120).optional(),
  next_action: z.string().trim().max(500).optional(),
  nextAction: z.string().trim().max(500).optional()
}).passthrough();

export const n8nCallbackPayloadSchema = z.object({
  call_id: z.string().trim().min(1).max(160),
  event_id: z.string().trim().max(160).optional(),
  company_id: z.string().trim().max(120).optional(),
  interaction_id: z.string().trim().max(160).optional(),
  direction: z.enum(['inbound', 'outbound']).optional(),
  from_number: z.string().trim().max(50).nullable().optional(),
  to_number: z.string().trim().max(50).nullable().optional(),
  duration_seconds: z.coerce.number().min(0).max(86400).optional(),
  transcript: z.string().max(50000).nullable().optional(),
  customer_name: z.string().trim().max(150).nullable().optional(),
  customer_location: z.string().trim().max(180).nullable().optional(),
  preferred_location: z.string().trim().max(180).nullable().optional(),
  preferred_property_location: z.string().trim().max(180).nullable().optional(),
  intent: z.string().trim().max(60).nullable().optional(),
  purpose: z.string().trim().max(60).nullable().optional(),
  budget: z.string().trim().max(150).nullable().optional(),
  preferred_property: z.string().trim().max(200).nullable().optional(),
  interest_level: z.string().trim().max(40).nullable().optional(),
  sentiment: z.string().trim().max(40).nullable().optional(),
  appointment_requested: z.boolean().optional(),
  qualification: z.record(z.string(), z.string().max(300)).optional(),
  site_visit_requested: z.boolean().optional(),
  site_visit_confirmed: z.boolean().optional(),
  preferred_visit_time: z.string().trim().max(200).nullable().optional(),
  callback_requested: z.boolean().optional(),
  preferred_callback_time: z.string().trim().max(200).nullable().optional(),
  whatsapp_consent: z.boolean().optional(),
  human_followup_required: z.boolean().optional(),
  do_not_call: z.boolean().optional(),
  summary: z.string().trim().max(4000).nullable().optional(),
  next_action: z.string().trim().max(600).nullable().optional()
}).passthrough();

export const n8nServerConfigSchema = z.object({
  n8nApiUrl: z.string().trim().max(300).optional(),
  n8nApiKey: z.string().trim().max(2000).optional(),
  n8nWebhookUrl: z.string().trim().max(400).optional(),
  n8nWebhookTestUrl: z.string().trim().max(400).optional(),
  n8nFollowupWebhookUrl: z.string().trim().max(400).optional(),
  n8nSiteVisitWebhookUrl: z.string().trim().max(400).optional(),
  n8nCampaignWebhookUrl: z.string().trim().max(400).optional()
});


