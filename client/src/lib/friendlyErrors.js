/**
 * Business-friendly labels, error translation, and display formatting
 * shared across Simple Mode and Advanced Mode (Admin Only).
 */

export const HUMAN_HANDOFF_CHOICES = [
  {
    value: 'schedule_callback',
    label: 'Offer callback from sales team',
    helper: 'Sales team aaj hi call karegi — politely note details and promise a callback.'
  },
  {
    value: 'polite_close',
    label: "Take customer's name and preferred time",
    helper: 'Naam aur call time note karega — ask for name & convenient slot without guessing.'
  },
  {
    value: 'warm_transfer_when_connected',
    label: 'Connect or schedule senior sales advisor',
    helper: 'Senior advisor se connect karega — transfer when available or schedule callback.'
  }
];

export const VOICE_PREVIEW_SAMPLE_TEXT =
  'Namaste ji, Calling Studio mein aapka swagat hai. Bataiye, main aapki kaise madad kar sakti hoon?';

export const SIMPLE_VERSION_STATUS = {
  live: { label: 'Live and Verified', tone: 'emerald' },
  tested: { label: 'Ready to Publish', tone: 'teal' },
  committed: { label: 'Ready for Test', tone: 'indigo' },
  synced_draft: { label: 'Synced to Sarvam Draft', tone: 'sky' },
  local_draft: { label: 'Saved Locally', tone: 'amber' },
  archived: { label: 'Previous Version', tone: 'slate' },
  rolled_back: { label: 'Restored Previous Version', tone: 'slate' }
};

export function providerBlockedReportCategory(report = null) {
  if (report?.providerFailureCategory) return String(report.providerFailureCategory);
  if (report?.fixtureOnly || ['deterministic_offline', 'test_fixture_only'].includes(String(report?.mode || ''))) return 'offline_fixture';
  const legacy402 = (report?.results || []).some((result) => result?.mode === 'sarvam_error'
    && /http\s*402|no credits available|insufficient credits/i.test(String(result?.reason || '')));
  return legacy402 ? 'no_credits' : '';
}

export function isProviderBlockedTestReport(report = null) {
  return Boolean(report?.providerBlocked || Number(report?.blockedCount || 0) > 0 || providerBlockedReportCategory(report));
}

export function computeDetailedScriptStatus({
  version = null,
  liveState = null,
  statusSummary = null,
  isDirty = false,
  saving = false,
  syncing = false,
  publishing = false,
  persistence = null
} = {}) {
  const actualLiveVer = liveState?.ok && liveState?.summary?.appVersion != null
    ? Number(liveState.summary.appVersion)
    : (statusSummary?.verifiedLive ? Number(statusSummary.actualLiveDeploymentVersion) : null);
  const verifiedLive = Boolean(liveState?.ok && Number.isInteger(actualLiveVer)) || Boolean(statusSummary?.verifiedLive);
  const lastPublishResult = version?.lastPublishResult || statusSummary?.lastPublishResult || null;
  const lastSyncError = version?.sarvamSyncMeta?.lastError || statusSummary?.lastSyncError || '';
  const mcpAuth = liveState?.mcpAuth || {};
  const expired = Boolean(mcpAuth.expired || mcpAuth.isExpired);

  let sarvamConnectionStatus = statusSummary?.sarvamConnectionStatus || 'connection_required';
  if (expired) sarvamConnectionStatus = 'expired';
  else if (mcpAuth.connected && liveState?.ok) sarvamConnectionStatus = 'connected';
  else if (liveState && !liveState.ok) sarvamConnectionStatus = 'error';

  let sarvamConnectionLabel = 'Sarvam Connection Required';
  if (sarvamConnectionStatus === 'connected') sarvamConnectionLabel = 'Connected';
  else if (sarvamConnectionStatus === 'expired') sarvamConnectionLabel = 'Token Expired — Reconnect';
  else if (sarvamConnectionStatus === 'error') sarvamConnectionLabel = 'Connection Error';

  let label = 'Saved Locally';
  let tone = 'amber';
  if (publishing) {
    label = 'Publishing';
    tone = 'indigo';
  } else if (syncing) {
    label = 'Syncing';
    tone = 'sky';
  } else if (isDirty || saving) {
    label = 'Unsaved Changes';
    tone = 'amber';
  } else if (lastPublishResult?.status === 'failed' && version?.lifecycleStatus !== 'live') {
    label = 'Publish Failed';
    tone = 'rose';
  } else if (version?.lifecycleStatus === 'live') {
    if (verifiedLive) {
      label = 'Live and Verified';
      tone = 'emerald';
    } else {
      label = 'Live Unverified (Check Sarvam)';
      tone = 'amber';
    }
  } else if (version?.lifecycleStatus === 'tested' && version?.testReport?.passed && !isProviderBlockedTestReport(version?.testReport)) {
    label = 'Ready to Publish';
    tone = 'teal';
  } else if (version?.lifecycleStatus === 'committed') {
    label = 'Ready for Test';
    tone = 'indigo';
  } else if (version?.lifecycleStatus === 'synced_draft') {
    label = 'Synced to Sarvam Draft';
    tone = 'sky';
  } else if (lastSyncError) {
    label = 'Sync Failed';
    tone = 'rose';
  } else if (!version && verifiedLive) {
    label = 'Live and Verified';
    tone = 'emerald';
  }

  return {
    label,
    tone,
    crmDraftVersion: version
      ? `${version.label} (rev ${version.revision || 1})`
      : (statusSummary?.crmDraftVersion || 'None'),
    saveState: isDirty ? 'Unsaved Changes' : (persistence?.mode === 'offline' ? 'Storage Offline' : 'Saved Locally'),
    sarvamConnectionStatus,
    sarvamConnectionLabel,
    lastSyncedAt: version?.sarvamSyncMeta?.syncedAt || statusSummary?.lastSyncedAt || '',
    remoteDraftVersion: liveState?.mcpAgentInspection?.draftVersionNumber ?? version?.remoteDraftVersion ?? statusSummary?.remoteDraftVersion ?? null,
    latestCommittedVersion: liveState?.mcpAgentInspection?.latestCommittedVersion ?? version?.latestCommittedVersion ?? statusSummary?.latestCommittedVersion ?? actualLiveVer ?? null,
    actualLiveDeploymentVersion: actualLiveVer,
    verifiedLive,
    lastPublishResult,
    lastSyncError
  };
}

