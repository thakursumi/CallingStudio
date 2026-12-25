import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCallOutcomeLabel, humanizeError } from '../../client/src/lib/friendlyErrors.js';
import { newOutboundReview, outboundDestination, outboundReviewReducer } from '../../client/src/lib/outboundForm.js';

test('outbound safeguards show the actual reason instead of a generic role error', () => {
  const dnc = humanizeError({
    status: 403,
    code: 'DNC_BLOCKED',
    message: 'Outbound call blocked: customer/lead is marked Do-Not-Call (DNC).'
  });
  assert.equal(dnc.title, 'Call blocked: Do Not Call preference');

  const consent = humanizeError({
    status: 403,
    code: 'CONSENT_REQUIRED',
    message: 'Outbound call blocked: documented lead consent is required.'
  });
  assert.equal(consent.title, 'Customer consent is required');

  const role = humanizeError({
    status: 403,
    code: 'ROLE_FORBIDDEN',
    message: 'Only authorised managers or administrators can perform this action.'
  });
  assert.equal(role.title, 'Permission required for this action');
});

test('Sarvam outbound rejection is shown with its provider reason and HTTP status', () => {
  const error = humanizeError({
    status: 502,
    code: 'SARVAM_OUTBOUND_FAILED',
    message: 'Sarvam Instant Outbound failed (HTTP 422): Destination is not enabled for this workspace.',
    payload: { httpStatus: 422 }
  });
  assert.equal(error.title, 'Sarvam could not start this call');
  assert.match(error.message, /Destination is not enabled for this workspace/);
  assert.match(error.actionHint, /HTTP 422/);

  const acceptedWithoutAttempt = humanizeError({
    status: 502,
    code: 'SARVAM_ACCEPTED_WITHOUT_ATTEMPT_ID',
    message: 'Sarvam accepted the outbound request but did not return an attempt_id.'
  });
  assert.equal(acceptedWithoutAttempt.title, 'Sarvam accepted the request; status is unconfirmed');
  assert.match(acceptedWithoutAttempt.actionHint, /Do not retry yet/);
});

test('call outcome labels distinguish provider acceptance and terminal telephony results', () => {
  assert.equal(formatCallOutcomeLabel({ status: 'initiated', interestClassification: 'HOT' }), 'Accepted · Awaiting Call Status');
  assert.equal(formatCallOutcomeLabel({ status: 'connected' }), 'Connected · In Progress');
  assert.equal(formatCallOutcomeLabel({ status: 'busy', interestClassification: 'HOT' }), 'Line Busy');
  assert.equal(formatCallOutcomeLabel({ status: 'no_answer' }), 'No Answer');
  assert.equal(formatCallOutcomeLabel({ status: 'failed' }), 'Call Failed');
});

test('changing the outbound destination resets consent and drops late DNC errors from the previous number', () => {
  let form = newOutboundReview('selected-lead');
  form = outboundReviewReducer(form, { type: 'confirm', checked: true });
  form = outboundReviewReducer(form, { type: 'evidence', field: 'reference', value: 'previous consent' });
  form = outboundReviewReducer(form, { type: 'callError', generation: 0, error: { title: 'Do Not Call' } });
  form = outboundReviewReducer(form, { type: 'destination', target: 'new-manual-number' });
  assert.equal(form.callError, null);
  assert.equal(form.confirmed, false);
  assert.equal(form.evidence.reference, '');
  assert.equal(form.check, null);

  const staleResult = { key: 'previous-number', result: { code: 'DNC_BLOCKED', eligible: false } };
  form = outboundReviewReducer(form, { type: 'checked', generation: 0, check: staleResult });
  form = outboundReviewReducer(form, { type: 'callError', generation: 0, error: { title: 'Do Not Call' } });
  assert.equal(form.check, null);
  assert.equal(form.callError, null);
  const currentResult = { key: 'current-number', result: { code: 'CONSENT_REQUIRED', eligible: false } };
  form = outboundReviewReducer(form, { type: 'checked', generation: 1, check: currentResult });
  assert.deepEqual(form.check, currentResult);
  assert.deepEqual(outboundDestination('', ' 98123 40004 '), { phone: '98123 40004' });
  assert.deepEqual(outboundDestination('lead-only', '98123 40004'), { leadId: 'lead-only' });
});
