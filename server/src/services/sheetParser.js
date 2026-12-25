import JSZip from 'jszip';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 10_000;
const MAX_COLS = 50;

function decodeXmlEntities(str = '') {
  return String(str || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function colLettersToIndex(letters = '') {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function formatExcelNumeric(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d+\.0+$/.test(s)) return s.replace(/\.0+$/, '');
  const sci = s.match(/^(\d)(?:\.(\d+))?[eE]\+?(\d+)$/);
  if (sci) {
    const digits = sci[1] + (sci[2] || '');
    const exp = Number(sci[3]);
    const zeros = exp - (sci[2]?.length || 0);
    if (zeros >= 0 && exp <= 18) return digits + '0'.repeat(zeros);
  }
  return s;
}

function normalizeMatrix(rawRows = []) {
  const nonEmpty = (Array.isArray(rawRows) ? rawRows : [])
    .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []))
    .filter((r) => r.some(Boolean));
  if (nonEmpty.length === 0) return [];
  let maxCols = 0;
  for (const r of nonEmpty) {
    let last = r.length - 1;
    while (last >= 0 && !r[last]) last -= 1;
    if (last + 1 > maxCols) maxCols = last + 1;
  }
  if (maxCols === 0) return [];
  return nonEmpty.map((r) => {
    const out = new Array(maxCols).fill('');
    for (let i = 0; i < Math.min(r.length, maxCols); i += 1) out[i] = r[i] ?? '';
    return out;
  });
}

function detectDelimiter(text = '') {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim()).slice(0, 15);
  if (lines.length === 0) return ',';
  let best = ',';
  let bestScore = -1;
  for (const delim of [',', '\t', ';', '|']) {
    const counts = lines.map((line) => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i += 1) {
        if (line[i] === '"') inQuotes = !inQuotes;
        else if (line[i] === delim && !inQuotes) count += 1;
      }
      return count;
    }).filter((c) => c > 0);
    if (counts.length === 0) continue;
    const freq = new Map();
    for (const c of counts) freq.set(c, (freq.get(c) || 0) + 1);
    const score = Math.max(...freq.values()) * 10 + Math.min(counts.reduce((a, b) => a + b, 0) / counts.length, 12) + (delim === ',' || delim === '\t' ? 0.5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

function parseDelimitedText(text = '') {
  const cleaned = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) return [];
  const delim = detectDelimiter(cleaned);
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === '"' && inQuotes && cleaned[i + 1] === '"') {
      cell += '"';
      i += 1;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === delim && !inQuotes) {
      row.push(cell.trim());
      cell = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && cleaned[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= MAX_ROWS) break;
    } else {
      cell += ch;
    }
  }
  if ((cell.length > 0 || row.length > 0) && rows.length < MAX_ROWS) {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
  }
  return normalizeMatrix(rows);
}

function parseSharedStrings(xml = '') {
  const strings = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let siMatch;
  while ((siMatch = siRe.exec(xml)) !== null) {
    const inner = siMatch[1];
    let combined = '';
    let tMatch;
    tRe.lastIndex = 0;
    while ((tMatch = tRe.exec(inner)) !== null) {
      combined += decodeXmlEntities(tMatch[1]);
    }
    strings.push(combined);
  }
  return strings;
}

function parseWorksheetRows(xml = '', sharedStrings = []) {
  const rows = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  // Handle both self-closing empty cells (<c r="B1" s="1"/>) and value cells (<c r="C1"><v>...</v></c>)
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let rowMatch;

  while ((rowMatch = rowRe.exec(xml)) !== null) {
    if (rows.length >= MAX_ROWS) break;
    const rowBody = rowMatch[1];
    const cells = [];
    let nextImplicitCol = 0;
    let cellMatch;
    cellRe.lastIndex = 0;

    while ((cellMatch = cellRe.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] || '';
      const body = cellMatch[2] || '';
      const refMatch = attrs.match(/\br="([A-Z]+)\d+"/i);
      const colIdx = refMatch ? colLettersToIndex(refMatch[1].toUpperCase()) : nextImplicitCol;
      nextImplicitCol = colIdx + 1;
      if (colIdx < 0 || colIdx >= MAX_COLS) continue;
      if (!body) continue;

      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const cellType = typeMatch ? typeMatch[1] : '';
      let value = '';

      if (cellType === 'inlineStr') {
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(body)) !== null) value += decodeXmlEntities(tm[1]);
      } else {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const sIdx = Number(rawV);
          value = Number.isInteger(sIdx) && sIdx >= 0 ? (sharedStrings[sIdx] ?? '') : '';
        } else if (cellType === 'b') {
          value = rawV === '1' ? 'true' : 'false';
        } else if (cellType === 'str' || cellType === 'e') {
          value = rawV;
        } else {
          value = formatExcelNumeric(rawV);
        }
      }

      cells[colIdx] = String(value ?? '').trim();
    }

    if (cells.some(Boolean)) {
      rows.push(Array.from({ length: cells.length }, (_, idx) => cells[idx] || ''));
    }
  }
  return normalizeMatrix(rows);
}

