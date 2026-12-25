import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

/**
 * Canonical phone number normalization for consistent Customer / Lead / AgentMemory lookup
 * across E.164 (+91...), 0-prefixed Indian mobile numbers, and 10-digit local inputs.
 */
export function normalizePhoneNumber(raw) {
  const input = String(raw || '').trim();
  if (!input) return '';

  const hasPlus = input.startsWith('+');
  const digits = input.replace(/\D/g, '');
  if (!digits) return '';

  if (hasPlus) {
    if (digits.startsWith('91') && digits.length === 12) return `+${digits}`;
    return `+${digits}`;
  }

  // Indian standard forms: 10 digits (6-9xxx), 0 + 10 digits, or 91 + 10 digits
  if (digits.length === 10 && /^[6-9]/.test(digits)) {
    return `+91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('0') && /^0[6-9]/.test(digits)) {
    return `+91${digits.slice(1)}`;
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    return `+${digits}`;
  }

  return digits;
}

// Existing CRM imports accept more formats. Use strict parsing at the dial boundary
// and when deciding whether a stored record belongs to that dialable number.
export function normalizeOutboundPhone(raw) {
  const input = String(raw ?? '').trim();
  if (!input || !/^[+\d\s().-]+$/.test(input)) return '';
  const digits = input.replace(/\D/g, '');
  const candidate = !input.startsWith('+') && /^91\d{10}$/.test(digits) ? `+${digits}` : input;
  const phone = parsePhoneNumberFromString(candidate, { defaultCountry: 'IN', extract: false });
  return phone?.isValid() && !phone.ext ? phone.number : '';
}

export function outboundRecordPhone(record) {
  // A stale indexed value must never transfer consent or DNC to a different number.
  return normalizeOutboundPhone(String(record?.phone ?? '').trim() || record?.normalizedPhone);
}

export function isValidPhoneNumber(raw) {
  const normalized = normalizePhoneNumber(raw);
  const digits = normalized.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15;
}

export function phonesMatch(a, b) {
  const na = normalizePhoneNumber(a);
  const nb = normalizePhoneNumber(b);
  if (!na || !nb) return false;
  return na === nb;
}

export function maskPhoneNumber(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (clean.length <= 4) return '****';
  return `${clean.slice(0, Math.min(4, clean.length - 4))}****${clean.slice(-4)}`;
}

export function maskPhoneForRole(raw, role) {
  if (!raw) return '';
  if (role === 'admin' || role === 'manager') return String(raw);
  return maskPhoneNumber(raw);
}


