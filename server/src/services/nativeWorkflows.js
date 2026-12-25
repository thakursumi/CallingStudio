/**
 * Native backend replacement for the four n8n Cloud workflows defined in `workflows/`:
 *   - Workflow A (`Calling-Studio-Call-Analysis.json`): transcript analysis, summary, lead qualification
 *   - Workflow B (`Calling-Studio-Lead-Followup.json`): lead qualification, DNC/WhatsApp consent & follow-up queue rules
 *   - Workflow C (`Calling-Studio-Appointment-Request.json`): unconfirmed appointment verification (never auto-confirms)
 *   - Workflow D (`Calling-Studio-Campaign-Analytics.json`): campaign outcome telemetry logging
 *
 * Original workflow JSON templates and n8n webhook routes remain intact for optional external
 * use or rollback when n8n is explicitly enabled (`N8N_ENABLED=true`).
 */

export const NATIVE_WORKFLOW_DEFINITIONS = Object.freeze({
  callAnalysis: 'Calling-Studio-Call-Analysis.json',
  leadFollowup: 'Calling-Studio-Lead-Followup.json',
  appointmentRequest: 'Calling-Studio-Appointment-Request.json',
  campaignAnalytics: 'Calling-Studio-Campaign-Analytics.json'
});

/**
 * Mirrors Workflow B (`Calling-Studio-Lead-Followup.json`):
 * - DO_NOT_CALL always forces whatsapp_consent=false and suppresses outreach.
 * - NEEDS_HUMAN / HOT / WARM / callback requests map to explicit queue actions.
 */
export function evaluateLeadFollowupWorkflow({ call = null, lead = null, extracted = {}, summaryDoc = null } = {}) {
  const analysis = extracted?.analysis || {};
  const classification = String(
    extracted?.classification
    || summaryDoc?.interestLevel
    || analysis?.interest_level
    || lead?.classification
    || 'UNKNOWN'
  ).toUpperCase();
  const doNotCall = Boolean(extracted?.doNotCall || lead?.doNotCall || classification === 'DO_NOT_CALL');
  const transferRequested = Boolean(call?.transferRequested || classification === 'NEEDS_HUMAN');
  const callbackRequested = Boolean(
    analysis?.callback_requested
    || summaryDoc?.structuredLeadData?.sales?.callbackRequested
    || call?.callbackRequired
  );
  const whatsappConsent = doNotCall
    ? false
    : Boolean(extracted?.whatsappConsent ?? analysis?.whatsapp_consent ?? summaryDoc?.structuredLeadData?.sales?.whatsappConsent);

  let queueAction = 'no_followup';
  if (doNotCall) {
    queueAction = 'suppress_dnc';
  } else if (transferRequested) {
    queueAction = 'escalate_human_callback';
  } else if (classification === 'HOT') {
    queueAction = 'priority_hot_followup';
  } else if (callbackRequested || classification === 'FOLLOW_UP') {
    queueAction = 'schedule_callback';
  } else if (classification === 'WARM') {
    queueAction = 'warm_nurture_followup';
  }

  return {
    workflow: 'lead_followup',
    classification: doNotCall ? 'DO_NOT_CALL' : classification,
    doNotCall,
    whatsappConsent,
    callbackRequested: doNotCall ? false : callbackRequested,
    transferRequested,
    queueAction,
    nextAction: doNotCall ? 'Do not contact — suppressed by caller request.' : String(analysis?.next_action || '').trim()
  };
}

/**
 * Mirrors Workflow C (`Calling-Studio-Appointment-Request.json`):
 * Appointments extracted from AI calls are NEVER auto-confirmed (`site_visit_confirmed: false`).
 */
export function evaluateAppointmentRequestWorkflow({ appointment = null, extracted = {} } = {}) {
  const requested = Boolean(appointment || extracted?.siteVisitRequested);
  if (!requested) {
    return { workflow: 'appointment_request', requested: false, siteVisitConfirmed: false, verificationStatus: 'not_requested' };
  }
  return {
    workflow: 'appointment_request',
    requested: true,
    siteVisitConfirmed: false,
    appointmentId: appointment?.appointmentId || '',
    requestedTime: appointment?.requestedTime || extracted?.analysis?.preferred_visit_time || 'Time to be confirmed by coordinator',
    verificationStatus: appointment?.status === 'confirmed'
      ? 'confirmed_by_team'
      : 'pending_human_coordinator_confirmation'
  };
}

