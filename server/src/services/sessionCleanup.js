/**
 * Safe expired workspace_admin_session inspector & cleanup helper (ISSUE-020).
 *
 * `platformrecords` is a mixed-purpose collection storing customer accounts, integrations,
 * inbound routing, leases, migrations, and sessions — NEVER attach an unfiltered TTL index to it.
 * This helper strictly targets `kind === 'workspace_admin_session'` rows whose `expiresAt`
 * is strictly in the past beyond `graceMs`, preserving every active session and non-session record.
 */
export async function pruneExpiredWorkspaceAdminSessions(
  store,
  { dryRun = true, graceMs = 24 * 60 * 60_000, nowMs = Date.now(), Models = null } = {}
) {
  if (!store || typeof store.listPlatformRecords !== 'function') {
    return { ok: false, error: 'Store does not support platformrecords listing.', deletedCount: 0, candidates: [] };
  }
  const rows = await store.listPlatformRecords('workspace_admin_session', { limit: 5000 });
  const cutoffMs = nowMs - Math.max(0, Number(graceMs) || 0);

  const active = [];
  const withinGrace = [];
  const candidates = [];
  for (const row of rows) {
    if (row?.kind && row.kind !== 'workspace_admin_session') continue;
    const expMs = Date.parse(row?.value?.expiresAt || '');
    if (!Number.isFinite(expMs) || (row?.value?.status === 'active' && expMs > nowMs)) {
      active.push(row.recordId);
      continue;
    }
    if (expMs > cutoffMs) {
      withinGrace.push(row.recordId);
      continue;
    }
    candidates.push({
      recordId: row.recordId,
      companyId: row.companyId || '',
      expiresAt: row.value?.expiresAt || '',
      status: row.value?.status || ''
    });
  }

  if (dryRun || candidates.length === 0) {
    return {
      ok: true,
      dryRun: true,
      totalSessions: rows.length,
      activeCount: active.length,
      withinGraceCount: withinGrace.length,
      expiredCandidateCount: candidates.length,
      deletedCount: 0,
      candidates
    };
  }

  let deletedCount = 0;
  if (Models?.PlatformRecord) {
    const ids = candidates.map((c) => c.recordId);
    const del = await Models.PlatformRecord.deleteMany({
      kind: 'workspace_admin_session',
      recordId: { $in: ids },
      'value.expiresAt': { $lt: new Date(cutoffMs).toISOString() }
    });
    deletedCount = Number(del?.deletedCount || 0);
  } else if (typeof store.deletePlatformRecord === 'function') {
    for (const c of candidates) {
      const removed = await store.deletePlatformRecord('workspace_admin_session', c.recordId).catch(() => false);
      if (removed) deletedCount += 1;
    }
  } else {
    return {
      ok: false,
      dryRun: false,
      error: 'Store does not support scoped deletion; pass Models.PlatformRecord or deletePlatformRecord.',
      totalSessions: rows.length,
      activeCount: active.length,
      withinGraceCount: withinGrace.length,
      expiredCandidateCount: candidates.length,
      deletedCount: 0,
      candidates
    };
  }

  return {
    ok: true,
    dryRun: false,
    totalSessions: rows.length,
    activeCount: active.length,
    withinGraceCount: withinGrace.length,
    expiredCandidateCount: candidates.length,
    deletedCount,
    candidates
  };
}