async function resolveSheetEntries(zip) {
  const workbookXml = await zip.file('xl/workbook.xml')?.async('string').catch(() => '');
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string').catch(() => '');
  const relMap = new Map();
  if (relsXml) {
    const relRe = /<Relationship\b[^>]*>/g;
    let m;
    while ((m = relRe.exec(relsXml)) !== null) {
      const id = m[0].match(/\bId="([^"]+)"/)?.[1];
      const target = m[0].match(/\bTarget="([^"]+)"/)?.[1];
      if (id && target) {
        const cleanTarget = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^xl\//, '')}`;
        relMap.set(id, cleanTarget);
      }
    }
  }

  const sheets = [];
  if (workbookXml) {
    const sheetRe = /<sheet\b[^>]*>/g;
    let m;
    while ((m = sheetRe.exec(workbookXml)) !== null) {
      const name = decodeXmlEntities(m[0].match(/\bname="([^"]+)"/)?.[1] || `Sheet ${sheets.length + 1}`);
      const rId = m[0].match(/\br:id="([^"]+)"/)?.[1];
      const target = (rId && relMap.get(rId)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
      if (zip.file(target)) sheets.push({ name, target });
    }
  }

  if (sheets.length === 0) {
    const fallback = Object.keys(zip.files)
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort();
    for (const target of fallback) {
      sheets.push({ name: target.replace(/^.*\//, '').replace(/\.xml$/i, ''), target });
    }
  }
  return sheets;
}

export async function parseXlsxBuffer(buffer, { sheetIndex = 0 } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw Object.assign(new Error('Uploaded spreadsheet file is empty.'), { statusCode: 400, code: 'SHEET_EMPTY' });
  }
  if (buffer.length > MAX_BYTES) {
    throw Object.assign(new Error('Spreadsheet exceeds the 8 MB upload limit.'), { statusCode: 413, code: 'SHEET_TOO_LARGE' });
  }

  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw Object.assign(
      new Error('Could not open this Excel file. Save it as .xlsx or .csv and upload again.'),
      { statusCode: 400, code: 'SHEET_PARSE_FAILED' }
    );
  }

  const sheets = await resolveSheetEntries(zip);
  if (sheets.length === 0) {
    throw Object.assign(new Error('No worksheets were found inside this Excel file.'), { statusCode: 400, code: 'SHEET_EMPTY' });
  }

  const sharedStringsXml = await zip.file('xl/sharedStrings.xml')?.async('string').catch(() => '');
  const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];

  const requested = sheets[sheetIndex] || sheets[0];
  let active = requested;
  let matrix = parseWorksheetRows(await zip.file(requested.target).async('string'), sharedStrings);
  if (matrix.length === 0 && sheetIndex === 0 && sheets.length > 1) {
    for (const candidate of sheets.slice(1)) {
      const m = parseWorksheetRows(await zip.file(candidate.target).async('string'), sharedStrings);
      if (m.length > 0) {
        active = candidate;
        matrix = m;
        break;
      }
    }
  }

  return {
    sheetNames: sheets.map((s) => s.name),
    activeSheet: active.name,
    activeSheetIndex: sheets.indexOf(active),
    matrix
  };
}

export async function parseUploadedSheet({ filename = '', fileBase64 = '', sheetIndex = 0 }) {
  const cleanName = String(filename || '').trim();
  const ext = cleanName.toLowerCase().split('.').pop() || '';
  const buffer = Buffer.from(String(fileBase64 || '').replace(/^data:[^;]+;base64,/, ''), 'base64');
  if (buffer.length === 0) {
    throw Object.assign(new Error('Uploaded file is empty.'), { statusCode: 400, code: 'SHEET_EMPTY' });
  }
  if (buffer.length > MAX_BYTES) {
    throw Object.assign(new Error('File exceeds the 8 MB upload limit.'), { statusCode: 413, code: 'SHEET_TOO_LARGE' });
  }

  const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  if (ext === 'xls' && !isZip) {
    throw Object.assign(
      new Error('Legacy .xls format is not supported directly. In Excel, click Save As → Excel Workbook (.xlsx) or CSV (.csv) and upload again.'),
      { statusCode: 400, code: 'LEGACY_XLS_UNSUPPORTED' }
    );
  }
  if (ext === 'xlsx' || isZip) {
    const parsed = await parseXlsxBuffer(buffer, { sheetIndex });
    return { filename: cleanName, format: 'xlsx', ...parsed };
  }

  const text = buffer.toString('utf8');
  const matrix = parseDelimitedText(text);
  return {
    filename: cleanName,
    format: 'csv',
    sheetNames: ['Sheet1'],
    activeSheet: 'Sheet1',
    activeSheetIndex: 0,
    matrix
  };
}
