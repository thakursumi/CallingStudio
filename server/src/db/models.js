// Legacy compatibility: field names such as propertyType/budget/siteVisit*/requiredPlotSize are kept in schemas so old records keep working;
// they are no longer collected or advertised for new work (see services/qualification.js).
import mongoose from 'mongoose';

const { Schema } = mongoose;

const UserSchema = new Schema({
  userId: { type: String, required: true, unique: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  name: { type: String, required: true, trim: true },
  role: { type: String, enum: ['admin', 'manager', 'agent'], default: 'admin' },
  platformRole: { type: String, enum: ['', 'master_admin', 'platform_support'], default: '' },
  status: { type: String, enum: ['active', 'invited', 'pending_verification', 'suspended'], default: 'active' },
  emailVerifiedAt: { type: String, default: '' },
  verificationHash: { type: String, default: undefined, select: false, index: { unique: true, sparse: true } },
  verificationExpiresAt: { type: String, default: '' },
  passwordResetHash: { type: String, default: undefined, select: false, index: { unique: true, sparse: true } },
  passwordResetExpiresAt: { type: String, default: '' },
  lastLoginAt: { type: String, default: '' },
  sessionVersion: { type: Number, default: 0 },
  invitationHash: { type: String, default: undefined, select: false, index: { unique: true, sparse: true } },
  invitationExpiresAt: { type: String, default: '' },
  // Stable company IDs this non-admin user may open. Missing is treated as the original workspace only.
  companyAccess: { type: [String], default: undefined },
  // Customer account memberships are independent of individual company access grants.
  accountIds: { type: [String], default: [] },
  defaultAccountId: { type: String, default: '' },
  accountRoles: { type: Schema.Types.Mixed, default: {} },
  defaultCompanyId: { type: String, default: '' },
  // Tenant-specific role assignments keyed by stable company id.
  companyRoles: { type: Schema.Types.Mixed, default: {} },
  // Per-user notification read state, partitioned by stable tenant id.
  notificationReadByCompany: { type: Schema.Types.Mixed, default: {} },
  passwordHash: { type: String, required: true }
}, { timestamps: true });

const AgentSchema = new Schema({
  agentId: { type: String, required: true, unique: true },
  name: { type: String, required: true, trim: true },
  business: { type: String, default: 'Your Company' },
  assistantName: { type: String, default: '' },
  role: { type: String, default: 'AI Voice Assistant' },
  languages: { type: [String], default: ['Hindi', 'English', 'Hinglish'] },
  primaryLanguage: { type: String, default: 'hi-IN' },
  ttsModel: { type: String, enum: ['bulbul:v3', 'bulbul:v4-flash', 'bulbul:v2'], default: 'bulbul:v4-flash' },
  voice: { type: String, default: 'simran_enhi_customer' },
  sarvamVoiceInternalId: { type: String, default: '01a0cf17-12bd-7de3-9df0-f607db604d52' },
  voicePace: { type: Number, default: 1.03, min: 0.5, max: 2.0 },
  voicePitch: { type: Number, default: 0, min: -0.75, max: 0.75 },
  voiceLoudness: { type: Number, default: 1.0, min: 0.3, max: 3.0 },
  interruptionEnabled: { type: Boolean, default: true },
  interruptionSensitivity: { type: String, enum: ['low', 'medium', 'high'], default: 'medium' },
  silenceDetectionMs: { type: Number, default: 850, min: 300, max: 2500 },
  minSpeechDurationMs: { type: Number, default: 180, min: 60, max: 1000 },
  silenceNudgeMessages: {
    type: [String],
    default: [
      'Ji, kya aap meri aawaz sun pa rahe hain?',
      'Aap aaram se bataiye, main sun rahi hoon — kya koi khaas sawaal hai?',
      'Lagta hai call par network break ho raha hai. Koi baat nahi, main Your Company se baad mein connect karva dungi. Namaste.'
    ]
  },
  inboundGreeting: { type: String, required: true },
  outboundGreeting: { type: String, required: true },
  systemPrompt: { type: String, required: true },
  objectives: { type: [String], default: [] },
  knowledgeNotes: { type: String, default: '' },
  maxDurationSeconds: { type: Number, default: 420 },
  silenceTimeoutSeconds: { type: Number, default: 12 },
  maxSilencePrompts: { type: Number, default: 2 },
  transferFallbackBehavior: { type: String, enum: ['schedule_callback', 'polite_close', 'warm_transfer_when_connected'], default: 'schedule_callback' },
  fallbackPhone: { type: String, default: '' },
  humanTransferConfig: { type: Schema.Types.Mixed, default: null },
  pronunciations: { type: Schema.Types.Mixed, default: null },
  active: { type: Boolean, default: true },
  isDefault: { type: Boolean, default: false }
}, { timestamps: true });

const KnowledgeItemSchema = new Schema({
  itemId: { type: String, required: true, unique: true },
  project: { type: String, default: '' },
  category: {
    type: String,
    enum: ['location', 'project_overview', 'amenities', 'pricing', 'availability', 'approvals', 'legal_documents', 'site_visits', 'process', 'faq', 'common_questions', 'company_overview', 'services', 'contact', 'policies', 'general'],
    default: 'faq'
  },
  title: { type: String, required: true },
  claim: { type: String, required: true },
  verificationStatus: { type: String, enum: ['verified', 'unverified', 'disputed', 'quarantined'], default: 'unverified' },
  quarantineReason: { type: String, default: '' },
  sourceReference: { type: String, default: '' },
  allowedToStateOnCall: { type: Boolean, default: false },
  approvedBy: { type: String, default: '' },
  approvedAt: { type: String, default: '' },
  notes: { type: String, default: '' }
}, { timestamps: true });

const LeadNoteSchema = new Schema({
  noteId: { type: String, required: true },
  text: { type: String, required: true },
  author: { type: String, default: 'Team' },
  createdAt: { type: String, required: true }
}, { _id: false });

const CustomerSchema = new Schema({
  customerId: { type: String, required: true, unique: true },
  normalizedPhone: { type: String, required: true, unique: true },
  phone: { type: String, default: '', trim: true },
  name: { type: String, default: 'Unknown Caller', trim: true },
  email: { type: String, default: '', trim: true },
  businessName: { type: String, default: '' },
  businessType: { type: String, default: '' },
  website: { type: String, default: '' },
  city: { type: String, default: '' },
  preferredLocation: { type: String, default: '' },
  preferredPropertyLocation: { type: String, default: '' },
  budget: { type: String, default: '' },
  budgetMin: { type: Number, default: null },
  budgetMax: { type: Number, default: null },
  budgetCurrency: { type: String, default: 'INR' },
  propertyInterest: { type: String, default: '' },
  requiredPlotSize: { type: String, default: '' },
  buyingPurpose: { type: String, default: '' },
  referralSource: { type: String, default: '' },
  referredBy: { type: String, default: '' },
  propertyReferenceId: { type: String, default: '' },
  existingOrNewCustomer: { type: String, enum: ['existing', 'new', 'unknown'], default: 'unknown' },
  preferredLanguage: { type: String, default: '' },
  brochureRequested: { type: Boolean, default: false },
  lastSummaryId: { type: String, default: '' },
  project: { type: String, default: '' },
  serviceInterests: { type: [String], default: [] },
  objections: { type: [String], default: [] },
  classification: {
    type: String,
    enum: ['HOT', 'WARM', 'COLD', 'NOT_INTERESTED', 'DO_NOT_CALL', 'NEEDS_HUMAN'],
    default: 'WARM'
  },
  leadId: { type: String, default: '', index: true },
  whatsappConsent: { type: Boolean, default: false },
  doNotCall: { type: Boolean, default: false },
  outboundOptOutId: { type: String, default: '' },
  outboundOptOutAt: { type: String, default: '' },
  totalCalls: { type: Number, default: 0 },
  lastCallAt: { type: String, default: '' },
  lastInteractionId: { type: String, default: '' },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

CustomerSchema.index({ updatedAt: -1 });

const LeadSchema = new Schema({
  // Company-specific qualification answers { fieldKey: value } (schema lives in the company profile).
  qualification: { type: Schema.Types.Mixed, default: () => ({}) },
  leadId: { type: String, required: true, unique: true },
  customerId: { type: String, default: '', index: true },
  normalizedPhone: { type: String, default: '', index: true },
  name: { type: String, required: true, trim: true },
  phone: { type: String, default: '', trim: true },
  email: { type: String, default: '', trim: true },
  businessName: { type: String, default: '' },
  businessType: { type: String, default: '' },
  website: { type: String, default: '' },
  city: { type: String, default: '' },
  preferredLocation: { type: String, default: '' },
  preferredPropertyLocation: { type: String, default: '' },
  propertyInterest: { type: String, default: '' },
  project: { type: String, default: '' },
  serviceInterests: { type: [String], default: [] },
  budget: { type: String, default: '' },
  budgetMin: { type: Number, default: null },
  budgetMax: { type: Number, default: null },
  budgetCurrency: { type: String, default: 'INR' },
  rateQuoted: { type: String, default: '' },
  rateUnit: { type: String, default: '' },
  rateSource: { type: String, default: '' },
  propertyType: { type: String, default: '' },
  requiredPlotSize: { type: String, default: '' },
  buyingPurpose: { type: String, default: '' },
  purchaseTimeline: { type: String, default: '' },
  referralSource: { type: String, default: '' },
  referredBy: { type: String, default: '' },
  propertyReferenceId: { type: String, default: '' },
  existingOrNewCustomer: { type: String, enum: ['existing', 'new', 'unknown'], default: 'unknown' },
  preferredLanguage: { type: String, default: '' },
  brochureRequested: { type: Boolean, default: false },
  humanExecutiveRequested: { type: Boolean, default: false },
  sentiment: { type: String, default: '' },
  callOutcome: { type: String, default: '' },
  nextActions: { type: [String], default: [] },
  pendingTeamActions: { type: [String], default: [] },
  summaryStatus: { type: String, default: '' },
  lastSummaryId: { type: String, default: '' },
  requirementSummary: { type: String, default: '' },
  objections: { type: [String], default: [] },
  leadSource: { type: String, default: 'inbound_call' },
  classification: {
    type: String,
    enum: ['HOT', 'WARM', 'COLD', 'NOT_INTERESTED', 'DO_NOT_CALL', 'NEEDS_HUMAN'],
    default: 'WARM'
  },
  callDirection: { type: String, enum: ['inbound', 'outbound', 'browser', 'manual'], default: 'inbound' },
  lastCallDurationSeconds: { type: Number, default: 0 },
  lastCallTranscript: { type: String, default: '' },
  lastInteractionId: { type: String, default: '' },
  followUpStatus: { type: String, enum: ['pending', 'scheduled', 'completed', 'cancelled', 'none'], default: 'pending' },
  callbackTime: { type: String, default: '' },
  siteVisitRequested: { type: Boolean, default: false },
  siteVisitConfirmed: { type: Boolean, default: false },
  preferredVisitTime: { type: String, default: '' },
  whatsappConsent: { type: Boolean, default: false },
  doNotCall: { type: Boolean, default: false },
  consentBasis: { type: String, default: 'pending_verification' },
  outboundOptOutId: { type: String, default: '' },
  outboundOptOutAt: { type: String, default: '' },
  assignedAgent: { type: String, default: 'Unassigned' },
  assignedAt: { type: String, default: '' },
  assignmentHistory: { type: [Schema.Types.Mixed], default: [] },
  salesStage: { type: String, default: '' },
  stageHistory: { type: [Schema.Types.Mixed], default: [] },
  tags: { type: [String], default: [] },
  financingRequirement: { type: String, default: '' },
  manuallyVerifiedFields: { type: [String], default: [] },
  mergedFromLeadIds: { type: [String], default: [] },
  campaignId: { type: String, default: '' },
  customFields: { type: Schema.Types.Mixed, default: () => ({}) },
  notes: { type: [LeadNoteSchema], default: [] },
  archived: { type: Boolean, default: false },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

LeadSchema.index({ project: 1, updatedAt: -1 });
LeadSchema.index({ classification: 1, updatedAt: -1 });
LeadSchema.index({ salesStage: 1, updatedAt: -1 });
LeadSchema.index({ assignedAgent: 1, updatedAt: -1 });
LeadSchema.index({ archived: 1, updatedAt: -1 });
LeadSchema.index({ callbackTime: 1 });

const CallTurnSchema = new Schema({
  speaker: { type: String, enum: ['user', 'assistant', 'system'], required: true },
  text: { type: String, required: true },
  timestamp: { type: String, required: true },
  latencyMs: { type: Number, default: null },
  language: { type: String, default: '' }
}, { _id: false });

const CallRecordSchema = new Schema({
  callId: { type: String, required: true, unique: true },
  companyId: { type: String, default: '', index: true },
  customerAccountId: { type: String, default: '', index: true },
  interactionId: { type: String, unique: true, sparse: true },
  attemptId: { type: String, unique: true, sparse: true },
  connectionId: { type: String, default: '' },
  customerId: { type: String, default: '', index: true },
  leadId: { type: String, default: '' },
  campaignId: { type: String, default: '', index: true },
  followUpId: { type: String, default: '', index: true },
  agentId: { type: String, default: '' },
  agentName: { type: String, default: 'AI Voice Agent' },
  direction: { type: String, enum: ['inbound', 'outbound'], default: 'inbound' },
  channel: {
    type: String,
    enum: ['browser_mic', 'browser_text', 'telephony_sip', 'imported_transcript', 'samvaad_inbound', 'samvaad_outbound'],
    default: 'browser_mic'
  },
  status: {
    type: String,
    enum: [
      'queued', 'initiated', 'ringing', 'connected', 'answered', 'in_progress', 'active',
      'no_answer', 'busy', 'declined', 'rejected', 'unreachable', 'disconnected',
      'completed', 'failed', 'missed', 'dropped', 'cancelled'
    ],
    default: 'completed'
  },
  providerStatus: { type: String, default: '' },
  connectivityStatus: { type: String, default: '' },
  endedBy: { type: String, default: '' },
  providerEndReason: { type: String, default: '' },
  lastSyncedAt: { type: String, default: '' },
  source: { type: String, default: 'studio' },
  appId: { type: String, default: '' },
  appVersion: { type: String, default: '' },
  scriptId: { type: String, default: '' },
  scriptName: { type: String, default: '' },
  scriptVersionId: { type: String, default: '' },
  deploymentId: { type: String, default: '' },
  userPhoneNumber: { type: String, default: '' },
  agentPhoneNumber: { type: String, default: '' },
  normalizedPhone: { type: String, default: '', index: true },
  startedAt: { type: String, required: true },
  answeredAt: { type: String, default: '' },
  connectedAt: { type: String, default: '' },
  endedAt: { type: String, default: '' },
  webhookReceivedAt: { type: String, default: '' },
  durationSeconds: { type: Number, default: 0 },
  transcriptId: { type: String, default: '' },
  recordingId: { type: String, default: '' },
  transcriptTurns: { type: [CallTurnSchema], default: [] },
  transcriptText: { type: String, default: '' },
  aiSummary: { type: String, default: '' },
  summaryId: { type: String, default: '' },
  summaryStatus: { type: String, default: '' },
  transcriptStatus: { type: String, default: '' },
  sentiment: { type: String, default: '' },
  callOutcome: { type: String, default: '' },
  brochureRequested: { type: Boolean, default: false },
  humanExecutiveRequested: { type: Boolean, default: false },
  objections: { type: [String], default: [] },
  analysis: { type: Schema.Types.Mixed, default: null },
  finalAgentVariables: { type: Schema.Types.Mixed, default: null },
  outputAgentVariables: { type: Schema.Types.Mixed, default: null },
  channelInfo: { type: Schema.Types.Mixed, default: null },
  interestClassification: {
    type: String,
    enum: ['HOT', 'WARM', 'COLD', 'NOT_INTERESTED', 'DO_NOT_CALL', 'NEEDS_HUMAN', 'UNKNOWN'],
    default: 'UNKNOWN'
  },
  recordingReference: { type: String, default: '' },
  recordingConsent: { type: Boolean, default: false },
  failureReason: { type: String, default: '' },
  estimatedUsageCostUsd: { type: Number, default: 0 },
  avgResponseLatencyMs: { type: Number, default: 0 },
  n8nDispatched: { type: Boolean, default: false },
  n8nExecutionStatus: { type: String, default: 'not_sent' },
  transferId: { type: String, default: '', index: true },
  transferRequested: { type: Boolean, default: false, index: true },
  transferTriggerReason: { type: String, default: '' },
  transferDestination: { type: String, default: '' },
  transferStatus: { type: String, default: '' },
  providerEndReason: { type: String, default: '' },
  forwardedInteractionId: { type: String, default: '' },
  forwardedRecordingAvailable: { type: Boolean, default: false },
  callbackRequired: { type: Boolean, default: false },
  callbackStatus: { type: String, default: '' },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

CallRecordSchema.index({ startedAt: -1 });
CallRecordSchema.index({ direction: 1, startedAt: -1 });
CallRecordSchema.index({ channel: 1, startedAt: -1 });
CallRecordSchema.index({ campaignId: 1, startedAt: -1 });
CallRecordSchema.index({ status: 1, startedAt: -1 });
CallRecordSchema.index({ interestClassification: 1, startedAt: -1 });

const CallTransferSchema = new Schema({
  transferId: { type: String, required: true, unique: true },
  idempotencyKey: { type: String, unique: true, sparse: true },
  callId: { type: String, required: true, index: true },
  interactionId: { type: String, default: '', index: true },
  forwardedInteractionId: { type: String, default: '', index: true },
  attemptId: { type: String, default: '' },
  forwardedAttemptId: { type: String, default: '' },
  customerId: { type: String, default: '', index: true },
  customerName: { type: String, default: '' },
  customerPhone: { type: String, default: '' },
  leadId: { type: String, default: '', index: true },
  agentId: { type: String, default: 'agent-default' },
  agentName: { type: String, default: 'AI Voice Agent' },
  callDirection: { type: String, enum: ['inbound', 'outbound'], default: 'inbound' },
  transferRequested: { type: Boolean, default: true },
  transferTriggerReason: { type: String, default: '' },
  transferDestination: { type: String, default: '' },
  executiveName: { type: String, default: 'Senior Sales Executive' },
  transferStatus: {
    type: String,
    enum: [
      'requested',
      'transfer_attempted',
      'connected_to_executive',
      'no_answer',
      'failed',
      'callback_required',
      'status_not_confirmed'
    ],
    default: 'status_not_confirmed',
    index: true
  },
  providerEndReason: { type: String, default: '' },
  providerStatus: { type: String, default: '' },
  transferAttemptedAt: { type: String, default: '' },
  transferConnectedAt: { type: String, default: '' },
  transferEndedAt: { type: String, default: '' },
  failureReason: { type: String, default: '' },
  callbackRequired: { type: Boolean, default: true, index: true },
  callbackStatus: {
    type: String,
    enum: ['none', 'pending', 'scheduled', 'completed'],
    default: 'pending',
    index: true
  },
  providerReference: { type: String, default: '' },
  forwardedRecordingUrl: { type: String, default: '' },
  forwardedRecordingPath: { type: String, default: '' },
  forwardedRecordingStatus: { type: String, default: 'unavailable' },
  n8nNotified: { type: Boolean, default: false },
  n8nExecutionStatus: { type: String, default: 'not_sent' },
  notes: { type: String, default: '' },
  source: { type: String, default: 'samvaad_webhook' },
  metadata: { type: Schema.Types.Mixed, default: null },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

const TranscriptSchema = new Schema({
  transcriptId: { type: String, required: true, unique: true },
  callId: { type: String, required: true, index: true },
  interactionId: { type: String, unique: true, sparse: true },
  customerId: { type: String, default: '', index: true },
  source: { type: String, default: 'samvaad_webhook' },
  language: { type: String, default: 'hi-IN' },
  turns: { type: [Schema.Types.Mixed], default: [] },
  fullText: { type: String, default: '' },
  rawPayload: { type: Schema.Types.Mixed, default: null },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

const RecordingSchema = new Schema({
  recordingId: { type: String, required: true, unique: true },
  callId: { type: String, required: true, index: true },
  interactionId: { type: String, unique: true, sparse: true },
  customerId: { type: String, default: '', index: true },
  source: { type: String, default: 'sarvam_analytics' },
  storagePath: { type: String, default: '' },
  mimeType: { type: String, default: 'audio/wav' },
  sizeBytes: { type: Number, default: 0 },
  durationSeconds: { type: Number, default: 0 },
  consentGranted: { type: Boolean, default: false },
  consentBasis: { type: String, default: 'pending_verification' },
  status: { type: String, enum: ['stored', 'blocked_no_consent', 'unavailable', 'error'], default: 'unavailable' },
  lastError: { type: String, default: '' },
  fetchedAt: { type: String, default: '' },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

RecordingSchema.index({ status: 1, createdAt: -1 });

const AppointmentSchema = new Schema({
  appointmentId: { type: String, required: true, unique: true },
  customerId: { type: String, default: '', index: true },
  leadId: { type: String, default: '' },
  leadName: { type: String, required: true },
  leadPhone: { type: String, default: '' },
  project: { type: String, default: '' },
  appointmentType: { type: String, default: '' },
  subject: { type: String, default: '' },
  requestedTime: { type: String, default: '' },
  requestedDateIso: { type: String, default: '' },
  requestedLocalTime: { type: String, default: '' },
  confirmedTime: { type: String, default: '' },
  confirmedDateIso: { type: String, default: '' },
  confirmedTimeSlot: { type: String, default: '' },
  timezone: { type: String, default: 'Asia/Kolkata' },
  durationMinutes: { type: Number, default: 30 },
  meetingMode: { type: String, enum: ['phone', 'video', 'in_person'], default: 'phone' },
  meetingLocation: { type: String, default: '' },
  meetingLink: { type: String, default: '' },
  resolvedDateIso: { type: String, default: '' },
  dateNeedsConfirmation: { type: Boolean, default: false },
  status: {
    type: String,
    enum: ['requested', 'pending_verification', 'needs_confirmation', 'confirmed', 'rescheduled', 'completed', 'cancelled'],
    default: 'requested'
  },
  siteVisitConfirmed: { type: Boolean, default: false },
  notificationSent: { type: Boolean, default: false },
  notificationChannel: { type: String, default: '' },
  confirmedBy: { type: String, default: '' },
  confirmedAt: { type: String, default: '' },
  sourceCallId: { type: String, default: '' },
  sourceInteractionId: { type: String, default: '' },
  assignedTo: { type: String, default: 'Sales Coordinator' },
  notes: { type: String, default: '' },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

AppointmentSchema.index({ leadId: 1, createdAt: -1 });
AppointmentSchema.index({ status: 1, confirmedDateIso: 1 });

const AgentMemorySchema = new Schema({
  memoryId: { type: String, required: true, unique: true },
  customerId: { type: String, required: true, unique: true },
  normalizedPhone: { type: String, required: true, index: true },
  customerName: { type: String, default: '' },
  previousSummary: { type: String, default: '' },
  budget: { type: String, default: '' },
  propertyPreference: { type: String, default: '' },
  preferredLocation: { type: String, default: '' },
  objections: { type: [String], default: [] },
  previousRequests: { type: [String], default: [] },
  followUpHistory: { type: [Schema.Types.Mixed], default: [] },
  interactionCount: { type: Number, default: 0 },
  lastInteractionId: { type: String, default: '' },
  lastInteractionAt: { type: String, default: '' },
  reviewedByHuman: { type: Boolean, default: false },
  doNotCall: { type: Boolean, default: false },
  outboundOptOutId: { type: String, default: '' },
  outboundOptOutAt: { type: String, default: '' }
}, { timestamps: true });

const OutboundPermissionDecisionSchema = new Schema({
  decisionId: { type: String, required: true },
  action: { type: String, enum: ['confirmed', 'renewed', 'revoked'], required: true },
  recordedAt: { type: String, required: true },
  recordedBy: { type: String, required: true },
  purpose: { type: String, required: true },
  source: { type: String, required: true },
  reference: { type: String, required: true },
  occurredAt: { type: String, required: true },
  reviewedRestrictions: { type: [String], default: [] }
}, { _id: false });

const OutboundPermissionSchema = new Schema({
  normalizedPhone: { type: String, required: true, unique: true },
  latestDecisionId: { type: String, required: true },
  history: { type: [OutboundPermissionDecisionSchema], default: [] }
}, { timestamps: true });

const CallEventSchema = new Schema({
  eventId: { type: String, required: true, unique: true },
  callId: { type: String, default: '', index: true },
  interactionId: { type: String, default: '', index: true },
  attemptId: { type: String, default: '', index: true },
  customerId: { type: String, default: '', index: true },
  eventType: { type: String, required: true },
  source: { type: String, default: 'samvaad' },
  payloadHash: { type: String, default: '' },
  status: { type: String, enum: ['processed', 'duplicate_ignored', 'retry_pending', 'failed', 'skipped'], default: 'processed' },
  retryCount: { type: Number, default: 0 },
  nextRetryAt: { type: String, default: '' },
  lastError: { type: String, default: '' },
  metadata: { type: Schema.Types.Mixed, default: null }
}, { timestamps: true });

CallEventSchema.index({ status: 1, eventType: 1, updatedAt: -1 });
CallEventSchema.index({ createdAt: -1 });

const CampaignSchema = new Schema({
  campaignId: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  purpose: { type: String, default: '' },
  objective: { type: String, default: '' },
  serviceName: { type: String, default: '' },
  templateId: { type: String, default: '' },
  language: { type: String, default: 'hi-IN' },
  agentId: { type: String, required: true },
  agentName: { type: String, default: '' },
  scriptVersionId: { type: String, default: '' },
  status: { type: String, enum: ['draft', 'scheduled', 'running', 'paused', 'completed', 'failed', 'cancelled'], default: 'draft' },
  callingHoursStart: { type: String, default: '09:30' },
  callingHoursEnd: { type: String, default: '19:00' },
  timezone: { type: String, default: 'Asia/Kolkata' },
  maxConcurrentCalls: { type: Number, default: 2, min: 1, max: 10 },
  maxRetries: { type: Number, default: 2, min: 0, max: 5 },
  retryDelayMinutes: { type: Number, default: 30 },
  requireExplicitConsent: { type: Boolean, default: true },
  respectDnd: { type: Boolean, default: true },
  dltTemplateId: { type: String, default: '' },
  leadIds: { type: [String], default: [] },
  stats: { type: Schema.Types.Mixed, default: () => ({ total: 0, queued: 0, completed: 0, failed: 0, hotLeads: 0, dncSkipped: 0 }) },
  scheduledAt: { type: String, default: '' },
  lastDialAt: { type: String, default: '' },
  workerLeaseId: { type: String, default: '' },
  workerLeaseUntil: { type: String, default: '' },
  isArchived: { type: Boolean, default: false },
  archivedAt: { type: String, default: '' },
  archiveReason: { type: String, default: '' },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

const CampaignQueueItemSchema = new Schema({
  itemId: { type: String, required: true, unique: true },
  campaignId: { type: String, required: true, index: true },
  leadId: { type: String, required: true },
  leadName: { type: String, default: '' },
  leadPhone: { type: String, default: '' },
  status: {
    type: String,
    enum: ['queued', 'in_progress', 'blocked_dnc', 'blocked_no_consent', 'blocked_invalid_phone', 'blocked_no_telephony', 'blocked_missing_contact', 'completed', 'failed', 'cancelled'],
    default: 'queued'
  },
  attempts: { type: Number, default: 0 },
  lastAttemptAt: { type: String, default: '' },
  nextAttemptAt: { type: String, default: '' },
  callId: { type: String, default: '' },
  attemptId: { type: String, default: '' },
  callOutcome: { type: String, default: '' },
  errorReason: { type: String, default: '' }
}, { timestamps: true });

const PlatformSettingsSchema = new Schema({
  key: { type: String, required: true, unique: true, default: 'default' },
  retentionDays: { type: Number, default: 90 },
  recordingEnabledByDefault: { type: Boolean, default: false },
  requireExplicitRecordingConsent: { type: Boolean, default: true },
  defaultN8nMode: { type: String, enum: ['production', 'test'], default: 'production' },
  businessProfile: { type: Schema.Types.Mixed, default: () => ({ companyName: 'Your Company', defaultProject: '', supportPhone: '' }) },
  callingHours: { type: Schema.Types.Mixed, default: () => ({ start: '09:30', end: '19:00', timezone: 'Asia/Kolkata' }) },
  automationPreferences: { type: Schema.Types.Mixed, default: () => ({ callAnalysisEnabled: true, followupEnabled: true, siteVisitEnabled: true /* legacy key: appointment alerts */, campaignAnalyticsEnabled: true }) },
  notificationPreferences: { type: Schema.Types.Mixed, default: () => ({ followupsAlerts: true, siteVisitAlerts: true, failedCallAlerts: true }) },
  telephonyConfig: { type: Schema.Types.Mixed, default: () => ({}) },
  sarvamVoiceStatus: { type: Schema.Types.Mixed, default: () => ({}) },
  sarvamModelStatus: { type: Schema.Types.Mixed, default: () => ({}) },
  sarvamMcpAuth: { type: Schema.Types.Mixed, default: () => ({}) },
  n8nStatus: { type: Schema.Types.Mixed, default: () => ({}) },
  companies: { type: Schema.Types.Mixed, default: () => [] },
  defaultCompany: { type: Schema.Types.Mixed, default: () => ({}) },
  legacyArchiveMigrations: { type: Schema.Types.Mixed, default: () => ({}) },
  tenantMaintenance: { type: Schema.Types.Mixed, default: () => ({}) },
  liveCompanyId: { type: String, default: '' },
  sarvamScriptOwnerCompanyId: { type: String, default: '' },
  privacyNotice: { type: String, default: '' }
}, { timestamps: true });

const ActivityLogSchema = new Schema({
  activityId: { type: String, required: true, unique: true },
  type: { type: String, required: true },
  title: { type: String, required: true },
  detail: { type: String, default: '' },
  entityId: { type: String, default: '' },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

ActivityLogSchema.index({ createdAt: -1 });

const PlatformAuditLogSchema = new Schema({
  auditId: { type: String, required: true, unique: true },
  sequence: { type: Number, required: true, unique: true },
  timestamp: { type: String, required: true, index: true },
  actorId: { type: String, required: true },
  actorEmail: { type: String, default: '' },
  actorRole: { type: String, required: true },
  companyId: { type: String, default: '' },
  action: { type: String, required: true, index: true },
  resource: { type: String, default: '' },
  result: { type: String, default: 'success' },
  requestId: { type: String, default: '' },
  changes: { type: Schema.Types.Mixed, default: null },
  previousHash: { type: String, default: '' },
  entryHash: { type: String, required: true }
}, { timestamps: false, versionKey: false });

const PlatformRecordSchema = new Schema({
  kind: { type: String, required: true },
  recordId: { type: String, required: true },
  companyId: { type: String, default: '' },
  revision: { type: Number, required: true, min: 1 },
  value: { type: Schema.Types.Mixed, required: true }
}, { timestamps: true });
PlatformRecordSchema.index({ kind: 1, recordId: 1 }, { unique: true });
PlatformRecordSchema.index({ kind: 1, companyId: 1, createdAt: -1 });

const PromptProposalSchema = new Schema({
  proposalId: { type: String, required: true, unique: true },
  callId: { type: String, required: true, index: true },
  interactionId: { type: String, default: '', index: true },
  agentId: { type: String, default: 'agent-default' },
  agentName: { type: String, default: 'AI Voice Agent' },
  targetVersion: { type: String, default: 'v3-draft' },
  customerIntent: { type: String, default: '' },
  objections: { type: [String], default: [] },
  unansweredQuestions: { type: [String], default: [] },
  qualityIssues: { type: [String], default: [] },
  improvementSummary: { type: String, required: true },
  suggestedPromptDelta: { type: String, default: '' },
  suggestedSalesStrategy: { type: String, default: '' },
  source: { type: String, default: 'sarvam_105b_review' },
  status: {
    type: String,
    enum: ['pending_review', 'approved_for_next_version', 'rejected', 'applied_to_local_draft'],
    default: 'pending_review'
  },
  reviewedBy: { type: String, default: '' },
  reviewedAt: { type: String, default: '' },
  reviewNotes: { type: String, default: '' },
  appliedToAgentId: { type: String, default: '' },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

const ScriptFaqSchema = new Schema({
  question: { type: String, required: true },
  answer: { type: String, default: '' },
  verificationStatus: { type: String, enum: ['verified', 'unverified', 'disputed'], default: 'unverified' }
}, { _id: false });

const CandidateClaimSchema = new Schema({
  title: { type: String, required: true },
  category: {
    type: String,
    enum: ['location', 'project_overview', 'amenities', 'pricing', 'availability', 'approvals', 'legal_documents', 'site_visits', 'process', 'faq', 'common_questions'],
    default: 'faq'
  },
  claim: { type: String, required: true },
  verificationStatus: { type: String, enum: ['unverified', 'disputed', 'verified', 'quarantined'], default: 'unverified' },
  quarantineReason: { type: String, default: '' },
  allowedToStateOnCall: { type: Boolean, default: false },
  notes: { type: String, default: '' }
}, { _id: false });

const AgentScriptVersionSchema = new Schema({
  versionId: { type: String, required: true, unique: true },
  agentId: { type: String, required: true, index: true },
  versionNumber: { type: Number, required: true, index: true },
  revision: { type: Number, default: 1 },
  label: { type: String, required: true },
  sarvamAppId: { type: String, default: '' },
  sarvamAppVersion: { type: Number, default: null },
  sarvamDeploymentId: { type: String, default: '' },
  contentChecksum: { type: String, default: '' },
  syncedPromptSha: { type: String, default: '' },
  remoteDraftVersion: { type: Number, default: null },
  latestCommittedVersion: { type: Number, default: null },
  actualLiveDeploymentVersion: { type: Number, default: null },
  lastPublishResult: { type: Schema.Types.Mixed, default: null },
  sarvamWorkspaceVerification: { type: Schema.Types.Mixed, default: null },
  approvedPropertyFacts: { type: [Schema.Types.Mixed], default: [] },
  lifecycleStatus: {
    type: String,
    enum: ['local_draft', 'synced_draft', 'committed', 'tested', 'live', 'archived'],
    default: 'local_draft',
    index: true
  },
  retiredIdentityArchivedAt: { type: String, default: '' },
  retiredIdentityArchiveReason: { type: String, default: '' },
  sourceImport: {
    filename: { type: String, default: '' },
    fileType: { type: String, default: '' },
    rawText: { type: String, default: '' },
    importedAt: { type: String, default: '' },
    parserUsed: { type: String, default: '' },
    byteSize: { type: Number, default: 0 },
    source: { type: String, default: '' },
    sarvamAppVersion: { type: Number, default: null },
    sarvamPromptSha: { type: String, default: '' }
  },
  extractedSections: {
    inboundGreeting: { type: String, default: '' },
    outboundGreeting: { type: String, default: '' },
    salesPitch: { type: String, default: '' },
    discoveryQuestions: { type: [String], default: [] },
    objectionHandling: { type: [String], default: [] },
    faqs: { type: [ScriptFaqSchema], default: [] },
    handoffConditions: { type: [String], default: [] },
    closing: { type: String, default: '' },
    candidateClaims: { type: [CandidateClaimSchema], default: [] }
  },
  editedConfig: {
    name: { type: String, default: '' },
    assistantName: { type: String, default: '' },
    business: { type: String, default: '' },
    role: { type: String, default: '' },
    primaryLanguage: { type: String, default: 'hi-IN' },
    ttsModel: { type: String, default: 'bulbul:v4-flash' },
    voice: { type: String, default: 'simran_enhi_customer' },
    sarvamVoiceInternalId: { type: String, default: '01a0cf17-12bd-7de3-9df0-f607db604d52' },
    voicePace: { type: Number, default: 1.03 },
    voicePitch: { type: Number, default: 0 },
    voiceLoudness: { type: Number, default: 1.0 },
    interruptionEnabled: { type: Boolean, default: true },
    interruptionSensitivity: { type: String, default: 'medium' },
    silenceDetectionMs: { type: Number, default: 850 },
    minSpeechDurationMs: { type: Number, default: 180 },
    silenceNudgeMessages: { type: [String], default: [] },
    inboundGreeting: { type: String, default: '' },
    outboundGreeting: { type: String, default: '' },
    inboundScript: { type: String, default: '' },
    outboundScript: { type: String, default: '' },
    commonInstructions: { type: String, default: '' },
    systemPrompt: { type: String, default: '' },
    promptMode: { type: String, default: 'structured' },
    conversationRules: { type: [String], default: [] },
    pronunciationInstructions: { type: String, default: '' },
    objectives: { type: [String], default: [] },
    knowledgeNotes: { type: String, default: '' },
    propertyInfo: { type: Schema.Types.Mixed, default: null },
    salesPitch: { type: String, default: '' },
    discoveryQuestions: { type: [String], default: [] },
    objectionHandling: { type: [String], default: [] },
    faqs: { type: [ScriptFaqSchema], default: [] },
    handoffConditions: { type: [String], default: [] },
    closing: { type: String, default: '' },
    onStartToolEnabled: { type: Boolean, default: true },
    onEndWebhookEnabled: { type: Boolean, default: true },
    humanTransferConfig: { type: Schema.Types.Mixed, default: null },
    pronunciations: { type: Schema.Types.Mixed, default: null },
    sarvamVariables: { type: [Schema.Types.Mixed], default: undefined },
    sarvamTools: { type: [Schema.Types.Mixed], default: undefined },
    sarvamKnowledgeBases: { type: [Schema.Types.Mixed], default: undefined },
    sarvamVoicemailConfig: { type: Schema.Types.Mixed, default: null },
    sarvamPromptSha: { type: String, default: '' },
    sarvamSourceVersion: { type: Number, default: null },
    sarvamOutboundGreetingMode: { type: String, default: '' }
  },
  linkedProposalIds: { type: [String], default: [] },
  testReport: {
    passed: { type: Boolean, default: false },
    total: { type: Number, default: 0 },
    passedCount: { type: Number, default: 0 },
    failedCount: { type: Number, default: 0 },
    blockedCount: { type: Number, default: 0 },
    executedCount: { type: Number, default: 0 },
    providerRequestCount: { type: Number, default: 0 },
    providerBlocked: { type: Boolean, default: false },
    providerFailureCategory: { type: String, default: '' },
    providerFailureHttpStatus: { type: Number, default: 0 },
    fixtureOnly: { type: Boolean, default: false },
    testedRevision: { type: Number, default: null },
    runAt: { type: String, default: '' },
    mode: { type: String, default: '' },
    testedSarvamAppVersion: { type: Number, default: null },
    sarvamEvalSuiteId: { type: String, default: '' },
    sarvamEvalRunId: { type: String, default: '' },
    sarvamEvalStatus: { type: Schema.Types.Mixed, default: null },
    sarvamEvalApprovedBy: { type: String, default: '' },
    sarvamEvalApprovedAt: { type: String, default: '' },
    results: { type: [Schema.Types.Mixed], default: [] }
  },
  sarvamSyncMeta: {
    syncedAt: { type: String, default: '' },
    committedAt: { type: String, default: '' },
    verifiedCommittedOnSarvam: { type: Boolean, default: false },
    committedVersions: { type: [Schema.Types.Mixed], default: [] },
    outboundVariableNames: { type: [String], default: undefined },
    deployedAt: { type: String, default: '' },
    rolledBackAt: { type: String, default: '' },
    channel: { type: String, default: '' },
    authStatus: { type: String, default: '' },
    lastError: { type: String, default: '' },
    remoteDraftVersion: { type: Number, default: null },
    latestCommittedVersion: { type: Number, default: null },
    actualLiveDeploymentVersion: { type: Number, default: null },
    syncedPromptSha: { type: String, default: '' },
    lastPublishResult: { type: Schema.Types.Mixed, default: null },
    authoringBundle: { type: Schema.Types.Mixed, default: null },
    draftVerification: { type: Schema.Types.Mixed, default: null },
    preservedSummary: { type: Schema.Types.Mixed, default: null }
  },
  createdBy: { type: String, default: 'System' },
  approvedBy: { type: String, default: '' },
  approvedAt: { type: String, default: '' },
  commitNotes: { type: String, default: '' },
  rollbackFromVersionId: { type: String, default: '' }
}, { timestamps: true });

const ScriptAuditLogSchema = new Schema({
  auditId: { type: String, required: true, unique: true },
  agentId: { type: String, required: true, index: true },
  versionId: { type: String, default: '', index: true },
  action: { type: String, required: true, index: true },
  editor: { type: String, default: 'System' },
  editorEmail: { type: String, default: '' },
  editorRole: { type: String, default: '' },
  previousVersion: { type: Schema.Types.Mixed, default: null },
  newVersion: { type: Schema.Types.Mixed, default: null },
  timestamp: { type: String, required: true, index: true },
  changes: { type: Schema.Types.Mixed, default: null },
  sarvamResponse: { type: Schema.Types.Mixed, default: null },
  deploymentVerificationResult: { type: Schema.Types.Mixed, default: null }
}, { timestamps: true });

const CallSummaryCorrectionSchema = new Schema({
  correctionId: { type: String, required: true },
  editedBy: { type: String, default: 'Administrator' },
  editedByUserId: { type: String, default: '' },
  editedByRole: { type: String, default: 'admin' },
  editedAt: { type: String, required: true },
  reason: { type: String, default: '' },
  changedFields: { type: [Schema.Types.Mixed], default: [] }
}, { _id: false });

const CallSummarySchema = new Schema({
  qualification: { type: Schema.Types.Mixed, default: () => ({}) },
  summaryId: { type: String, required: true, unique: true },
  callId: { type: String, required: true, unique: true, index: true },
  interactionId: { type: String, default: '', index: true },
  customerId: { type: String, default: '', index: true },
  leadId: { type: String, default: '', index: true },
  transcript: { type: String, default: '' },
  transcriptTurns: { type: [Schema.Types.Mixed], default: [] },
  transcriptStatus: {
    type: String,
    enum: ['available', 'partial', 'pending_transcript', 'unavailable'],
    default: 'unavailable'
  },
  summaryText: { type: String, default: '' },
  originalAiOutput: { type: Schema.Types.Mixed, default: null },
  structuredLeadData: { type: Schema.Types.Mixed, default: null },
  correctionHistory: { type: [CallSummaryCorrectionSchema], default: [] },
  adminEdited: { type: Boolean, default: false },
  interestLevel: {
    type: String,
    enum: ['HOT', 'WARM', 'COLD', 'NOT_INTERESTED', 'DO_NOT_CALL', 'NEEDS_HUMAN', 'UNKNOWN'],
    default: 'UNKNOWN'
  },
  sentiment: {
    type: String,
    enum: ['Positive', 'Neutral', 'Skeptical', 'Concerned', 'Negative', 'Unavailable'],
    default: 'Unavailable'
  },
  callOutcome: { type: String, default: '' },
  objections: { type: [String], default: [] },
  questionsAsked: { type: [String], default: [] },
  nextActions: { type: [String], default: [] },
  pendingTeamActions: { type: [String], default: [] },
  analysisStatus: {
    type: String,
    enum: ['Pending Transcript', 'Processing', 'Summary Ready', 'Analysis Failed', 'Transcript Unavailable'],
    default: 'Pending Transcript'
  },
  analysisSource: { type: String, default: '' },
  modelVersion: { type: String, default: '' },
  lastError: { type: String, default: '' },
  retryCount: { type: Number, default: 0 },
  analyzedAt: { type: String, default: '' },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

const CallScriptSchema = new Schema({
  scriptId: { type: String, required: true, unique: true },
  agentId: { type: String, required: true, index: true },
  name: { type: String, required: true, trim: true },
  companyName: { type: String, default: 'Your Company' },
  project: { type: String, default: '' },
  callDirection: { type: String, enum: ['inbound', 'outbound', 'both'], default: 'both' },
  assistantName: { type: String, default: '' },
  inboundGreeting: { type: String, default: '' },
  outboundGreeting: { type: String, default: '' },
  inboundScript: { type: String, default: '' },
  outboundScript: { type: String, default: '' },
  commonInstructions: { type: String, default: '' },
  systemPrompt: { type: String, default: '' },
  propertyInfo: { type: Schema.Types.Mixed, default: () => ({}) },
  faqs: { type: [ScriptFaqSchema], default: [] },
  voice: { type: String, default: 'simran_enhi_customer' },
  ttsModel: { type: String, default: 'bulbul:v4-flash' },
  primaryLanguage: { type: String, default: 'hi-IN' },
  voicePace: { type: Number, default: 1.03 },
  pronunciations: { type: Schema.Types.Mixed, default: null },
  status: { type: String, enum: ['active', 'archived'], default: 'active', index: true },
  isDefault: { type: Boolean, default: false },
  draftVersion: { type: Number, default: 1 },
  publishedVersion: { type: Number, default: null },
  linkedVersionId: { type: String, default: '' },
  notes: { type: String, default: '' },
  createdBy: { type: String, default: 'System' },
  updatedBy: { type: String, default: 'System' }
}, { timestamps: true });

const FollowUpNoteSchema = new Schema({
  noteId: { type: String, required: true },
  text: { type: String, required: true },
  author: { type: String, default: 'Team' },
  createdAt: { type: String, required: true }
}, { _id: false });

const FollowUpSchema = new Schema({
  followUpId: { type: String, required: true, unique: true },
  idempotencyKey: { type: String, unique: true, sparse: true },
  leadId: { type: String, default: '', index: true },
  customerId: { type: String, default: '', index: true },
  callId: { type: String, default: '', index: true },
  interactionId: { type: String, default: '' },
  transferId: { type: String, default: '', index: true },
  transferIds: { type: [String], default: [] },
  appointmentId: { type: String, default: '' },
  campaignId: { type: String, default: '' },
  customerName: { type: String, default: 'Customer', trim: true },
  phone: { type: String, default: '', trim: true },
  normalizedPhone: { type: String, default: '', index: true },
  project: { type: String, default: '', trim: true },
  serviceInterest: { type: String, default: '', trim: true },
  category: { type: String, default: '', trim: true },
  reason: { type: String, default: '', trim: true },
  originalCustomerStatement: { type: String, default: '' },
  status: {
    type: String,
    enum: ['pending', 'scheduled', 'in_progress', 'completed', 'cancelled'],
    default: 'pending',
    index: true
  },
  followUpType: {
    type: String,
    enum: [
      'customer_callback',
      'senior_executive_callback',
      'pricing_discussion',
      'property_information',
      'site_visit_confirmation',
      'site_visit_followup',
      'customer_objection',
      'missed_call_followup',
      'general_followup'
    ],
    default: 'customer_callback',
    index: true
  },
  priority: {
    type: String,
    enum: ['high', 'normal', 'low'],
    default: 'normal',
    index: true
  },
  priorityManualOverride: { type: Boolean, default: false },
  priorityReason: { type: String, default: '' },
  source: {
    type: String,
    enum: ['ai_generated', 'manual', 'human_transfer', 'imported', 'campaign'],
    default: 'manual',
    index: true
  },
  method: {
    type: String,
    enum: ['human_executive_callback', 'ai_callback'],
    default: 'human_executive_callback'
  },
  scheduledDateIso: { type: String, default: '', index: true },
  scheduledTime: { type: String, default: '' },
  preferredTimeWindow: { type: String, default: '' },
  scheduledAtIso: { type: String, default: '' },
  timeConfirmed: { type: Boolean, default: false },
  dateNeedsReview: { type: Boolean, default: false },
  dateReviewReason: { type: String, default: '' },
  assignedExecutive: { type: String, default: 'Unassigned', index: true },
  requestedExecutive: { type: String, default: '' },
  reminderPreference: {
    type: String,
    enum: ['none', 'at_time', '15m', '30m', '1h', '1d'],
    default: '15m'
  },
  reminderTriggerAtIso: { type: String, default: '' },
  reminderStatus: {
    type: String,
    enum: ['none', 'scheduled', 'sent', 'acknowledged', 'cancelled'],
    default: 'none'
  },
  reminderSentAt: { type: String, default: '' },
  reminderKey: { type: String, default: '' },
  autoCallbackEnabled: { type: Boolean, default: false },
  autoCallbackStatus: {
    type: String,
    enum: ['disabled', 'scheduled', 'in_progress', 'completed', 'retry_scheduled', 'failed', 'cancelled', 'blocked'],
    default: 'disabled'
  },
  autoCallbackScriptId: { type: String, default: '' },
  autoCallbackMaxRetries: { type: Number, default: 2, min: 0, max: 5 },
  autoCallbackAttempts: { type: Number, default: 0 },
  autoCallbackNextRunAtIso: { type: String, default: '' },
  autoCallbackLastError: { type: String, default: '' },
  autoCallbackHistory: { type: [Schema.Types.Mixed], default: [] },
  attempts: { type: [Schema.Types.Mixed], default: [] },
  rescheduleHistory: { type: [Schema.Types.Mixed], default: [] },
  notes: { type: [FollowUpNoteSchema], default: [] },
  completedAt: { type: String, default: '' },
  completedBy: { type: String, default: '' },
  completionOutcome: { type: String, default: '' },
  completionNotes: { type: String, default: '' },
  completedCallId: { type: String, default: '' },
  reopenedAt: { type: String, default: '' },
  reopenedBy: { type: String, default: '' },
  reopenReason: { type: String, default: '' },
  cancelledAt: { type: String, default: '' },
  cancelledBy: { type: String, default: '' },
  cancellationReason: { type: String, default: '' },
  createdBy: { type: String, default: 'System' },
  isSample: { type: Boolean, default: false }
}, { timestamps: true });

FollowUpSchema.index({ status: 1, scheduledDateIso: 1 });
FollowUpSchema.index({ leadId: 1, status: 1 });
FollowUpSchema.index({ assignedExecutive: 1, status: 1 });
FollowUpSchema.index({ followUpType: 1, status: 1 });
FollowUpSchema.index({ reminderStatus: 1, reminderTriggerAtIso: 1 });
FollowUpSchema.index({ autoCallbackEnabled: 1, autoCallbackStatus: 1, autoCallbackNextRunAtIso: 1 });

export const Models = {
  User: mongoose.models.User || mongoose.model('User', UserSchema),
  Agent: mongoose.models.Agent || mongoose.model('Agent', AgentSchema),
  AgentScriptVersion: mongoose.models.AgentScriptVersion || mongoose.model('AgentScriptVersion', AgentScriptVersionSchema),
  CallScript: mongoose.models.CallScript || mongoose.model('CallScript', CallScriptSchema),
  ScriptAuditLog: mongoose.models.ScriptAuditLog || mongoose.model('ScriptAuditLog', ScriptAuditLogSchema),
  KnowledgeItem: mongoose.models.KnowledgeItem || mongoose.model('KnowledgeItem', KnowledgeItemSchema),
  Customer: mongoose.models.Customer || mongoose.model('Customer', CustomerSchema),
  Lead: mongoose.models.Lead || mongoose.model('Lead', LeadSchema),
  CallRecord: mongoose.models.CallRecord || mongoose.model('CallRecord', CallRecordSchema),
  CallSummary: mongoose.models.CallSummary || mongoose.model('CallSummary', CallSummarySchema),
  Transcript: mongoose.models.Transcript || mongoose.model('Transcript', TranscriptSchema),
  Recording: mongoose.models.Recording || mongoose.model('Recording', RecordingSchema),
  Appointment: mongoose.models.Appointment || mongoose.model('Appointment', AppointmentSchema),
  FollowUp: mongoose.models.FollowUp || mongoose.model('FollowUp', FollowUpSchema),
  AgentMemory: mongoose.models.AgentMemory || mongoose.model('AgentMemory', AgentMemorySchema),
  OutboundPermission: mongoose.models.OutboundPermission || mongoose.model('OutboundPermission', OutboundPermissionSchema),
  CallEvent: mongoose.models.CallEvent || mongoose.model('CallEvent', CallEventSchema),
  Campaign: mongoose.models.Campaign || mongoose.model('Campaign', CampaignSchema),
  CampaignQueueItem: mongoose.models.CampaignQueueItem || mongoose.model('CampaignQueueItem', CampaignQueueItemSchema),
  PlatformSettings: mongoose.models.PlatformSettings || mongoose.model('PlatformSettings', PlatformSettingsSchema),
  ActivityLog: mongoose.models.ActivityLog || mongoose.model('ActivityLog', ActivityLogSchema),
  PlatformAuditLog: mongoose.models.PlatformAuditLog || mongoose.model('PlatformAuditLog', PlatformAuditLogSchema),
  PlatformRecord: mongoose.models.PlatformRecord || mongoose.model('PlatformRecord', PlatformRecordSchema),
  PromptProposal: mongoose.models.PromptProposal || mongoose.model('PromptProposal', PromptProposalSchema),
  CallTransfer: mongoose.models.CallTransfer || mongoose.model('CallTransfer', CallTransferSchema)
};

