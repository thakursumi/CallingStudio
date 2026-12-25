const token = (value) => String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');

export function storedCallRestriction(record) {
  if (!record) return '';
  const basis = token(record.consentBasis);
  if (/^(?:revoked|consent_revoked|permission_revoked|customer_revoked_consent)(?:_|$)/.test(basis)) {
    return 'revoked';
  }
  if (
    ['true', '1', 'yes'].includes(token(record.doNotCall)) ||
    token(record.classification) === 'do_not_call' ||
    /^(?:customer_opted_out|opted_out|do_not_call)(?:_|$)/.test(basis)
  ) {
    return 'opted_out';
  }
  return '';
}

export function hasDocumentedCallConsent(lead) {
  if (!lead || lead.isSample || lead.archived || storedCallRestriction(lead)) return false;
  const basis = String(lead.consentBasis || '').toLowerCase();
  // Legacy lead notes sometimes describe a call or an analysis rather than a grant of permission.
  if (/\b(?:pending|unknown|unverified|awaiting|denied|refused|withdrawn|revoked|sample|need|needs|requires|not|never)\b|(?:no|without)\s+(?:recorded\s+)?(?:consent|permission)|opt[\s-]*out/.test(basis.replace(/_/g, ' '))) {
    return false;
  }
  return /\b(?:opt[\s-]*in|opted[\s-]*in|(?:inbound|submitted|web|website|customer) (?:enquiry|inquiry)|requested a call|agreed to (?:be called|receive calls)|(?:documented|explicit|recorded|written|verbal|verified) (?:calling )?(?:consent|permission)|(?:consent|permission) (?:received|documented|recorded|verified|granted|obtained|given|provided|confirmed))\b/.test(basis);
}

export function optOutFields(id, recordedAt) {
  return { outboundOptOutId: id, outboundOptOutAt: recordedAt };
}