export const SARVAM_PUBLISH_STAGES = [
  { key: 'connect', label: 'Connect Account', helper: 'Sign in with Sarvam SSO' },
  { key: 'upload', label: 'Upload Draft', helper: 'Sync & verify on Sarvam' },
  { key: 'test', label: 'Test', helper: 'Verify committed version' },
  { key: 'ready', label: 'Ready to Publish', helper: 'Approved for the configured number' },
  { key: 'live', label: 'Live', helper: 'Active on phone line' }
];

export function computeSarvamPublishProgress({ version, mcpAuth } = {}) {
  const lifecycle = version?.lifecycleStatus || 'local_draft';
  const accountExpired = Boolean(mcpAuth?.isExpired || mcpAuth?.expired);
  const accountConnected = Boolean(mcpAuth?.connected && !accountExpired);
  const sarvamAppVersion = Number(version?.sarvamAppVersion ?? version?.sarvamSyncMeta?.sarvamAppVersion ?? 0);
  const uploaded = ['synced_draft', 'committed', 'tested', 'live'].includes(lifecycle);
  const draftVerified = Boolean(version?.sarvamSyncMeta?.draftVerification?.verified);
  const committed = ['committed', 'tested', 'live'].includes(lifecycle) && sarvamAppVersion > 0;

  const report = version?.testReport || null;
  const totalChecks = Number(report?.total || 0);
  const passedChecks = Number(report?.passedCount || 0);
  const explicitFailed = report?.failed != null
    ? Number(report.failed)
    : Math.max(0, totalChecks - passedChecks);
  const localChecksPassed = Boolean(report?.passed) && !isProviderBlockedTestReport(report) && !report?.fixtureOnly && explicitFailed === 0 && totalChecks > 0;
  const testedSarvamAppVersion = Number(report?.testedSarvamAppVersion || 0);

  const testedPostCommit =
    ['tested', 'live'].includes(lifecycle) &&
    localChecksPassed &&
    committed &&
    testedSarvamAppVersion === sarvamAppVersion;
  const readyToPublish = committed && testedPostCommit;
  const isLive = lifecycle === 'live';

  let currentKey = 'connect';
  let blockingStep = 'connect';
  let blockingReason = 'Connect your Sarvam Administrator account above to upload & commit updates.';

  if (isLive) {
    currentKey = 'live';
    blockingStep = '';
    blockingReason = '';
  } else if (!accountConnected && !committed) {
    currentKey = 'connect';
    blockingStep = 'connect';
    blockingReason = accountExpired
      ? 'Your Sarvam Administrator session expired. Click Reconnect above.'
      : 'Connect your Sarvam Administrator account above to upload this draft and commit a new Sarvam version.';
  } else if (!uploaded) {
    currentKey = 'upload';
    blockingStep = 'upload';
    blockingReason = localChecksPassed
      ? 'Local 8/8 checks passed! Next click "1. Upload Draft to Existing Agent" below.'
      : 'Click "1. Upload Draft to Existing Agent" below to push this script into your Sarvam draft.';
  } else if (!draftVerified && !committed) {
    currentKey = 'upload';
    blockingStep = 'verify_draft';
    blockingReason = 'Click "2. Verify Uploaded Draft" below to confirm your Sarvam draft matches before committing.';
  } else if (!committed) {
    currentKey = 'upload';
    blockingStep = 'commit';
    blockingReason = 'Click "3. Review & Approve Commit" below to lock this draft as a numbered Sarvam version.';
  } else if (!testedPostCommit) {
    currentKey = 'test';
    blockingStep = 'test_post_commit';
    blockingReason = `Click "Verify Committed v${sarvamAppVersion} (Run All 8 Checks)" above to test the committed Sarvam version before Go Live.`;
  } else {
    currentKey = 'ready';
    blockingStep = '';
    blockingReason = '';
  }

  return {
    currentKey,
    blockingStep,
    blockingReason,
    sarvamAppVersion: sarvamAppVersion > 0 ? sarvamAppVersion : null,
    accountConnected,
    accountExpired,
    uploaded,
    draftVerified,
    committed,
    localChecksPassed,
    testedPostCommit,
    readyToPublish,
    isLive,
    stages: [
      { key: 'connect', label: 'Connect Account', done: accountConnected || isLive, active: currentKey === 'connect', expired: accountExpired },
      { key: 'upload', label: 'Upload & Commit Draft', done: uploaded && draftVerified && committed, active: currentKey === 'upload' },
      { key: 'test', label: 'Verify Committed Version', done: testedPostCommit, active: currentKey === 'test' },
      { key: 'ready', label: 'Ready to Publish', done: readyToPublish, active: currentKey === 'ready' },
      { key: 'live', label: 'Live', done: isLive, active: currentKey === 'live' }
    ]
  };
}

