import { randomUUID } from 'node:crypto';
import { platformError } from './platformPolicy.js';

export const DEFAULT_SHARED_LINE_LEASE_TTL_MS = 180_000;
export const DEFAULT_SHARED_LINE_HEARTBEAT_MS = 30_000;

export function leaseOptionsForProviderConfig(providerConfig = {}) {
  return {
    accountId: String(providerConfig?.customerAccountId || providerConfig?.sarvamCustomerAccountId || '').trim(),
    callingNumber: String(providerConfig?.sarvamAgentPhoneNumber || providerConfig?.telephonyCallerId || '').trim(),
    deploymentId: String(providerConfig?.samvaadExpectedDeploymentId || '').trim()
  };
}

export function buildSharedLineLeaseId({ accountId = '', callingNumber = '', deploymentId = '', scopeKey = '' } = {}) {
  if (scopeKey) {
    return String(scopeKey).replace(/[^a-zA-Z0-9:_+-]/g, '_').slice(0, 120);
  }
  const cleanAccount = String(accountId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanTarget = String(callingNumber || deploymentId || '').trim().replace(/[^a-zA-Z0-9+_-]/g, '_');
  if (cleanAccount && cleanTarget) return `shared_voice_line:${cleanAccount}:${cleanTarget}`;
  if (cleanTarget) return `shared_voice_line:${cleanTarget}`;
  return 'shared_voice_line';
}

/**
 * MongoDB-backed distributed lease for mutations to shared provider drafts and live deployments.
 * Uses optimistic CAS revision checks, a 3-minute default TTL (covering slow provider commits),
 * periodic heartbeat renewal, and holder-checked release so stale workers cannot clobber newer locks.
 */
export async function withSharedLineLease(store, work, options = {}) {
  if (!store?.getPlatformRecord || !store?.savePlatformRecord) return work();
  const kind = 'operation_lease';
  const id = buildSharedLineLeaseId(options);
  const ttlMs = Math.max(15_000, Number(options.ttlMs) || Number(process.env.SHARED_LINE_LEASE_TTL_MS) || DEFAULT_SHARED_LINE_LEASE_TTL_MS);
  const heartbeatMs = Math.max(5_000, Math.min(Math.floor(ttlMs / 3), Number(options.heartbeatMs) || DEFAULT_SHARED_LINE_HEARTBEAT_MS));
  const now = Date.now();
  const prior = await store.getPlatformRecord(kind, id);
  const priorExpiresMs = Date.parse(prior?.value?.expiresAt || '');
  if (Number.isFinite(priorExpiresMs) && priorExpiresMs > now && prior?.value?.holder) {
    throw platformError('Another update to the shared line is in progress.', 409, 'SHARED_LINE_BUSY');
  }

  const holder = randomUUID();
  const acquiredAt = new Date(now).toISOString();
  let currentRevision = prior?.revision || 0;
  let leaseLost = false;
  try {
    const acquired = await store.savePlatformRecord(kind, id, '', {
      holder,
      scopeKey: id,
      acquiredAt,
      heartbeatAt: acquiredAt,
      expiresAt: new Date(now + ttlMs).toISOString(),
      releasedAt: ''
    }, currentRevision);
    currentRevision = acquired?.revision ?? (currentRevision + 1);
  } catch (error) {
    if (error?.code === 'PLATFORM_RECORD_CONFLICT') {
      throw platformError('Another update to the shared line is in progress.', 409, 'SHARED_LINE_BUSY');
    }
    throw error;
  }

  let renewing = false;
  const heartbeat = setInterval(async () => {
    if (renewing || leaseLost) return;
    renewing = true;
    try {
      const current = await store.getPlatformRecord(kind, id).catch(() => null);
      if (!current || current.value?.holder !== holder) {
        leaseLost = true;
        return;
      }
      const tickIso = new Date().toISOString();
      const updated = await store.savePlatformRecord(kind, id, '', {
        ...current.value,
        heartbeatAt: tickIso,
        expiresAt: new Date(Date.now() + ttlMs).toISOString()
      }, current.revision);
      currentRevision = updated?.revision ?? (current.revision + 1);
    } catch (err) {
      if (err?.code === 'PLATFORM_RECORD_CONFLICT') {
        leaseLost = true;
      }
    } finally {
      renewing = false;
    }
  }, heartbeatMs);
  heartbeat.unref?.();

  try {
    return await work({
      leaseId: id,
      holder,
      isLeaseLost: () => leaseLost
    });
  } finally {
    clearInterval(heartbeat);
    try {
      const current = await store.getPlatformRecord(kind, id).catch(() => null);
      if (current && current.value?.holder === holder) {
        await store.savePlatformRecord(kind, id, '', {
          ...current.value,
          holder: '',
          expiresAt: '',
          releasedAt: new Date().toISOString()
        }, current.revision).catch(() => {});
      }
    } catch {
      // Never mask the primary operation result; TTL guarantees eventual recovery if DB drops during release.
    }
  }
}
