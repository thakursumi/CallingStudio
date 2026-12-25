import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import JSZip from 'jszip';
import {
  analyzeSheetMatrix,
  buildImportRows,
  normalizeImportPhone,
  parseDelimitedMatrix
} from '../../client/src/lib/sheetImport.js';
import { parseXlsxBuffer } from '../src/services/sheetParser.js';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken } from '../src/middleware/auth.js';

async function createLeadsTestServer() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm2w-sheet-import-'));
  const config = {
    nodeEnv: 'test', isProd: false, host: '127.0.0.1', port: 0, clientOrigin: 'http://localhost:5173',
    sarvamApiKey: '', mongodbUri: '', redisUrl: '', jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    jwtSecretFromEnv: true, allowDevAuth: true, n8nWebhookSecret: 'x',
    samvaadExpectedAppId: 'app-test-voice-001', samvaadExpectedDeploymentId: 'deployment-test-001',
    samvaadWebhookSecret: 'test-samvaad-secret-token-32chars!!', crmLookupToken: 'test-crm-lookup-token-32chars!!',
    sarvamOrgId: 'org-test', sarvamWorkspaceId: 'ws-test', samvaadApiKey: 'test-analytics-key',
    sarvamAnalyticsApiKey: 'test-analytics-key', samvaadApiKeyVar: 'SAMVAAD_API_KEY',
    samvaadReplayWindowSeconds: 300, recordingsDir: path.join(tmpDir, 'recordings'),
    skipSampleSeed: true, telephonyProvider: 'sarvam_samvaad', telephonyCallerId: '+14155550100',
    sarvamAgentPhoneNumber: '+14155550100', publicWebhookBaseUrl: '', callingHoursStart: '00:00',
    callingHoursEnd: '23:59', callingHoursTimezone: 'UTC', dataRetentionDays: 90, recordingConsentRequired: true
  };
  const store = await createDataStore(config, { dataFilePath: path.join(tmpDir, 'db.json'), forceLocalStore: true, skipSampleSeed: true });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer } = createApp({ config, store, queueManager, companyStoreOptions: { forceLocalStore: true }, companyDataDir: tmpDir });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  const admin = signAuthToken({ userId: 'u-admin', role: 'admin', email: 'a@x.test' }, config);
  return {
    baseUrl, admin,
    close: async () => {
      await new Promise((resolve) => httpServer.close(resolve));
      await queueManager.close();
      await store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  };
}

test('sheetImport: headerless CSV (exact user format) keeps row 0, maps Name/Phone/Email/Project, and cleans placeholders', () => {
  const csv = [
    'Sales Team,9811100001,Not Mentioned, Adani Brahma Samsara Vilasa',
    'Ajay,9711268449,Ajay12_narang@yahoo.co.in, Signature Global City 81 Sector-81',
    'Dezire interiors,8221956404,Not Mentioned, Signature Global City 81 Sector-81',
    'Deep,7701936603,Gurgaonpropertyhubscontent@gmail.com, Signature Global City 81 Sector-81',
    'User,8901565937,Not Mentioned, Signature Global City 81 Sector-81',
    'No Phone Guy,,test@example.com, Signature Global City 81 Sector-81',
    ',9811100099,noname@example.com, Signature Global City 81 Sector-81'
  ].join('\n');

  const matrix = parseDelimitedMatrix(csv);
  const analyzed = analyzeSheetMatrix(matrix);
  assert.equal(analyzed.hasHeader, false, 'row 0 has a valid phone so must NOT be consumed as a header');
  assert.equal(analyzed.dataRows.length, 7);

  const byRole = Object.fromEntries(analyzed.columns.map((c) => [c.role, c.index]));
  assert.equal(byRole.name, 0);
  assert.equal(byRole.phone, 1);
  assert.equal(byRole.email, 2);
  assert.equal(byRole.project, 3);

  const built = buildImportRows({ dataRows: analyzed.dataRows, columns: analyzed.columns });
  assert.equal(built.hasRequiredMapping, true);
  assert.equal(built.readyRows.length, 5);
  assert.equal(built.invalidRows.length, 2);
  assert.equal(built.readyRows[0].name, 'Sales Team');
  assert.equal(built.readyRows[0].normalizedPhone, '+919811100001');
  assert.equal(built.readyRows[0].email, '');
  assert.equal(built.readyRows[0].project, 'Adani Brahma Samsara Vilasa');
  assert.equal(built.readyRows[1].email, 'Ajay12_narang@yahoo.co.in');
  assert.equal(built.readyRows[4].name, 'User');
  assert.equal(built.invalidRows[0].statusReason, 'Missing phone');
  assert.equal(built.invalidRows[1].statusReason, 'Missing name');
});

test('sheetImport: headered sheet with custom columns + banner row auto-maps CRM fields and preserves dynamic customFields', () => {
  const csv = [
    'PR Sparkz October Campaign Leads',
    'Sr No,Client Name,WhatsApp Number,Brand,Instagram Handle,Monthly Ad Spend,Remarks',
    '1,Riya Sharma,09876543210,GlowSkin,@glowskin.in,₹2 Lakh,Wants reels + PR',
    '2,Kabir Verma,+91 98111 22334,FitBox,@fitbox,₹1.5 Lakh,Call tomorrow'
  ].join('\n');

  const analyzed = analyzeSheetMatrix(parseDelimitedMatrix(csv));
  assert.equal(analyzed.skippedBannerRows, 1);
  assert.equal(analyzed.hasHeader, true);
  assert.equal(analyzed.columns[0].role, 'skip');
  assert.equal(analyzed.columns[1].role, 'name');
  assert.equal(analyzed.columns[2].role, 'phone');
  assert.equal(analyzed.columns[3].role, 'custom');
  assert.equal(analyzed.columns[4].role, 'custom');
  assert.equal(analyzed.columns[5].role, 'budget');
  assert.equal(analyzed.columns[6].role, 'requirementSummary');

  const built = buildImportRows({ dataRows: analyzed.dataRows, columns: analyzed.columns });
  assert.equal(built.readyRows.length, 2);
  assert.deepEqual(built.readyRows[0].customFields, {
    Brand: 'GlowSkin',
    'Instagram Handle': '@glowskin.in'
  });
  assert.equal(built.readyRows[0].budget, '₹2 Lakh');
  assert.equal(built.readyRows[0].requirementSummary, 'Wants reels + PR');
});