export const SIMPLE_KB_CATEGORIES = [
  { value: 'overview', label: 'Overview', hint: 'Business overview, offerings, how it works' },
  { value: 'services', label: 'Services', hint: 'Products, services, features, inclusions' },
  { value: 'pricing', label: 'Pricing', hint: 'Rates, plans, payment terms' },
  { value: 'faq', label: 'FAQ', hint: 'Frequently asked customer questions' },
  { value: 'process', label: 'Process', hint: 'Booking steps, appointment timings, onboarding' },
  { value: 'policies', label: 'Policies', hint: 'Licenses, terms, compliance, refunds' }
];

// Older stored categories map onto the generic set (keys kept for backward compatibility)
const LEGACY_CATEGORY_MAP = {
  approvals: 'policies',
  legal_documents: 'policies',
  objections: 'faq',
  common_questions: 'faq',
  general: 'overview',
  project_overview: 'overview',
  amenities: 'services',
  availability: 'services',
  location: 'overview',
  site_visits: 'process'
};

export function normalizeKbCategory(raw) {
  const clean = String(raw || 'overview').toLowerCase().trim();
  return LEGACY_CATEGORY_MAP[clean] || clean;
}

export function getKbCategoryLabel(raw) {
  const normalized = normalizeKbCategory(raw);
  const found = SIMPLE_KB_CATEGORIES.find((c) => c.value === normalized);
  return found?.label || normalized.replace(/_/g, ' ');
}

export const SIMPLE_KB_STATUS = {
  verified: {
    label: 'Approved for Calls',
    tone: 'emerald',
    description: 'AI can confidently share this on live calls.'
  },
  unverified: {
    label: 'Needs Review',
    tone: 'amber',
    description: 'Not yet approved — AI will offer a human callback instead.'
  },
  disputed: {
    label: 'Do Not Use',
    tone: 'rose',
    description: 'Outdated or incorrect — blocked from AI answers.'
  },
  quarantined: {
    label: 'Hidden Technical Text',
    tone: 'slate',
    description: 'Invalid code/workflow line filtered out so customers never hear it.'
  }
};

export function formatHumanDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (!s) return 'Not available';
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins === 0) return `${rem} ${rem === 1 ? 'second' : 'seconds'}`;
  if (rem === 0) return `${mins} ${mins === 1 ? 'minute' : 'minutes'}`;
  return `${mins} ${mins === 1 ? 'minute' : 'minutes'} ${rem} ${rem === 1 ? 'second' : 'seconds'}`;
}

export function formatLeadStatusLabel(value) {
  const key = String(value || '').toUpperCase().trim();
  const map = {
    HOT: 'Highly Interested',
    WARM: 'Interested',
    COLD: 'Not Interested',
    UNKNOWN: 'Not Yet Contacted',
    NOT_CONTACTED: 'Not Yet Contacted',
    FOLLOW_UP: 'Follow-up Required',
    NEEDS_HUMAN: 'Follow-up Required',
    CALLBACK_REQUESTED: 'Follow-up Required',
    SITE_VISIT_INTERESTED: 'Appointment Requested',
    SITE_VISIT_SCHEDULED: 'Appointment Planned',
    NOT_INTERESTED: 'Not Interested',
    DO_NOT_CALL: 'Do Not Call',
    NEW: 'Not Yet Contacted'
  };
  return map[key] || (key ? key.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : 'Not Yet Contacted');
}

export function formatChannelLabel(channel) {
  const key = String(channel || '').toLowerCase().trim();
  const map = {
    samvaad_inbound: 'Incoming',
    samvaad_outbound: 'Outgoing',
    browser_mic: 'Browser Test',
    imported_transcript: 'Imported Conversation',
    web_widget: 'Website Enquiry'
  };
  return map[key] || 'Phone Call';
}

export function formatRecordingReason(rec) {
  if (!rec) return 'Transcript saved without audio file';
  if (rec.status === 'stored') return 'Recording ready';
  if (rec.status === 'blocked_no_consent') return 'Recording skipped — recording consent was not confirmed';
  if (rec.status === 'no_audio') return 'Transcript only — no audio file stored';
  if (rec.status === 'failed') return rec.reason || 'Audio could not be retrieved';
  return rec.reason || 'Transcript only — no audio file stored';
}

export function formatAutomationState(state) {
  const key = String(state || '').toLowerCase().trim();
  const map = {
    workflow_completed: 'Completed',
    callback_verified: 'Completed',
    workflow_started: 'Started',
    request_received: 'Request Received',
    n8n_starting_up: 'Automation Server Starting Up',
    result_unverified: 'Connected, Result Unverified',
    unreachable: 'Not Reachable',
    disabled: 'Paused',
    paused: 'Paused'
  };
  return map[key] || 'Not Verified';
}