/**
 * Mirrors Workflow D (`Calling-Studio-Campaign-Analytics.json`):
 * Produces deterministic campaign outcome telemetry for outbound campaign calls.
 */
export function evaluateCampaignOutcomeWorkflow({ call = null, extracted = {} } = {}) {
  if (!call?.campaignId) {
    return { workflow: 'campaign_analytics', tracked: false, reason: 'not_a_campaign_call' };
  }
  const status = String(call.status || '').toLowerCase();
  const classification = String(extracted?.classification || call.interestClassification || 'UNKNOWN').toUpperCase();
  let outcome = status || 'logged';
  if (status === 'completed') {
    if (classification === 'DO_NOT_CALL') outcome = 'completed_dnc';
    else if (classification === 'HOT') outcome = 'completed_hot';
    else if (classification === 'WARM') outcome = 'completed_warm';
    else if (classification === 'NEEDS_HUMAN') outcome = 'completed_needs_human';
    else if (classification === 'NOT_INTERESTED' || classification === 'COLD') outcome = 'completed_not_interested';
    else outcome = 'completed_unknown';
  }
  return {
    workflow: 'campaign_analytics',
    tracked: true,
    campaignId: call.campaignId,
    callId: call.callId,
    status,
    interestLevel: classification,
    durationSeconds: Number(call.durationSeconds || 0),
    outcome
  };
}

/**
 * Executes all native post-call workflow logic idempotently and logs a single persistent
 * CallEvent summary. Never throws or loses the call record if an optional workflow step fails.
 */
export async function executeNativePostCallWorkflows({
  store,
  call,
  customer = null,
  lead = null,
  appointment = null,
  extracted = {},
  summaryRes = null,
  source = 'native_backend'
} = {}) {
  const results = {
    mode: 'native_backend',
    executedAt: new Date().toISOString(),
    callAnalysis: {
      analysisStatus: summaryRes?.summary?.analysisStatus || 'Pending',
      summaryId: summaryRes?.summary?.summaryId || '',
      ok: Boolean(summaryRes?.ok !== false)
    },
    leadFollowup: null,
    appointmentRequest: null,
    campaignAnalytics: null
  };

  try {
    results.leadFollowup = evaluateLeadFollowupWorkflow({
      call,
      lead: summaryRes?.lead || lead,
      extracted,
      summaryDoc: summaryRes?.summary || null
    });

    if (results.leadFollowup.doNotCall && (summaryRes?.lead?.leadId || lead?.leadId)) {
      const targetLeadId = summaryRes?.lead?.leadId || lead?.leadId;
      await store.updateLead?.(targetLeadId, {
        doNotCall: true,
        whatsappConsent: false,
        followUpStatus: 'suppressed_dnc'
      }).catch(() => {});
    }

    results.appointmentRequest = evaluateAppointmentRequestWorkflow({
      appointment: summaryRes?.appointment || appointment,
      extracted
    });

    results.campaignAnalytics = evaluateCampaignOutcomeWorkflow({
      call,
      extracted
    });

    if (typeof store?.createCallEvent === 'function' && call?.callId) {
      await store.createCallEvent({
        callId: call.callId,
        interactionId: call.interactionId || '',
        attemptId: call.attemptId || '',
        customerId: customer?.customerId || call.customerId || '',
        eventType: 'native_workflow_executed',
        source,
        status: 'processed',
        metadata: {
          mode: 'native_backend',
          workflows: NATIVE_WORKFLOW_DEFINITIONS,
          analysisStatus: results.callAnalysis.analysisStatus,
          queueAction: results.leadFollowup.queueAction,
          whatsappConsent: results.leadFollowup.whatsappConsent,
          appointmentStatus: results.appointmentRequest.verificationStatus,
          campaignOutcome: results.campaignAnalytics.tracked ? results.campaignAnalytics.outcome : ''
        }
      }).catch(() => {});
    }
  } catch (err) {
    results.error = err?.message || 'Native post-call workflow evaluation error';
  }

  return results;
}
