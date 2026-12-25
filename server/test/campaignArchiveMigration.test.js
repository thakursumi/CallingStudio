import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { archiveLegacyCampaigns } from '../src/db/migrations/004_archive_legacy_campaigns.js';

test('migration 004 backs up and archives legacy campaign metadata without changing its historical status or queue', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-archive-004-'));
  const legacy = { campaignId: 'camp-old', name: 'Spring campaign', purpose: 'Bambora Farms project inquiry', status: 'completed', isArchived: false };
  const active = { campaignId: 'camp-new', name: 'Current company outreach', purpose: 'Customer follow-up', status: 'draft', isArchived: false };
  const originalQueue = [{ itemId: 'item-1', campaignId: 'camp-old', status: 'completed', callId: 'call-1' }];
  const store = {
    listCampaigns: async () => [legacy, active],
    listQueueItems: async () => originalQueue,
    exportTenantDataSnapshot: async () => ({ campaigns: [legacy, active], campaignQueue: originalQueue }),
    updateCampaign: async (_id, patch) => { Object.assign(legacy, patch); return legacy; }
  };
  const registry = { refresh: async () => {}, companyIdsForWork: () => ['company-m2w'], storeFor: () => store };
  try {
    const dry = await archiveLegacyCampaigns({ registry, dryRun: true, backupDir: tempDir, now: new Date('2026-12-20T00:00:00.000Z') });
    assert.equal(dry.archived.length, 1);
    assert.equal(legacy.isArchived, false);
    const applied = await archiveLegacyCampaigns({ registry, backupDir: tempDir, now: new Date('2026-12-20T00:00:00.000Z') });
    assert.equal(applied.archived.length, 1);
    assert.equal(legacy.isArchived, true);
    assert.equal(legacy.status, 'completed');
    assert.deepEqual(originalQueue, [{ itemId: 'item-1', campaignId: 'camp-old', status: 'completed', callId: 'call-1' }]);
    const backup = JSON.parse(await fs.readFile(applied.archived[0].backupFile, 'utf8'));
    assert.equal(backup.snapshot.campaigns[0].status, 'completed');
    const repeated = await archiveLegacyCampaigns({ registry, backupDir: tempDir });
    assert.equal(repeated.archived.length, 0);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