export function formatRoleLabel(role) {
  const key = String(role || '').toLowerCase().trim();
  if (key === 'admin' || key === 'super_admin') return 'Super Admin';
  if (key === 'manager') return 'Manager';
  return 'Sales Executive';
}

export function formatAppointmentStatus(status) {
  const key = String(status || '').toLowerCase().trim();
  const map = {
    requested: 'Waiting for Confirmation',
    needs_confirmation: 'Date Needs Confirmation',
    pending_verification: 'Waiting for Confirmation',
    confirmed: 'Confirmed',
    rescheduled: 'Rescheduled',
    completed: 'Completed',
    cancelled: 'Cancelled'
  };
  return map[key] || 'Waiting for Confirmation';
}

export function formatCampaignStatus(status) {
  const key = String(status || '').toLowerCase().trim();
  const map = {
    draft: 'Saved Draft',
    scheduled: 'Scheduled',
    running: 'Calling in Progress',
    paused: 'Paused',
    completed: 'Finished',
    failed: 'Needs Attention',
    cancelled: 'Cancelled'
  };
  return map[key] || 'Saved Draft';
}

export function formatQueueItemStatus(status) {
  const key = String(status || '').toLowerCase().trim();
  const map = {
    queued: 'Ready to Call',
    in_progress: 'Calling Now',
    completed: 'Called',
    failed: 'Could Not Connect',
    blocked_dnc: 'Skipped (Do Not Call)',
    blocked_no_consent: 'Skipped (Consent Needed)',
    blocked_invalid_phone: 'Blocked (Missing / Invalid Phone)',
    blocked_no_telephony: 'Waiting for Calling Connection',
    cancelled: 'Cancelled'
  };
  return map[key] || status;
}

export function formatCallOutcomeLabel(call = {}, lead = null) {
  if (call?.transferRequested) {
    if (call.transferStatus === 'connected_to_executive') return 'Transferred · Connected';
    if (['no_answer', 'failed', 'callback_required'].includes(call.transferStatus)) {
      return 'Transferred · Callback Needed';
    }
    if (call.transferStatus === 'requested' || call.transferStatus === 'transfer_attempted') {
      return 'Transferred · Attempted';
    }
    return 'Transferred · Not Confirmed';
  }
  const status = String(call?.status || '').toLowerCase();
  if (status === 'no_answer' || status === 'missed' || status === 'unanswered') return 'No Answer';
  if (status === 'busy') return 'Line Busy';
  if (status === 'failed' || status === 'error') return 'Call Failed';
  if (status === 'dropped') return 'Call Dropped';
  if (status === 'initiated' || status === 'queued') return 'Accepted · Awaiting Call Status';
  if (status === 'connected' || status === 'active' || status === 'in_progress') return 'Connected · In Progress';
  const cls = String(call?.interestClassification || call?.classification || lead?.classification || '').toUpperCase();
  if (cls === 'DO_NOT_CALL') return 'Requested Do Not Call';
  if (cls === 'NOT_INTERESTED') return 'Not Interested';
  if (cls === 'NEEDS_HUMAN' || lead?.leadStatus === 'CALLBACK_REQUESTED') return 'Human Assistance Needed';
  if (lead?.siteVisitRequested) return 'Appointment Discussed';
  if (cls === 'HOT') return 'Highly Interested';
  if (cls === 'WARM') return 'Interested';
  if (status === 'completed' || status === 'ended') return 'Completed';
  return 'Completed';
}

export function maskPhoneDisplay(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return 'Not available';
  if (clean.includes('*')) return clean;
  if (clean.length <= 4) return '****';
  return `${clean.slice(0, Math.min(4, clean.length - 4))}****${clean.slice(-4)}`;
}

/**
 * Translates backend / Sarvam errors into clear, calm business language
 * while keeping real technical diagnostics only inside `technicalDetail` (Admin Only).
 */
