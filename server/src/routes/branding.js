import { Router } from 'express';
import { requireAuth, requireRole, requireWorkspaceAdminSession, validateZod } from '../middleware/auth.js';
import { brandingUpdateSchema, getInstallationBranding, saveInstallationBranding } from '../services/branding.js';
import { writePlatformAudit } from '../services/platformAudit.js';

export function createBrandingRouter({ config, baseStore, store }) {
  const router = Router();
  const auth = requireAuth(config, store);
  const adminOnly = requireRole('admin');
  const workspaceAdminOnly = requireWorkspaceAdminSession(config, store);

  // Public read-only display metadata (no secrets/PII) so login & favicon render client branding before sign-in.
  router.get('/', async (_req, res) => {
    const branding = await getInstallationBranding(baseStore);
    return res.json({ branding });
  });

  // Only an unlocked installation administrator may change installation-wide branding.
  router.put('/', auth, adminOnly, workspaceAdminOnly, validateZod(brandingUpdateSchema), async (req, res) => {
    const branding = await saveInstallationBranding(baseStore, req.validated, {
      updatedBy: req.user?.email || req.user?.userId || 'admin'
    });
    await writePlatformAudit(store, config, req.user, {
      action: 'installation.branding_updated',
      companyId: req.companyId || '',
      resource: 'installation_branding',
      changes: { fields: Object.keys(req.validated || {}) }
    }).catch(() => {});
    return res.json({ ok: true, branding });
  });

  return router;
}
