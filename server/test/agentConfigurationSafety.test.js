import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectCompanyAgentIdentity } from '../src/services/companyAgentIdentity.js';
import { createOutboundCallAttemptGuard, getTelephonyStatus } from '../src/services/telephony.js';

const config = {
  samvaadApiKey: 'key', sarvamAnalyticsApiKey: '', sarvamOrgId: 'org', sarvamWorkspaceId: 'workspace',
  samvaadExpectedAppId: 'app', samvaadExpectedDeploymentId: 'deployment', sarvamConnectionId: 'connection',
  sarvamAgentPhoneNumber: '+14155550100',
  sarvamAppVersion: 41, samvaadApiKeyVar: 'SAMVAAD_API_KEY', callingHoursStart: '09:30', callingHoursEnd: '19:00', callingHoursTimezone: 'Asia/Kolkata'
};

test('provider script identity check rejects retired prompts and cross-company names', () => {
  const company = {
    companyId: 'almost', name: 'Almost Done', agentName: 'Vidhi',
    knownCompanyIdentities: [
      { companyId: 'm2w', name: 'M2W Realty', identityAliases: ['Bambora Farms'] },
      { companyId: 'pr', name: 'PR Sparkz' }
    ]
  };
  assert.equal(inspectCompanyAgentIdentity({
    company,
    agent: { business: 'Almost Done', assistantName: 'Vidhi', systemPrompt: 'You are Vidhi for Almost Done.' },
    version: { editedConfig: { business: 'Almost Done', assistantName: 'Vidhi', systemPrompt: 'Use approved marketing information.' } }
  }).ok, true);

  const retired = inspectCompanyAgentIdentity({ company, agent: { business: 'Almost Done', assistantName: 'Vidhi' }, version: { editedConfig: { systemPrompt: 'You are Vidhi for M2W Realty and Bambora Farms.' } } });
  assert.equal(retired.ok, false);
  assert.equal(retired.code, 'RETIRED_COMPANY_IDENTITY');

  const mismatch = inspectCompanyAgentIdentity({ company, agent: { business: 'Almost Done', assistantName: 'Vidhi' }, version: { editedConfig: { business: 'Oops! We Did It', assistantName: 'Priya' } } });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'COMPANY_IDENTITY_MISMATCH');
});

test('provider identity check permits a selected company alias and rejects other company identities', () => {
  const company = {
    companyId: 'm2w', name: 'M2W Realty', agentName: 'Priya', identityAliases: ['Bambora Farms'],
    knownCompanyIdentities: [
      { companyId: 'm2w', name: 'M2W Realty', identityAliases: ['Bambora Farms'] },
      { companyId: 'pr', name: 'PR Sparkz' },
      { companyId: 'oops', name: 'Oops! We Did It' }
    ]
  };
  const legitimate = inspectCompanyAgentIdentity({
    company,
    agent: { business: 'M2W Realty', assistantName: 'Priya', systemPrompt: 'You are Priya for M2W Realty.' },
    version: { editedConfig: { business: 'M2W Realty', assistantName: 'Priya', name: 'Bambora Farms Sales Agent', systemPrompt: 'Use approved M2W Realty and Bambora Farms information.' } }
  });
  assert.equal(legitimate.ok, true);
  assert.equal(legitimate.retiredBrandFound, false);

  const contaminated = inspectCompanyAgentIdentity({
    company,
    agent: { business: 'M2W Realty', assistantName: 'Priya' },
    version: { editedConfig: { business: 'M2W Realty', assistantName: 'Priya', systemPrompt: 'M2W Realty agent for PR Sparkz.' } }
  });
  assert.equal(contaminated.ok, false);
  assert.equal(contaminated.code, 'RETIRED_COMPANY_IDENTITY');
});

test('telephony readiness stays blocked until the current company script identity is verified', () => {
  const voiceStatus = {
    verified: true, outboundReady: true, deploymentStatus: 'active', isPhoneMatched: true,
    appId: 'app', deploymentId: 'deployment', connectionId: 'connection', appVersion: 41
  };
  const blocked = getTelephonyStatus(config, {
    liveCompanyId: 'company-m2w', sarvamVoiceStatus: voiceStatus, sarvamBillingStatus: { state: 'available' }
  });
  assert.equal(blocked.verified, true, 'provider connection and live script identity are reported separately');
  assert.equal(blocked.outboundReady, false);
  assert.equal(blocked.inboundActive, false);
  assert.equal(createOutboundCallAttemptGuard(config, {
    liveCompanyId: 'company-m2w', sarvamVoiceStatus: voiceStatus, sarvamBillingStatus: { state: 'available' }
  }).code, 'LIVE_SCRIPT_IDENTITY_UNVERIFIED');

  const ready = getTelephonyStatus(config, {
    liveCompanyId: 'company-m2w',
    liveScriptIdentityVerified: true,
    liveScriptIdentityCompanyId: 'company-m2w',
    liveScriptIdentityVersionId: 'ver-oops-v4',
    sarvamVoiceStatus: voiceStatus,
    sarvamBillingStatus: { state: 'available' }
  });
  assert.equal(ready.outboundReady, true);
  assert.equal(ready.inboundActive, true);
});

test('customer account readiness requires a verified company script and available provider credits', () => {
  const customerConfig = { ...config, providerAccountMode: 'customer_account' };
  const settings = {
    sarvamVoiceStatus: {
      verified: true, outboundReady: true, deploymentStatus: 'active', isPhoneMatched: true,
      appId: 'app', deploymentId: 'deployment', connectionId: 'connection', appVersion: 41,
      agentPhoneNumber: '+14155550100'
    },
    publishedCompanyScriptStatus: {
      ready: true, published: true, identityVerified: true, workspaceVerified: true,
      versionId: 'ver-m2w-v47', appVersion: 46
    },
    sarvamBillingStatus: { state: 'blocked', httpStatus: 402, observedAt: '2026-12-24T06:49:29.464Z' }
  };
  const blocked = getTelephonyStatus(customerConfig, settings);
  assert.equal(blocked.outboundReady, false);
  assert.equal(blocked.creditBlocker, 'Sarvam credits or billing activation are required (HTTP 402).');
  assert.equal(createOutboundCallAttemptGuard(customerConfig, settings).code, 'SARVAM_CREDITS_REQUIRED');

  settings.sarvamBillingStatus = { state: 'available' };
  assert.equal(getTelephonyStatus(customerConfig, settings).outboundReady, true);
});
