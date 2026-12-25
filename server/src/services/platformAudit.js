import { createHmac, randomUUID } from 'node:crypto';

const ordered = (value) => {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered(value[key])]));
};

function signature(config, entry) {
  const { entryHash, ...payload } = entry;
  return createHmac('sha256', config.platformAuditKey || config.jwtSecret).update(JSON.stringify(ordered(payload))).digest('hex');
}

export function writePlatformAudit(store, config, actor, {
  action, companyId = '', resource = '', result = 'success', requestId = '', changes = null
}) {
  const safeChanges = changes == null ? null : JSON.parse(JSON.stringify(changes));
  return store.appendPlatformAudit((previous) => {
    const entry = {
      auditId: randomUUID(),
      sequence: (previous?.sequence || 0) + 1,
      timestamp: new Date().toISOString(),
      actorId: actor?.userId || 'system',
      actorEmail: actor?.email || '',
      actorRole: actor?.role || 'system',
      companyId,
      action,
      resource,
      result,
      requestId,
      changes: safeChanges,
      previousHash: previous?.entryHash || ''
    };
    return { ...entry, entryHash: signature(config, entry) };
  });
}

export function inspectAuditPage(config, rows, contiguous) {
  return rows.every((entry, index) => {
    if (signature(config, entry) !== entry.entryHash) return false;
    const previous = rows[index + 1];
    return !contiguous || !previous
      || (entry.sequence === previous.sequence + 1 && entry.previousHash === previous.entryHash);
  });
}