test('sheetImport: reversed headerless Phone,Name sheet and multi-number / scientific notation phones normalize safely', () => {
  const analyzed = analyzeSheetMatrix(parseDelimitedMatrix([
    '9876543210,Meera Nair',
    '9811122233 / 9811122244,Rohan Das',
    '9.711268449E+09,Ajay Kumar'
  ].join('\n')));
  assert.equal(analyzed.hasHeader, false);
  const byRole = Object.fromEntries(analyzed.columns.map((c) => [c.role, c.index]));
  assert.equal(byRole.phone, 0);
  assert.equal(byRole.name, 1);

  const built = buildImportRows({ dataRows: analyzed.dataRows, columns: analyzed.columns });
  assert.equal(built.readyRows.length, 3);
  assert.equal(built.readyRows[0].normalizedPhone, '+919876543210');
  assert.equal(built.readyRows[1].normalizedPhone, '+919811122233');
  assert.equal(built.readyRows[2].normalizedPhone, '+919711268449');
  // Truncated scientific notation (lossy Excel export) must NOT invent fake digits
  assert.equal(normalizeImportPhone('9.71E+09'), '');
});

test('sheetParser + API: .xlsx workbook parses cleanly with self-closing empty cells, and /api/leads/import enforces mandatory Name+Phone and stores customFields', async () => {
  // Build a real .xlsx zip in memory (shared strings + self-closing empty cell + scientific number)
  const zip = new JSZip();
  zip.file('xl/workbook.xml', '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Leads" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
  zip.file('xl/sharedStrings.xml', '<?xml version="1.0"?><sst><si><t>Name</t></si><si><t>Phone</t></si><si><t>Email</t></si><si><t>Company</t></si><si><t>Ajay &amp; Co</t></si><si><t>Apex Studio</t></si></sst>');
  zip.file('xl/worksheets/sheet1.xml', [
    '<?xml version="1.0"?><worksheet><sheetData>',
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>',
    // Notice self-closing empty email cell <c r="C2" s="1"/> followed by D2!
    '<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2"><v>9.711268449E+9</v></c><c r="C2" s="1"/><c r="D2" t="s"><v>5</v></c></row>',
    '</sheetData></worksheet>'
  ].join(''));
  const xlsxBuf = await zip.generateAsync({ type: 'nodebuffer' });

  const localParsed = await parseXlsxBuffer(xlsxBuf);
  assert.deepEqual(localParsed.sheetNames, ['Leads']);
  assert.deepEqual(localParsed.matrix, [
    ['Name', 'Phone', 'Email', 'Company'],
    ['Ajay & Co', '9711268449', '', 'Apex Studio']
  ]);

  const srv = await createLeadsTestServer();
  try {
    const headers = { Authorization: `Bearer ${srv.admin}`, 'Content-Type': 'application/json' };
    const parseRes = await fetch(`${srv.baseUrl}/api/leads/parse-sheet`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ filename: 'clients.xlsx', fileBase64: xlsxBuf.toString('base64') })
    });
    assert.equal(parseRes.status, 200);
    const parseJson = await parseRes.json();
    assert.equal(parseJson.format, 'xlsx');
    assert.deepEqual(parseJson.matrix[1], ['Ajay & Co', '9711268449', '', 'Apex Studio']);

    const importRes = await fetch(`${srv.baseUrl}/api/leads/import`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        leads: [
          { name: 'Ajay & Co', phone: '9711268449', project: 'Signature Global City 81', customFields: { Company: 'Apex Studio', Sector: '81' } },
          { name: 'Missing Phone', phone: '' },
          { name: '', phone: '9876543210' },
          { name: 'Bad Phone', phone: 'not-a-phone' }
        ]
      })
    });
    assert.equal(importRes.status, 201);
    const importJson = await importRes.json();
    assert.equal(importJson.count, 1);
    assert.equal(importJson.invalidCount, 3);
    assert.equal(importJson.leads[0].normalizedPhone, '+919711268449');
    assert.equal(importJson.leads[0].project, 'Signature Global City 81');
    assert.deepEqual(importJson.leads[0].customFields, { Company: 'Apex Studio', Sector: '81' });

    // Search finds lead by customFields value
    const searchRes = await fetch(`${srv.baseUrl}/api/leads?q=Apex`, { headers });
    const searchJson = await searchRes.json();
    assert.equal(searchJson.leads.length, 1);
    assert.equal(searchJson.leads[0].name, 'Ajay & Co');

    // Export includes dynamic customFields columns
    const exportRes = await fetch(`${srv.baseUrl}/api/leads/export`, { headers });
    const exportCsv = await exportRes.text();
    assert.match(exportCsv, /,Company,Sector/);
    assert.match(exportCsv, /Apex Studio,81/);
  } finally {
    await srv.close();
  }
});
