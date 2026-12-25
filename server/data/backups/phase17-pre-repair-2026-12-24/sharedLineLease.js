import { randomUUID } from 'node:crypto';
import { platformError } from './platformPolicy.js';

export async function withSharedLineLease(store, work) {
  if (!store.getPlatformRecord || !store.savePlatformRecord) return work();
  const kind = 'operation_lease';
  const id = 'shared_voice_line';
  const prior = await store.getPlatformRecord(kind, id);
  if (Date.parse(prior?.value?.expiresAt || '') > Date.now()) {
    throw platformError('Another update to the shared line is in progress.', 409, 'SHARED_LINE_BUSY');
  }
  const holder = randomUUID();
  let lease;
  try {
    lease = await store.savePlatformRecord(kind, id, '', {
      holder, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString()
    }, prior?.revision || 0);
  } catch (error) {
    if (error.code === 'PLATFORM_RECORD_CONFLICT') {
      throw platformError('Another update to the shared line is in progress.', 409, 'SHARED_LINE_BUSY');
    }
    throw error;
  }
  try {
    return await work();
  } finally {
    await store.savePlatformRecord(kind, id, '', { holder, expiresAt: '' }, lease.revision).catch(() => {});
  }
}
