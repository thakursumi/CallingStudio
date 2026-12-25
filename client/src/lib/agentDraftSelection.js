const EDITABLE_DRAFT_STATES = new Set(['local_draft', 'synced_draft']);

function asVersions(versions) {
  return Array.isArray(versions) ? versions : [];
}

function compareVersionRecency(a, b) {
  const versionDiff = (Number(b.versionNumber) || 0) - (Number(a.versionNumber) || 0);
  if (versionDiff !== 0) return versionDiff;
  return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
}

export function findCurrentAgentDraft(versions, statusSummary = null) {
  const list = asVersions(versions);
  const activeId = String(statusSummary?.activeVersionId || '');
  const pointedDraft = activeId
    ? list.find((version) => version.versionId === activeId && EDITABLE_DRAFT_STATES.has(version.lifecycleStatus))
    : null;
  if (pointedDraft) return pointedDraft;

  return list
    .filter((version) => EDITABLE_DRAFT_STATES.has(version.lifecycleStatus))
    .sort(compareVersionRecency)[0] || null;
}

export function chooseInitialAgentVersion(versions, statusSummary = null) {
  const list = asVersions(versions);
  const currentDraft = findCurrentAgentDraft(list, statusSummary);
  if (currentDraft) return currentDraft;

  const activeId = String(statusSummary?.activeVersionId || '');
  if (activeId) {
    const pointed = list.find((version) => version.versionId === activeId);
    if (pointed) return pointed;
  }

  const liveVer = list.find((version) => version.lifecycleStatus === 'live') || null;
  const newestPrepared =
    [...list]
      .filter((version) => ['tested', 'committed'].includes(version.lifecycleStatus))
      .sort(compareVersionRecency)[0] || null;
  if (newestPrepared && (!liveVer || Number(newestPrepared.versionNumber || 0) > Number(liveVer.versionNumber || 0))) {
    return newestPrepared;
  }
  return liveVer || newestPrepared || list[0] || null;
}

export function canonicalJson(value) {
  const normalize = (item) => {
    if (Array.isArray(item)) return item.map(normalize);
    if (!item || typeof item !== 'object') return item;
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, normalize(item[key])]));
  };
  return JSON.stringify(normalize(value));
}

export function verifySavedDraftReadback(savedVersion, readbackVersion) {
  const sameRevision = Boolean(
    savedVersion?.versionId &&
    readbackVersion?.versionId === savedVersion.versionId &&
    Number(readbackVersion.revision || 1) === Number(savedVersion.revision || 1)
  );
  const sameContent = Boolean(
    sameRevision &&
    String(readbackVersion.contentChecksum || '') === String(savedVersion.contentChecksum || '') &&
    canonicalJson(readbackVersion.editedConfig || {}) === canonicalJson(savedVersion.editedConfig || {})
  );

  if (!sameContent) {
    const error = new Error('The server accepted the save but the saved revision could not be verified on read-back.');
    error.code = 'DRAFT_READBACK_MISMATCH';
    throw error;
  }
  return readbackVersion;
}

export function hasAffirmativeRejectedLocationClaim() {
  return false;
}

export function sanitizeRejectedLocationClaims(text = '') {
  return String(text || '');
}
