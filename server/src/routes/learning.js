import { Router } from 'express';
import { requireAuth, requireRole, validateZod } from '../middleware/auth.js';
import { applyProposalGroupSchema, ignoreProposalGroupSchema, reviewProposalSchema } from '../validation/schemas.js';

function otherCompanyNames(store, companyCtx) {
  try {
    const activeId = typeof store.activeCompanyId === 'function' ? store.activeCompanyId() : companyCtx?.companyId;
    return (store.registry?.list?.() || [])
      .filter((c) => c.companyId !== activeId)
      .map((c) => c.name)
      .filter(Boolean);
  } catch {
    return [];
  }
}
import {
  applyProposalGroupToDraft,
  generateCallImprovementProposal,
  groupAndPaginateProposals,
  ignoreProposalGroup,
  reviewImprovementProposal
} from '../services/learning.js';

export function createLearningRouter({ config, store }) {
  const router = Router();
  const auth = requireAuth(config, store);

  router.get('/learning/proposals', auth, async (req, res) => {
    const filters = {};
    if (req.query.status) filters.status = String(req.query.status);
    if (req.query.callId) filters.callId = String(req.query.callId);
    const proposals = await store.listPromptProposals(filters);
    res.json({ proposals });
  });

  router.get('/learning/proposals/grouped', auth, async (req, res) => {
    const proposals = await store.listPromptProposals({});
    const companyCtx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
    const grouped = groupAndPaginateProposals(proposals, {
      status: req.query.status ? String(req.query.status) : 'pending',
      q: req.query.q ? String(req.query.q) : '',
      page: req.query.page,
      limit: req.query.limit || 10,
      companyName: companyCtx?.name || 'the company',
      otherCompanyNames: otherCompanyNames(store, companyCtx)
    });
    res.json(grouped);
  });

  router.post('/learning/proposals/apply-group', auth, requireRole('admin', 'manager'), validateZod(applyProposalGroupSchema), async (req, res) => {
    try {
      const companyCtx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
      const result = await applyProposalGroupToDraft({
        store,
        proposalIds: req.validated.proposalIds,
        editedSuggestion: req.validated.editedSuggestion,
        agentId: req.validated.agentId,
        scriptId: req.validated.scriptId,
        reviewNotes: req.validated.reviewNotes,
        user: req.user,
        companyName: companyCtx?.name || 'the company',
        otherCompanyNames: otherCompanyNames(store, companyCtx)
      });
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 400).json({
        error: err?.message || 'Unable to apply suggestion to draft.',
        code: err?.code || 'APPLY_SUGGESTION_FAILED'
      });
    }
  });

  router.post('/learning/proposals/ignore-group', auth, requireRole('admin', 'manager'), validateZod(ignoreProposalGroupSchema), async (req, res) => {
    try {
      const result = await ignoreProposalGroup({
        store,
        proposalIds: req.validated.proposalIds,
        reviewNotes: req.validated.reviewNotes,
        user: req.user
      });
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err?.message || 'Unable to ignore suggestions.' });
    }
  });

  router.post('/calls/:id/generate-proposal', auth, async (req, res) => {
    const call = await store.getCall(req.params.id);
    if (!call) {
      return res.status(404).json({ error: 'Call record not found.' });
    }
    const force = req.body?.force !== false;
    const proposal = await generateCallImprovementProposal({ config, store, call, force });
    return res.status(201).json({ proposal });
  });

  router.patch('/learning/proposals/:proposalId', auth, requireRole('admin', 'manager'), validateZod(reviewProposalSchema), async (req, res) => {
    try {
      const result = await reviewImprovementProposal({
        store,
        proposalId: req.params.proposalId,
        user: req.user,
        input: req.validated
      });
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err?.message || 'Unable to update proposal.' });
    }
  });

  return router;
}

