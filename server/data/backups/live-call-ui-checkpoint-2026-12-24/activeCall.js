export const ACTIVE_CALL_STORAGE_KEY = 'm2w_active_outbound_call';
export const ACTIVE_CALL_EVENT = 'calling-studio:active-call';

function scopedActiveCallKey(companyId = '') {
  const clean = String(companyId || (typeof localStorage !== 'undefined' ? localStorage.getItem('m2w_company_id') : '') || '').trim();
  return clean ? `${ACTIVE_CALL_STORAGE_KEY}:${clean}` : ACTIVE_CALL_STORAGE_KEY;
}

export function readActiveCallMeta(companyId = '') {
  try {
    const key = scopedActiveCallKey(companyId);
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.callId) return null;
    if (parsed.savedAt && Date.now() - parsed.savedAt > 30 * 60 * 1000) {
      sessionStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveActiveCallMeta(meta, companyId = '') {
  let next = null;
  const key = scopedActiveCallKey(companyId || meta?.companyId || '');
  try {
    if (meta?.callId) {
      next = { ...meta, savedAt: Date.now() };
      sessionStorage.setItem(key, JSON.stringify(next));
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    next = meta?.callId ? { ...meta, savedAt: Date.now() } : null;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(ACTIVE_CALL_EVENT, { detail: next }));
  }
  return next;
}
