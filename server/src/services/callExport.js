import JSZip from 'jszip';
import { formatDurationCompact, formatIstDateTime } from './callClassification.js';

export const EXPORT_COLUMNS = [
  'Customer Name',
  'Mobile Number',
  'Call Direction',
  'Date & Time (IST)',
  'Duration',
  'Call Status',
  'Customer Interest',
  'Qualification Details',
  'Conversation Summary',
  'Appointment Status',
  'Follow-up Status',
  'Human Transfer Status'
];

/**
 * Protects CSV and Excel exports against spreadsheet formula injection (=, +, -, @, tab, CR).
 */
export function sanitizeSpreadsheetCell(value) {
  const str = String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
  if (!str) return '';
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

export function buildCallExportRow(call = {}) {
  const directionLabel = call.channel === 'browser_mic'
    ? 'Browser Test'
    : call.direction === 'inbound'
      ? 'Incoming'
      : 'Outgoing';

  // Company qualification answers (flat map). Legacy columns only appear for old records that still carry them.
  const qualParts = Object.entries(call.qualification && typeof call.qualification === 'object' ? call.qualification : {})
    .filter(([, v]) => String(v ?? '').trim())
    .map(([k, v]) => `${k}: ${String(v).trim()}`);
  const legacyParts = [call.budgetText, call.propertyType, call.requiredPlotSize].filter(Boolean);
  const detailParts = qualParts.length ? qualParts : legacyParts;

  return [
    call.customerName || 'Caller',
    call.userPhoneNumber || '',
    directionLabel,
    formatIstDateTime(call.startedAt || call.createdAt),
    formatDurationCompact(call.durationSeconds),
    call.callDeliveryLabel || call.status || '',
    call.callInterestLabel || 'Unknown',
    detailParts.length ? detailParts.join(' · ') : 'Not Discussed',
    call.aiSummary || 'Not Available',
    call.siteVisitStatus || (call.siteVisitRequested ? 'Requested' : 'Not Requested'),
    call.followupStatusLabel || (call.followupRequired ? 'Follow-up Required' : 'None'),
    call.humanTransferLabel || 'Not Requested'
  ].map(sanitizeSpreadsheetCell);
}

function escapeCsvField(str) {
  const s = String(str ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildCallsCsv(rows = []) {
  const lines = [
    EXPORT_COLUMNS.map(escapeCsvField).join(','),
    ...rows.map((r) => buildCallExportRow(r).map(escapeCsvField).join(','))
  ];
  // UTF-8 BOM for proper Hindi / Devanagari rendering in Microsoft Excel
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

/**
 * Generates a real OOXML .xlsx workbook using JSZip with inline strings (UTF-8 safe for Hindi & Hinglish).
 */
export async function buildCallsXlsxBuffer(rows = []) {
  const allRows = [EXPORT_COLUMNS, ...rows.map((r) => buildCallExportRow(r))];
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
    '<sheets><sheet name="Call History" sheetId="1" r:id="rId1"/></sheets>' +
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
