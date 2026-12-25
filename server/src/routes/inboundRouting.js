import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole, requireWorkspaceAdminSession, validateZod } from '../middleware/auth.js';
import {
  activateDefaultIncomingCompany,
  getInboundRoutingStatus,
  reconcileInboundRouting,
  setCompanyInboundAuthorization
} from '../services/inboundRouting.js';

const activateSchema = z.object({
  companyId: z.string().trim().min(1).max(120),
  confirm: z.literal(true)
});

const authorizationSchema = z.object({
  companyId: z.string().trim().min(1).max(120),
  authorized: z.boolean()
});

export function createInboundRoutingRouter({ config, baseStore, store, registry }) {
  const router = Router();
  const auth = requireAuth(config, store);
  const workspaceAdminOnly = requireWorkspaceAdminSession(config, store);
  const adminOnly = requireRole('admin');

  // Non-mutating summary for the top-navigation workspace dropdown (admin only; no secrets).
  router.get('/summary', auth, adminOnly, async (_req, res) => {
    try {
      const status = await getInboundRoutingStatus({ config, baseStore, registry, verifyWithProvider: false });
      return res.json({
        ok: true,
        dbReady: status.dbReady,
        callingNumber: status.provider?.callingNumber || '',
        providerConnected: Boolean(status.provider?.connected),
        deploymentId: status.provider?.deploymentId || '',
        lastVerifiedAt: status.route?.lastVerifiedAt || '',
        defaultCompanyId: status.activeCompany?.companyId || status.route?.defaultCompanyId || '',
        defaultCompanyName: status.activeCompany?.name || status.route?.defaultCompanyName || '',
        routePersisted: Boolean(status.route?.persisted),
        companies: (status.companies || []).map((c) => ({
          companyId: c.companyId,
          name: c.name,
          authorized: Boolean(c.authorized),
          isDefaultIncoming: Boolean(c.isDefaultIncoming),
          isVerifiedActive: Boolean(c.isVerifiedActive),
          routingStatus: c.routingStatus,
          routingStatusLabel: c.routingStatusLabel,
          eligibleToActivate: Boolean(c.eligibleToActivate),
          assistantName: c.assistantName || '',
          scriptLabel: c.scriptLabel || '',
          appVersion: c.appVersion ?? null,
          blockerReason: c.blockerReason || ''
        }))
      });
    } catch (err) {
      return res.status(err?.statusCode || 500).json({
        ok: false,
        error: err?.message || 'Could not load incoming routing summary.',
        code: err?.code || 'INBOUND_ROUTING_SUMMARY_FAILED'
      });
    }
  });

  router.get('/status', auth, workspaceAdminOnly, adminOnly, async (req, res) => {
    try {
      const verify = req.query.verify === '1' || req.query.verify === 'true';
      const status = await getInboundRoutingStatus({ config, baseStore, registry, verifyWithProvider: verify });
      return res.json(status);
    } catch (err) {
      return res.status(err?.statusCode || 500).json({
        ok: false,
        error: err?.message || 'Could not load inbound call routing status.',
        code: err?.code || 'INBOUND_ROUTING_STATUS_FAILED'
      });
    }
  });

  router.post('/reconcile', auth, workspaceAdminOnly, adminOnly, async (_req, res) => {
    try {
      const status = await reconcileInboundRouting({ config, baseStore, registry });
      return res.json(status);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        error: err?.message || 'Could not reconcile live Sarvam inbound routing.',
        code: err?.code || 'INBOUND_ROUTING_RECONCILE_FAILED'
      });
    }
  });

  router.post('/activate', auth, workspaceAdminOnly, adminOnly, validateZod(activateSchema), async (req, res) => {
    try {
      const result = await activateDefaultIncomingCompany({
        config,
        baseStore,
        registry,
        companyId: req.validated.companyId,
        confirm: req.validated.confirm,
        actor: req.user
      });
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        error: err?.message || 'Could not activate Default Incoming Company.',
        code: err?.code || 'INBOUND_ACTIVATION_FAILED',
        steps: err?.steps || [],
        previousPreserved: Boolean(err?.previousPreserved),
        observedAppVersion: err?.observedAppVersion ?? null
      });
    }
  });

  router.patch('/authorization', auth, workspaceAdminOnly, adminOnly, validateZod(authorizationSchema), async (req, res) => {
    try {
      const status = await setCompanyInboundAuthorization({
        config,
        baseStore,
        registry,
        companyId: req.validated.companyId,
        authorized: req.validated.authorized,
        actor: req.user
      });
      return res.json(status);
    } catch (err) {
      return res.status(err?.statusCode || 500).json({
        ok: false,
        error: err?.message || 'Could not update calling number authorization.',
        code: err?.code || 'INBOUND_AUTH_UPDATE_FAILED'
      });
    }
  });

  return router;
}