export function humanizeError(err) {
  const rawMessage = typeof err === 'string' ? err : err?.message || 'Something went wrong.';
  const code = String(err?.code || err?.payload?.code || '').toUpperCase();
  const status = Number(err?.status || 0);
  const lower = rawMessage.toLowerCase();

  const errorCategory = String(err?.errorCategory || err?.payload?.errorCategory || '').toLowerCase();

  if (code === 'PROVIDER_PAYMENT_REQUIRED' || status === 402 || lower.includes('http 402') || lower.includes('insufficient credits') || lower.includes('insufficient balance')) {
    if (errorCategory === 'voice_billing_restriction') {
      return {
        title: 'Voice service billing restriction',
        message: rawMessage || 'Sarvam restricted voice calling for billing or subscription reasons (HTTP 402).',
        actionHint: 'Check voice/telephony billing and plan activation for this Sarvam organisation and workspace.',
        technicalDetail: rawMessage
      };
    }
    return {
      title: 'Sarvam credits unavailable',
      message: rawMessage || 'The connected Sarvam account rejected this request because credits are exhausted or billing is inactive.',
      actionHint: 'Confirm the company’s authorized Sarvam account and credit status. If credits were restored, re-verify calling readiness.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'PROVIDER_PERMISSION_DENIED' || errorCategory === 'missing_permissions' || (status === 403 && lower.includes('sarvam'))) {
    return {
      title: 'Missing Sarvam permissions',
      message: rawMessage || 'The connected Sarvam credentials do not have permission for this workspace operation.',
      actionHint: 'Grant calling/analytics permissions to the Sarvam API key or reconnect an administrator account.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'PROVIDER_ORG_MISMATCH' || errorCategory === 'incorrect_org') {
    return {
      title: 'Incorrect Sarvam organisation or workspace',
      message: rawMessage || 'The configured organisation, workspace, app, or deployment does not match the active Sarvam credentials.',
      actionHint: 'Verify SARVAM_ORG_ID, SARVAM_WORKSPACE_ID, app_id, and deployment_id under Integrations.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'PROVIDER_NETWORK_OR_DEPLOYMENT_ERROR' || errorCategory === 'network_or_deployment_error') {
    return {
      title: 'Sarvam network or deployment error',
      message: rawMessage || 'The Sarvam calling endpoint could not be reached or the deployment is unavailable.',
      actionHint: 'Check deployment status and network connectivity, then re-verify calling status.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'PROVIDER_AUTH_FAILED' || errorCategory === 'invalid_credentials' || (status === 401 && lower.includes('sarvam'))) {
    return {
      title: 'Sarvam credentials rejected',
      message: 'The calling provider rejected the API key or OAuth credentials for this workspace.',
      actionHint: 'Reconnect or rotate the Sarvam credentials under Integrations.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'DATABASE_UNAVAILABLE' || (status === 503 && lower.includes('mongo'))) {
    return {
      title: 'Database unavailable',
      message: 'The MongoDB database could not be reached to load verified workspace records.',
      actionHint: 'Check System Health / MongoDB Atlas connectivity and retry. Zero values are not fabricated.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'SYNC_PENDING') {
    return {
      title: 'Provider synchronization pending',
      message: 'Latest call data from Sarvam is still synchronizing into MongoDB.',
      actionHint: 'Wait a moment or trigger Refresh/Sync to fetch completed calls.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'PERMISSION_DENIED') {
    return {
      title: 'Permission denied',
      message: rawMessage || 'You do not have permission to perform this action in this workspace.',
      actionHint: 'Ask a workspace administrator to verify your role and company access.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'DNC_BLOCKED') {
    return {
      title: 'Call blocked: Do Not Call preference',
      message: 'This contact is marked Do Not Call, so Calling Studio stopped the call before sending it to Sarvam.',
      actionHint: 'Keep the contact blocked unless the customer changes their preference through an authorized process.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'CONSENT_REQUIRED') {
    return {
      title: 'Customer consent is required',
      message: 'The CRM has no documented calling permission for this number.',
      actionHint: 'Ask a Manager or Administrator to record the customer’s permission for this number.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'CONSENT_REVOKED') {
    return {
      title: 'Calling permission withdrawn',
      message: rawMessage,
      actionHint: 'A manager or admin can review any renewed permission from this customer.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'PROVIDER_CALL_RESTRICTED') {
    return {
      title: 'The phone provider restricted this call',
      message: rawMessage,
      technicalDetail: rawMessage
    };
  }

  if (code === 'OUTBOUND_STORAGE_UNAVAILABLE') {
    return {
      title: 'Calling permission could not be checked',
      message: rawMessage,
      actionHint: 'Check System Health and retry when the CRM database reconnects.',
      technicalDetail: rawMessage
    };
  }

  if (['OUTBOUND_PREFERENCE_CHANGED', 'DNC_PREFERENCE_REVIEW_REQUIRED', 'OUTBOUND_DESTINATION_MISMATCH', 'CONSENT_EVIDENCE_INVALID', 'CONTACT_PHONE_CONFLICT'].includes(code)) {
    return {
      title: 'Review this destination’s calling permission',
      message: rawMessage,
      technicalDetail: rawMessage
    };
  }

  if (code === 'OUTSIDE_CALLING_HOURS') {
    return {
      title: 'Outside permitted calling hours',
      message: rawMessage,
      actionHint: 'Call during the configured customer calling window.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'INVALID_PHONE_NUMBER') {
    return {
      title: 'Check the customer phone number',
      message: rawMessage,
      actionHint: 'Enter a reachable number with its country code, or a valid 10-digit Indian mobile number.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'SELF_DIAL_BLOCKED') {
    return {
      title: 'Cannot call the Calling Studio line',
      message: rawMessage,
      actionHint: 'Enter the customer’s phone number.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'TELEPHONY_NOT_CONNECTED') {
    return {
      title: 'Outbound calling is not ready',
      message: rawMessage,
      actionHint: 'Ask an Administrator to check Sarvam Voice Agents connectivity and the verified calling connection.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'SARVAM_ACCEPTED_WITHOUT_ATTEMPT_ID') {
    return {
      title: 'Sarvam accepted the request; status is unconfirmed',
      message: rawMessage,
      actionHint: 'Do not retry yet. Ask an Administrator to reconcile the request timestamp with Sarvam before dialing again.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'SARVAM_OUTBOUND_FAILED') {
    return {
      title: 'Sarvam could not start this call',
      message: rawMessage,
      actionHint: `Provider response: HTTP ${Number(err?.payload?.httpStatus || err?.httpStatus || status) || 'unknown'}. Review the provider reason before retrying.`,
      technicalDetail: rawMessage
    };
  }

  if (code === 'SARVAM_OAUTH_EXPIRED' || err?.payload?.expired) {
    return {
      title: 'Sarvam login session expired',
      message: 'Your 24-hour Sarvam connection expired. Your local draft and live phone line (the configured number) remain safe and untouched.',
      actionHint: 'Click "Connect Sarvam Account" to sign in again with Sarvam SSO and continue.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'WORKSPACE_MISMATCH' || err?.payload?.workspaceMismatch || lower.includes('was not found in this workspace')) {
    return {
      title: 'Wrong Sarvam workspace or agent missing',
      message: 'The signed-in Sarvam account does not see Sales Agent. Calling Studio stopped safely without creating another agent.',
      actionHint: 'Click "Connect Sarvam Account" and approve using your Sarvam workspace, then verify again.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'PAID_SARVAM_EVAL_APPROVAL_REQUIRED' || code === 'SARVAM_PAID_EVAL_APPROVAL_REQUIRED') {
    return {
      title: 'Credit confirmation required for Sarvam Cloud Evals',
      message: 'Running Sarvam Cloud Evals uses paid Sarvam account credits.',
      actionHint: 'Review the confirmation box and explicitly approve Sarvam Cloud Evals before running them.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'EXPLICIT_COMMIT_APPROVAL_REQUIRED' || code === 'SARVAM_COMMIT_APPROVAL_REQUIRED') {
    return {
      title: 'Approval needed before committing new version',
      message: 'Please review the verified draft summary on Sarvam before committing a new version number.',
      actionHint: 'Click "Review & Approve Commit" after verifying the uploaded draft.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'CONCURRENT_EDIT_CONFLICT') {
    return {
      title: 'Draft updated in another session',
      message: rawMessage || 'Another administrator modified this draft. Reload the latest revision before saving or syncing so no changes are lost.',
      actionHint: 'Click Reload Latest Draft to review the newer revision.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'UNSAVED_CHANGES_BLOCK_PUBLISH' || code === 'UNSAVED_CHANGES_BLOCK_SYNC') {
    return {
      title: 'Unsaved edits must be saved first',
      message: rawMessage || 'Save your edits locally in the CRM before syncing to Sarvam or publishing live.',
      actionHint: 'Click "Save Draft" first, then retry.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'PERSISTENCE_UNAVAILABLE') {
    return {
      title: 'Reliable script backup storage unavailable',
      message: rawMessage || 'The backend could not verify durable backup/audit storage, so this change was blocked to protect your script revisions.',
      actionHint: 'Check server storage & MongoDB connection health before retrying.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'OVERWRITE_CONFIRMATION_REQUIRED') {
    return {
      title: 'Existing CRM draft detected',
      message: rawMessage || 'Review the side-by-side comparison and confirm whether to overwrite the existing CRM draft or import as a new draft.',
      actionHint: 'Choose "Overwrite Current Draft" or "Import as New Draft" in the comparison modal.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'REMOTE_DRAFT_CONFLICT') {
    return {
      title: 'Remote Sarvam draft changed outside CRM',
      message: rawMessage || 'The Sarvam draft was modified externally after your last CRM import/sync.',
      actionHint: 'Import & compare remote changes first, or confirm overwriting the remote draft.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'PRONUNCIATION_RULE_VIOLATION') {
    return {
      title: 'Brand pronunciation rule violated',
      message: rawMessage || 'Keep "Calling Studio = एम टू डब्ल्यू रियल्टी" and never use "एम दो डब्ल्यू".',
      actionHint: 'Replace "एम दो डब्ल्यू" with "एम टू डब्ल्यू रियल्टी" and save again.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'SARVAM_UNSUPPORTED_OPERATION') {
    return {
      title: 'Unsupported Operation in current Sarvam workspace',
      message: rawMessage || 'Sarvam reported that this authoring operation or include field is not enabled for this workspace.',
      actionHint: 'Review the diagnostic message — CRM kept your local draft safe without faking success.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'SARVAM_DEPLOYMENT_OUTCOME_UNKNOWN' || code === 'SARVAM_DEPLOYMENT_READBACK_MISMATCH') {
    return {
      title: 'Provider deployment status needs verification',
      message: rawMessage || 'Sarvam did not confirm which version is active. The request may have reached the provider.',
      actionHint: 'Refresh the provider deployment status and confirm the active version before retrying publication.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'SARVAM_SSO_REQUIRED' || code === 'SARVAM_CONNECTION_REQUIRED' || err?.payload?.requiresSarvamSso || lower.includes('sso') || lower.includes('access token') || (status === 401 && lower.includes('sarvam'))) {
    return {
      title: 'Sarvam Connection Required',
      message: 'Your draft changes are saved safely in Calling Studio, and live callers on the configured number remain untouched until your Sarvam administrator account is connected.',
      actionHint: 'Click "Connect Sarvam Account" right here to authorize Calling Studio with Sarvam OAuth 2.1.',
      technicalDetail: rawMessage
    };
  }

  if (lower.includes('samvaad_api_key') || lower.includes('x-api-key') || lower.includes('voice agents api key') || lower.includes('api authentication failed')) {
    return {
      title: 'AI Calling Connection Needs Attention',
      message: 'Your draft and AI chats work normally, but the calling service authentication needs attention.',
      actionHint: 'Ask your Super Admin to verify the AI calling connection in System Health.',
      technicalDetail: rawMessage
    };
  }

  if (lower.includes('webhook not reachable') || lower.includes('n8n webhook') || lower.includes('automation webhook')) {
    return {
      title: 'Automatic Follow-up Needs Setup',
      message: 'Call records and leads are saved safely in your CRM, but the background follow-up automation is not connected yet.',
      actionHint: 'Open Automations or ask your Super Admin to enable the follow-up workflow.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'UNCOMMITTED_SCRIPT_VERSION' || lower.includes('commit a real sarvam') || lower.includes('uncommitted') || lower.includes('sarvam draft not committed')) {
    return {
      title: 'Changes Not Published',
      message: 'You can test this draft safely here first, then publish it so customers hear your updated script on phone calls.',
      actionHint: 'Go to "Test & Publish" to complete the checks and click "Publish Changes".',
      technicalDetail: rawMessage
    };
  }

  if (lower.includes('all 8 automated tests') || lower.includes('8 quality') || lower.includes('must pass')) {
    return {
      title: 'Please finish checking your AI first',
      message: 'For customer safety, every new version must pass the 8 quick quality checks before going live.',
      actionHint: 'Open "Test & Publish" and click "Run All 8 Checks".',
      technicalDetail: rawMessage
    };
  }

  if (code === 'TECHNICAL_CLAIM_BLOCKED' || lower.includes('technical or workflow content') || lower.includes('cannot be approved for customers')) {
    return {
      title: 'Technical text blocked from customer calls',
      message: 'This line looks like system setup or code text instead of real business information, so Calling Studio protected customers from hearing it.',
      actionHint: 'Replace it with verified business details in plain customer language.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'ROLE_FORBIDDEN' || lower.includes('only authorised managers or administrators') || lower.includes('only authorized managers or administrators')) {
    return {
      title: 'Permission required for this action',
      message: 'Your draft changes are saved locally, but this approval or publishing step is restricted to Sales Managers or Administrators.',
      actionHint: 'Ask your Manager or Admin to review and approve.',
      technicalDetail: rawMessage
    };
  }

  if (code === 'MONGODB_UNREACHABLE' || lower.includes('local json fallback') || err?.payload?.errorCategory) {
    return {
      title: 'Customer Data Storage Issue',
      message: rawMessage || 'Primary cloud database is temporarily unavailable; your records are being saved in local backup storage.',
      actionHint: err?.payload?.actionHint || 'Open System Health to check cloud database status.',
      technicalDetail: err?.payload?.detail || rawMessage
    };
  }

  if (lower.includes('deployment id mismatch')) {
    return {
      title: 'Could not reach the phone calling server',
      message: 'The phone system did not confirm this update yet. Nothing on your live number (the configured number) was changed.',
      actionHint: 'Wait a moment and try again, or ask your Administrator to inspect connection status.',
      technicalDetail: rawMessage
    };
  }

  if (
    err?.isBackendUnreachable ||
    code === 'BACKEND_UNREACHABLE' ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('unable to reach calling studio server') ||
    /^request failed \(50[0234]\)$/i.test(rawMessage.trim())
  ) {
    return {
      title: 'Unable to reach Calling Studio server',
      message: 'The server could not respond right now. Your recent unsaved edits are still visible on this screen.',
      actionHint: 'Check your connection and retry in a few seconds.',
      technicalDetail: rawMessage
    };
  }

  return {
    title: 'Could not complete that action',
    message: rawMessage.replace(/`+/g, ''),
    actionHint: 'Review the highlighted fields and try again.',
    technicalDetail: rawMessage
  };
}

export const SARVAM_OAUTH_CHANNEL = 'm2w-sarvam-oauth';

/**
 * Reads and clears ?sarvam_oauth=connected|error from the URL on callback redirect,
 * broadcasts completion to the opener tab if opened via popup, and returns an event object.
 */
export function consumeSarvamOAuthQuerySignal() {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const status = url.searchParams.get('sarvam_oauth');
  if (!status) return null;

  const reason = url.searchParams.get('reason') || '';
  url.searchParams.delete('sarvam_oauth');
  url.searchParams.delete('reason');
  const nextUrl = `${url.pathname}${url.searchParams.toString() ? `?${url.searchParams.toString()}` : ''}${url.hash}`;
  window.history.replaceState({}, document.title, nextUrl);

  const payload = {
    type: 'sarvam_oauth_complete',
    ok: status === 'connected',
    reason
  };

  try {
    if ('BroadcastChannel' in window) {
      const ch = new BroadcastChannel(SARVAM_OAUTH_CHANNEL);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // Ignore BroadcastChannel errors in restricted browsers
  }

  return payload;
}

export const TRANSFER_STATUS_META = {
  requested: {
    label: 'Transfer Requested',
    tone: 'amber',
    summary: 'Customer asked to speak with a senior human advisor.'
  },
  transfer_attempted: {
    label: 'Transfer Attempted',
    tone: 'blue',
    summary: 'AI handed the phone call over to your senior executive line.'
  },
  connected_to_executive: {
    label: 'Connected to Executive',
    tone: 'emerald',
    summary: 'Phone records confirm an executive answered the transferred call.'
  },
  no_answer: {
    label: 'No Answer — Callback Needed',
    tone: 'rose',
    summary: 'Executive phone did not answer. Team follow-up callback is required.'
  },
  failed: {
    label: 'Transfer Could Not Connect',
    tone: 'rose',
    summary: 'Phone forwarding could not connect. Team follow-up callback is required.'
  },
  callback_required: {
    label: 'Callback Required',
    tone: 'amber',
    summary: 'Queued for a priority callback by a human advisor.'
  },
  status_not_confirmed: {
    label: 'Not Confirmed',
    tone: 'amber',
    summary: 'AI ended to transfer, but telephony records did not confirm whether an executive answered.'
  }
};

export function formatTransferStatusLabel(status) {
  const key = String(status || '').toLowerCase().trim();
  return TRANSFER_STATUS_META[key]?.label || 'Not Confirmed';
}

export const HUMAN_TRANSFER_TRIGGER_ITEMS = [
  { id: 'explicit_request', label: 'Customer asks to speak with a human advisor' },
  { id: 'pricing_legal_negotiation', label: 'Customer asks for verified pricing, discounts, or legal/compliance details' },
  { id: 'ready_site_visit', label: 'Customer wants immediate appointment or booking confirmation' },
  { id: 'ai_unable_to_answer', label: 'AI is unsure or cannot answer safely' }
];

export const UNANSWERED_TRANSFER_CHOICES = [
  { value: 'callback_task_and_notify', label: 'Create Urgent Callback Task & Alert Team' },
  { value: 'log_preferred_slot', label: 'Ask Caller for Convenient Time & Log Callback' },
  { value: 'polite_close', label: 'Polite Apology & Standard CRM Queue' }
];

export const CALLBACK_OPTION_CHOICES = [
  { value: 'offer_human_callback', label: 'Offer Human Callback Without Inventing Exact Timing' },
  { value: 'collect_preferred_time', label: 'Ask Caller Preferred Time Window' },
  { value: 'notify_team_immediately', label: 'Priority Callback + Immediate Team Notification' }
];

export const DEFAULT_VOICE_SPEAKERS = [
  { id: 'simran_enhi_customer', internalId: '01a0cf17-12bd-7de3-9df0-f607db604d52', label: 'Simran — Hinglish Support (Warm & Natural, Recommended)', style: 'enhi_customer', recommended: true },
  { id: 'simran_hi_conversation', internalId: '01a0cf16-c253-72de-a0e3-d99c8127a4bd', label: 'Simran — Hindi Conversational', style: 'hi_conversation' },
  { id: 'ritu_hi_sales', internalId: '01a0cf16-dd5f-77fa-8a45-4a6c01663eb1', label: 'Ritu — Hindi Sales Agent', style: 'hi_sales' },
  { id: 'kavya_hi_conversational', internalId: '01a0cf17-17b8-7952-ab5c-ed9ea97a6925', label: 'Kavya — Hindi Conversational', style: 'hi_conversational' }
];

/**
 * Normalizes `/api/agents/voices` catalog responses whether `models` is an array of
 * `{ model, speakers }` objects or a legacy `{ [model]: speakers[] }` map.
 */
export function normalizeVoiceModelsCatalog(catalog) {
  const rawModels = catalog?.models ?? catalog?.byModel ?? catalog;
  if (Array.isArray(rawModels)) {
    return rawModels
      .filter((item) => item && typeof item.model === 'string')
      .map((item) => ({
        model: item.model,
        label: item.label || item.model,
        recommended: Boolean(item.recommended),
        capabilities: item.capabilities || null,
        speakers: Array.isArray(item.speakers) ? item.speakers : []
      }));
  }
  if (rawModels && typeof rawModels === 'object') {
    return Object.entries(rawModels)
      .filter(([, speakers]) => Array.isArray(speakers))
      .map(([model, speakers]) => ({ model, label: model, recommended: model === 'bulbul:v4-flash', capabilities: null, speakers }));
  }
  return [];
}

export const ANALYSIS_STATUS_META = {
  'Summary Ready': {
    label: 'Summary Ready',
    tone: 'emerald',
    description: 'AI call summary and customer requirements extracted.'
  },
  'Pending Transcript': {
    label: 'Pending Transcript',
    tone: 'amber',
    description: 'Waiting for final transcript from telephony before AI summary runs.'
  },
  Processing: {
    label: 'Processing',
    tone: 'sky',
    description: 'Generating AI call summary and lead details...'
  },
  'Analysis Failed': {
    label: 'Analysis Failed',
    tone: 'rose',
    description: 'Summary generation failed. Retry from Call Details using Regenerate Summary.'
  },
  'Transcript Unavailable': {
    label: 'Transcript Unavailable',
    tone: 'slate',
    description: 'No usable conversation transcript was produced on this call.'
  }
};

export function formatAnalysisStatusMeta(status) {
  return ANALYSIS_STATUS_META[status] || {
    label: status || 'Pending Summary',
    tone: 'slate',
    description: 'Summary status not recorded yet.'
  };
}

export const SENTIMENT_META = {
  Positive: { label: 'Positive', tone: 'emerald' },
  Neutral: { label: 'Neutral', tone: 'slate' },
  Skeptical: { label: 'Skeptical', tone: 'amber' },
  Concerned: { label: 'Concerned', tone: 'amber' },
  Negative: { label: 'Negative', tone: 'rose' },
  Unavailable: { label: 'Unavailable', tone: 'slate' }
};

export function formatSentimentMeta(sentiment) {
  return SENTIMENT_META[sentiment] || SENTIMENT_META.Unavailable;
}

export function formatBuyingPurposeLabel(purpose) {
  const v = String(purpose || 'not_discussed').toLowerCase();
  if (v === 'not_discussed') return 'Not discussed';
  return v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
