import JSZip from 'jszip';
import { sanitizeSpreadsheetCell } from './callExport.js';
import { formatIstDateTime } from './callClassification.js';

export const LEAD_EXPORT_COLUMNS = [
  'Customer Name',
  'Phone Number',
  'Email',
  'Company / Campaign',
  'Location',
  'Interest Level',
  'Sales Stage',
  'Lead Source',
  'Assigned Executive',
  'Last Contacted (IST)',
  'Next Follow-up',
  'Appointment Status',
  'Communication Eligibility'
];

export function collectCustomFieldKeys(rows = []) {
  const existingLower = new Set(LEAD_EXPORT_COLUMNS.map((c) => c.toLowerCase()));
  const seen = new Set();
  const keys = [];
  for (const row of rows) {
    const cf = row?.customFields;
    if (!cf || typeof cf !== 'object') continue;
    for (const k of Object.keys(cf)) {
      const clean = String(k || '').trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (existingLower.has(lower) || seen.has(lower)) continue;
      seen.add(lower);
      keys.push(clean);
    }
  }
  return keys;
}

/** Keys of company qualification answers present in the rows (schema fields first, in schema order). */
export function collectQualificationKeys(rows = [], qualificationFields = []) {
  const keys = qualificationFields.map((f) => f.key);
  const seen = new Set(keys);
  for (const row of rows) {
    const q = row?.qualification;
    if (!q || typeof q !== 'object') continue;
    for (const k of Object.keys(q)) {
      if (!seen.has(k) && String(q[k] ?? '').trim()) { seen.add(k); keys.push(k); }
    }
  }
  return keys;
}

function qualificationHeaders(keys, qualificationFields = []) {
  const labels = Object.fromEntries(qualificationFields.map((f) => [f.key, f.label || f.key]));
  return keys.map((k) => labels[k] || k);
}

export function buildLeadExportRow(lead = {}, customKeys = [], qualKeys = []) {
  // preferredPropertyLocation is a legacy column kept for old records.
  const location = lead.preferredPropertyLocation || lead.preferredLocation || lead.city || 'Not Discussed';
  const qa = lead.qualification && typeof lead.qualification === 'object' ? lead.qualification : {};
  const cf = lead.customFields && typeof lead.customFields === 'object' ? lead.customFields : {};
  return [
    lead.name || 'Customer',
    lead.phone || '',
    lead.email || '',
    lead.project || 'Not Specified',
    location,
    lead.interestLabel || lead.classification || 'Unknown',
    lead.salesStageLabel || 'New Lead',
    lead.leadSource || '',
    lead.assignedAgent || 'Unassigned',
    lead.lastCallAt ? formatIstDateTime(lead.lastCallAt) : 'Not Yet Contacted',
    lead.callbackTime || (lead.followupStatusLabel || 'No Follow-up Required'),
    lead.siteVisitStatus || (lead.siteVisitConfirmed ? 'Confirmed' : lead.siteVisitRequested ? 'Requested' : 'None'),
    lead.communicationEligibilityLabel || (lead.effectiveDoNotCall ? 'Do Not Call' : 'Eligible'),
    ...qualKeys.map((k) => {
      if (qa[k] != null && String(qa[k]).trim() !== '') return String(qa[k]);
      if (k === 'budget' && (lead.budgetFormatted && lead.budgetFormatted !== 'Not Discussed' ? lead.budgetFormatted : lead.budget)) {
        return String(lead.budgetFormatted && lead.budgetFormatted !== 'Not Discussed' ? lead.budgetFormatted : lead.budget);
      }
      return '';
    }),
    ...customKeys.map((k) => (cf[k] == null ? '' : String(cf[k])))
  ].map(sanitizeSpreadsheetCell);
}

function escapeCsvField(str) {
  const s = String(str ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildLeadsCsv(rows = [], { qualificationFields = [] } = {}) {
  const customKeys = collectCustomFieldKeys(rows);
  const qualKeys = collectQualificationKeys(rows, qualificationFields);
  const headers = [...LEAD_EXPORT_COLUMNS, ...qualificationHeaders(qualKeys, qualificationFields), ...customKeys];
  const lines = [
    headers.map(escapeCsvField).join(','),
    ...rows.map((r) => buildLeadExportRow(r, customKeys, qualKeys).map(escapeCsvField).join(','))
  ];
  return `\uFEFF${lines.join('\r\n')}`;
}

function escapeXml(str = '') {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function colIndexToLetters(idx) {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export async function buildLeadsXlsxBuffer(rows = [], { qualificationFields = [] } = {}) {
  const customKeys = collectCustomFieldKeys(rows);
  const qualKeys = collectQualificationKeys(rows, qualificationFields);
  const headers = [...LEAD_EXPORT_COLUMNS, ...qualificationHeaders(qualKeys, qualificationFields), ...customKeys];
  const allRows = [headers, ...rows.map((r) => buildLeadExportRow(r, customKeys, qualKeys))];
  const sheetRowsXml = allRows
    .map((cells, rowIdx) => {
      const rNum = rowIdx + 1;
      const cellXml = cells
        .map((val, colIdx) => {
          const ref = `${colIndexToLetters(colIdx)}${rNum}`;
          const styleAttr = rowIdx === 0 ? ' s="1"' : '';
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(val)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rNum}">${cellXml}</row>`;
    })
    .join('');

  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '</Types>'
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>'
  );
  zip.file(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets><sheet name="Customers &amp; Leads" sheetId="1" r:id="rId1"/></sheets>' +
    '</workbook>'
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>'
  );
  zip.file(
    'xl/styles.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
    '</styleSheet>'
  );
  zip.file(
    'xl/worksheets/sheet1.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${sheetRowsXml}</sheetData>` +
    '</worksheet>'
  );

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
