import { z } from 'zod';

export const BRANDING_RECORD_KIND = 'installation_branding';
export const BRANDING_RECORD_ID = 'default';

export const DEFAULT_BRANDING = Object.freeze({
  appName: 'Calling Studio',
  tagline: 'AI Calling Studio',
  logoUrl: '',
  faviconUrl: '',
  brandPrimaryColor: '#0f766e',
  loginSubtitle: '',
  supportEmail: '',
  supportPhone: '',
  footerText: '',
  exportPrefix: 'calling-studio'
});

function isSafeBrandUrl(value) {
  const s = String(value || '').trim();
  if (!s) return true;
  if (s.startsWith('/') && !s.startsWith('//')) return true;
  try {
    const parsed = new URL(s);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export const brandingUpdateSchema = z.object({
  appName: z.string().trim().min(1).max(60).optional(),
  tagline: z.string().trim().max(80).optional(),
  logoUrl: z.string().trim().max(500).refine(isSafeBrandUrl, 'Logo URL must be https://, http://, or a relative /path.').optional(),
  faviconUrl: z.string().trim().max(500).refine(isSafeBrandUrl, 'Favicon URL must be https://, http://, or a relative /path.').optional(),
  brandPrimaryColor: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Use a 6-digit hex color like #0f766e.').optional(),
  loginSubtitle: z.string().trim().max(240).optional(),
  supportEmail: z.string().trim().max(120).refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Enter a valid support email.').optional(),
  supportPhone: z.string().trim().max(40).optional(),
  footerText: z.string().trim().max(160).optional(),
  exportPrefix: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,40}$/i, 'Export prefix must use letters, digits, or hyphens only.').optional()
}).strict();

export function normalizeBranding(raw = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    appName: String(src.appName || '').trim() || DEFAULT_BRANDING.appName,
    tagline: typeof src.tagline === 'string' && src.tagline.trim() ? src.tagline.trim() : DEFAULT_BRANDING.tagline,
    logoUrl: isSafeBrandUrl(src.logoUrl) ? String(src.logoUrl || '').trim() : '',
    faviconUrl: isSafeBrandUrl(src.faviconUrl) ? String(src.faviconUrl || '').trim() : '',
    brandPrimaryColor: /^#[0-9a-fA-F]{6}$/.test(String(src.brandPrimaryColor || '').trim())
      ? String(src.brandPrimaryColor).trim()
      : DEFAULT_BRANDING.brandPrimaryColor,
    loginSubtitle: String(src.loginSubtitle || '').trim().slice(0, 240),
    supportEmail: String(src.supportEmail || '').trim().slice(0, 120),
    supportPhone: String(src.supportPhone || '').trim().slice(0, 40),
    footerText: String(src.footerText || '').trim().slice(0, 160),
    exportPrefix: /^[a-z0-9][a-z0-9-]{0,40}$/i.test(String(src.exportPrefix || '').trim())
      ? String(src.exportPrefix).trim().toLowerCase()
      : DEFAULT_BRANDING.exportPrefix
  };
}

export async function getInstallationBranding(store) {
  if (!store || typeof store.getPlatformRecord !== 'function') {
    return { ...DEFAULT_BRANDING };
  }
  const rec = await store.getPlatformRecord(BRANDING_RECORD_KIND, BRANDING_RECORD_ID).catch(() => null);
  return normalizeBranding(rec?.value || null);
}

export async function saveInstallationBranding(store, patch = {}, { updatedBy = '' } = {}) {
  const prior = await store.getPlatformRecord(BRANDING_RECORD_KIND, BRANDING_RECORD_ID).catch(() => null);
  const next = normalizeBranding({ ...(prior?.value || DEFAULT_BRANDING), ...patch });
  await store.savePlatformRecord(
    BRANDING_RECORD_KIND,
    BRANDING_RECORD_ID,
    '',
    { ...next, updatedBy: String(updatedBy || ''), updatedAt: new Date().toISOString() },
    prior?.revision || 0
  );
  return next;
}
