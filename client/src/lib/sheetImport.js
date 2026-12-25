/**
 * Smart spreadsheet / CSV / TSV parser and column auto-detector for CRM lead imports.
 * Pure JS (no browser-only APIs) so it runs identically in the React client and Node tests.
 *
 * Rules:
 * - Name and Phone Number are ALWAYS mandatory for every imported lead row.
 * - Automatically detects delimiter, skips blank/banner rows, distinguishes header vs headerless sheets,
 *   auto-maps Name/Phone/Email/Project/City/Budget/Notes/etc. by header AND cell contents,
 *   and preserves any extra sheet columns inside `customFields`.
 */

const PLACEHOLDER_RE = /^(?:n\/?a|na|none|null|nil|not\s*mentioned|not\s*available|not\s*provided|unknown|empty|-+|_+|\.+)$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i;
const BUDGET_VALUE_RE = /(?:₹|\brs\.?\s*\d|\binr\s*\d|\$\s*\d|\d\s*(?:lakh|lakhs|lac|lacs|cr|crore|crores|k|m|l)\b)/i;
const DATE_VALUE_RE = /^(?:\d{1,4}[-/]\d{1,2}[-/]\d{1,4}|\d{1,2}\s+[a-z]{3,9}\s+\d{2,4})$/i;

export const SHEET_FIELD_OPTIONS = [
  { value: 'name', label: 'Name (Required)' },
  { value: 'phone', label: 'Phone (Required)' },
  { value: 'email', label: 'Email' },
  { value: 'businessName', label: 'Business Name' },
  { value: 'businessType', label: 'Business Type' },
  { value: 'website', label: 'Website' },
  { value: 'serviceInterest', label: 'Interested Service' },
  { value: 'project', label: 'Legacy Project (Historical)' },
  { value: 'city', label: 'City / Location' },
  { value: 'budget', label: 'Budget / Spend' },
  { value: 'requirementSummary', label: 'Notes / Requirement' },
  { value: 'leadSource', label: 'Lead Source' },
  { value: 'assignedAgent', label: 'Assigned To' },
  { value: 'custom', label: 'Keep as Sheet Field' },
  { value: 'skip', label: 'Skip Column' }
];

// Base options plus one option per company qualification field (role = `q:<key>`).
export function getSheetFieldOptions(qualificationFields = []) {
  const fields = (Array.isArray(qualificationFields) ? qualificationFields : []).filter((f) => f && f.key);
  if (!fields.length) return SHEET_FIELD_OPTIONS;
  const qOpts = fields.map((f) => ({ value: `q:${f.key}`, label: `Qualification: ${f.label || f.key}` }));
  const idx = SHEET_FIELD_OPTIONS.findIndex((o) => o.value === 'custom');
  return [...SHEET_FIELD_OPTIONS.slice(0, idx), ...qOpts, ...SHEET_FIELD_OPTIONS.slice(idx)];
}

const normToken = (v = '') => String(v).toLowerCase().replace(/[^a-z0-9]+/g, '');

const KNOWN_HEADER_PATTERNS = [
  { role: 'skip', re: /^(?:sr\.?\s*no\.?|s\.?\s*no\.?|sl\.?\s*no\.?|serial|#|index|lead\s*id|leadid|customer\s*id|created\s*at|updated\s*at|timestamp)$/i },
  { role: 'phone', re: /\b(?:phone|mobile|mob|whatsapp|contact\s*(?:no|num|number)?|tel|telephone|cell|ph\.?\s*no\.?|calling\s*no)\b/i },
  { role: 'email', re: /\b(?:e-?mail|mail\s*id|email\s*id|email\s*address)\b/i },
  { role: 'name', re: /^(?:name|full\s*name|customer\s*name?|client\s*name?|lead\s*name?|buyer\s*name?|contact\s*name|contact\s*person|prospect(?:\s*name)?|person|first\s*name)$/i },
  { role: 'name', re: /\b(?:customer|client|buyer|lead|prospect|full)\s*name\b/i },
  { role: 'businessName', re: /\b(?:business|company|organization|brand|firm)\s*name\b/i },
  { role: 'businessType', re: /\b(?:business\s*type|industry|sector|category)\b/i },
  { role: 'website', re: /\b(?:website|web\s*site|url|domain)\b/i },
  { role: 'serviceInterest', re: /\b(?:service|offering|interested\s*in)\b/i },
  { role: 'project', re: /\b(?:project|item\s*name|society|scheme|tower|building|product)\b/i },
  { role: 'city', re: /\b(?:city|location|area|sector|address|place|town|state|region|locality)\b/i },
  { role: 'budget', re: /\b(?:budget|ad\s*spend|monthly\s*spend|spend|price\s*range)\b/i },
  { role: 'requirementSummary', re: /\b(?:note|notes|remark|remarks|comment|comments|requirement|details|query|message|description|summary|feedback)\b/i },
  { role: 'leadSource', re: /\b(?:source|channel|platform|utm|origin|medium|campaign)\b/i },
  { role: 'assignedAgent', re: /\b(?:agent|owner|executive|assigned|salesperson|rep|rm)\b/i },
  { role: 'consentBasis', re: /\b(?:consent|opt[\s-]*in|permission)\b/i }
];

// Broader header vocabulary used only to decide whether row 0 is a header row (including custom sheet columns)
const GENERIC_HEADER_TOKEN_RE = /^(?:sr\.?\s*no\.?|s\.?\s*no\.?|sl\.?\s*no\.?|#|id|lead\s*id|name|full\s*name|first\s*name|last\s*name|customer(?:\s*name)?|client(?:\s*name)?|lead(?:\s*name)?|buyer(?:\s*name)?|contact(?:\s*(?:no|num|number|person|name))?|phone(?:\s*(?:no|num|number))?|mobile(?:\s*(?:no|num|number))?|mob(?:\s*no)?|whatsapp(?:\s*(?:no|number))?|tel|telephone|number|email(?:\s*(?:id|address))?|e-?mail|mail(?:\s*id)?|city|location|area|sector|address|place|state|pincode|zip|project(?:\s*name)??|company(?:\s*name)?|brand(?:\s*name)?|business(?:\s*name)?|organization|firm|budget|price|amount|spend|value|type|category|industry|service|product|bhk|size|notes?|remarks?|comments?|requirements?|details|query|message|description|summary|source|lead\s*source|channel|platform|campaign|status|stage|classification|priority|consent(?:\s*basis)?|opt[\s-]*in|agent|assigned(?:\s*(?:to|agent))?|owner|executive|date|created(?:\s*at)?|follow[\s-]*up|callback|website|url|instagram|linkedin|designation|role|title|dof|dob)$/i;

export function isPlaceholderValue(val = '') {
  const s = String(val ?? '').trim();
  return !s || PLACEHOLDER_RE.test(s);
}

export function cleanOptionalCell(val = '') {
  const s = String(val ?? '').trim();
  return PLACEHOLDER_RE.test(s) ? '' : s;
}

export function cleanNameCell(val = '') {
  const s = String(val ?? '').trim().replace(/\s+/g, ' ');
  return PLACEHOLDER_RE.test(s) ? '' : s;
}

export function isEmailValue(val = '') {
  const s = cleanOptionalCell(val);
  return Boolean(s && EMAIL_RE.test(s));
}

function expandSinglePhoneCandidate(raw = '') {
  let s = String(raw ?? '').trim();
  if (!s || PLACEHOLDER_RE.test(s)) return '';
  // Strip common prefixes like "tel:", "p:", "mob:"
  s = s.replace(/^(?:tel|phone|mob|mobile|ph|p)\s*[:.]\s*/i, '').trim();
  // Strip trailing ".0" from numeric Excel/CSV exports
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
  // Handle full-precision scientific notation (e.g. 9.711268449E+09) only when >= 9 sig digits exist
  const sci = s.match(/^(\d)(?:\.(\d+))?[eE]\+?(\d+)$/);
  if (sci) {
    const mantissaDigits = sci[1] + (sci[2] || '');
    const exp = Number(sci[3]);
    if (mantissaDigits.length >= 9 && exp >= 9 && exp <= 14) {
      const zeros = exp - (sci[2]?.length || 0);
      if (zeros >= 0) s = mantissaDigits + '0'.repeat(zeros);
    } else {
      return '';
    }
  }
  // Reject strings that contain letters (e.g., "Sector-81", "Arpit Sethi")
  if (/[a-zA-Z]/.test(s)) return '';

  const hasPlus = s.startsWith('+');
  const digits = s.replace(/\D/g, '');
  if (!digits) return '';

  if (hasPlus) {
    if (digits.startsWith('91') && digits.length === 12 && /^[6-9]/.test(digits.slice(2))) return `+${digits}`;
    if (digits.length >= 8 && digits.length <= 15 && !digits.startsWith('0')) return `+${digits}`;
    return '';
  }

  if (digits.length === 14 && digits.startsWith('0091') && /^[6-9]/.test(digits.slice(4))) {
    return `+91${digits.slice(4)}`;
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2))) {
    return `+${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('0') && /^[6-9]/.test(digits.slice(1))) {
    return `+91${digits.slice(1)}`;
  }
  if (digits.length === 10 && /^[6-9]/.test(digits)) {
    return `+91${digits}`;
  }
  return '';
}

export function normalizeImportPhone(raw = '') {
  const str = String(raw ?? '').trim();
  if (!str) return '';
  const direct = expandSinglePhoneCandidate(str);
  if (direct) return direct;
  // Support sheets that put two numbers in one cell like "9876543210 / 9811122233"
  if (/[/;|,]/.test(str)) {
    for (const part of str.split(/[/;|,]/)) {
      const candidate = expandSinglePhoneCandidate(part);
      if (candidate) return candidate;
    }
  }
  return '';
}

function splitLinesOutsideQuotes(text = '') {
  const lines = [];
  let line = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' && inQuotes && text[i + 1] === '"') {
      line += '""';
      i += 1;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
      line += ch;
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      if (line.trim()) lines.push(line);
      line = '';
      if (lines.length >= 15) break;
    } else {
      line += ch;
    }
  }
  if (line.trim() && lines.length < 15) lines.push(line);
  return lines;
}

export function detectDelimiter(text = '') {
  const sampleLines = splitLinesOutsideQuotes(String(text || '').replace(/^\uFEFF/, ''));
  if (sampleLines.length === 0) return ',';
  const candidates = [',', '\t', ';', '|'];
  let best = ',';
  let bestScore = -1;
  for (const delim of candidates) {
    const counts = sampleLines.map((line) => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') inQuotes = !inQuotes;
        else if (ch === delim && !inQuotes) count += 1;
      }
      return count;
    }).filter((c) => c > 0);
    if (counts.length === 0) continue;
    const freq = new Map();
    for (const c of counts) freq.set(c, (freq.get(c) || 0) + 1);
    const maxConsistency = Math.max(...freq.values());
    const avgCols = counts.reduce((a, b) => a + b, 0) / counts.length;
    // Prefer consistent column count across rows, with small tie-breaker for comma/tab
    const score = maxConsistency * 10 + Math.min(avgCols, 12) + (delim === ',' || delim === '\t' ? 0.5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

export function parseDelimitedMatrix(text = '') {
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
      if (row.some((v) => String(v || '').trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((v) => String(v || '').trim() !== '')) rows.push(row);
  }
  return normalizeMatrix(rows);
}

export function normalizeMatrix(rawRows = []) {
  const nonEmpty = (Array.isArray(rawRows) ? rawRows : [])
    .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []))
    .filter((r) => r.some(Boolean));
  if (nonEmpty.length === 0) return [];

  // Trim trailing empty columns across the whole matrix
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

export function trimBannerRows(matrix = []) {
  if (matrix.length < 2) return { matrix, skippedBannerRows: 0 };
  const sample = matrix.slice(0, Math.min(20, matrix.length));
  const counts = sample.map((r) => r.filter(Boolean).length).sort((a, b) => a - b);
  const typicalCols = counts[Math.floor(counts.length / 2)] || 1;
  if (typicalCols < 2) return { matrix, skippedBannerRows: 0 };

  let start = 0;
  while (start < matrix.length - 1) {
    const row = matrix[start];
    const nonEmpty = row.filter(Boolean);
    const hasPhoneOrEmail = nonEmpty.some((c) => normalizeImportPhone(c) || isEmailValue(c));
    if (nonEmpty.length === 1 && !hasPhoneOrEmail) {
      start += 1;
    } else {
      break;
    }
  }
  return { matrix: matrix.slice(start), skippedBannerRows: start };
}

export function detectHeaderRow(matrix = []) {
  if (matrix.length === 0) return false;
  const firstRow = matrix[0];
  const nonEmpty = firstRow.filter(Boolean);
  if (nonEmpty.length === 0) return false;

  // If row 0 contains a valid phone, email, or placeholder like "Not Mentioned", it is definitely DATA.
  if (nonEmpty.some((c) => normalizeImportPhone(c) || isEmailValue(c) || PLACEHOLDER_RE.test(c))) {
    return false;
  }
  // Pure numeric values in row 0 (e.g., serial number "1" or budget "50000") mean data.
  if (nonEmpty.some((c) => /^\d+(?:\.\d+)?$/.test(c))) {
    return false;
  }

  let headerMatches = 0;
  for (const cell of nonEmpty) {
    const cleaned = cell.replace(/[*():]/g, '').trim();
    if (
      GENERIC_HEADER_TOKEN_RE.test(cleaned) ||
      KNOWN_HEADER_PATTERNS.some((p) => cleaned.length <= 32 && p.re.test(cleaned))
    ) {
      headerMatches += 1;
    }
  }

  if (headerMatches >= 2) return true;
  if (nonEmpty.length <= 2 && headerMatches >= 1 && nonEmpty.every((c) => c.length <= 32)) return true;

  // If row 0 has very long freeform text (> 40 chars), likely data
  if (nonEmpty.some((c) => c.length > 40)) return false;

  // If we have data rows below, compare: if row 1+ has phones/emails in a column where row 0 is a short label,
  // row 0 is probably a header UNLESS row 0's values repeat in rows below (e.g., "Adani Brahma Samsara Vilasa")
  if (matrix.length >= 2) {
    const body = matrix.slice(1, Math.min(25, matrix.length));
    let repeatedInBody = 0;
    for (let col = 0; col < firstRow.length; col += 1) {
      const h = firstRow[col].toLowerCase();
      if (!h) continue;
      if (body.some((r) => (r[col] || '').toLowerCase() === h)) repeatedInBody += 1;
    }
    if (repeatedInBody > 0) return false;
  }

  return false;
}

function matchHeaderRole(header = '') {
  const cleaned = String(header || '').trim().replace(/[*]/g, '');
  if (!cleaned) return null;
  for (const rule of KNOWN_HEADER_PATTERNS) {
    if (rule.re.test(cleaned)) {
      // Avoid matching "Company Name" / "Project Name" / "Agent Name" as person `name`
      if (rule.role === 'name' && /\b(?:company|brand|business|firm|project|agent|file|campaign|sheet)\b/i.test(cleaned)) {
        continue;
      }
      // Avoid matching "Flat No" / "Lot No" / "Sector No" as phone
      if (rule.role === 'phone' && /\b(?:flat|lot|unit|house|sector|room|street|pin|sr|sl|serial|order|invoice|ref)\b/i.test(cleaned)) {
        continue;
      }
      return rule.role;
    }
  }
  return null;
}

function isSerialNumberColumn(values = []) {
  if (values.length < 2) return false;
  const nums = values.map((v) => (/^\d{1,5}$/.test(v) ? Number(v) : NaN));
  if (nums.some((n) => !Number.isFinite(n))) return false;
  let monotonic = 0;
  for (let i = 1; i < nums.length; i += 1) {
    if (nums[i] === nums[i - 1] + 1) monotonic += 1;
  }
  return monotonic / (nums.length - 1) >= 0.7;
}

function analyzeColumnStats(dataRows, colIdx) {
  const sample = dataRows.slice(0, 60);
  const rawValues = sample.map((r) => String(r[colIdx] || '').trim()).filter(Boolean);
  const meaningful = rawValues.filter((v) => !PLACEHOLDER_RE.test(v));
  const total = rawValues.length;
  const mTotal = meaningful.length;
  if (total === 0) {
    return { total: 0, mTotal: 0, phoneRate: 0, emailRate: 0, budgetRate: 0, dateRate: 0, numericRate: 0, uniqueRatio: 0, avgLen: 0, avgWords: 0, alphaRate: 0, isSerial: false };
  }
  let phones = 0;
  let emails = 0;
  let budgets = 0;
  let dates = 0;
  let numerics = 0;
  let alphas = 0;
  let totalLen = 0;
  let totalWords = 0;
  const distinct = new Set();

  for (const v of meaningful) {
    if (normalizeImportPhone(v)) phones += 1;
    if (EMAIL_RE.test(v)) emails += 1;
    if (BUDGET_VALUE_RE.test(v)) budgets += 1;
    if (DATE_VALUE_RE.test(v)) dates += 1;
    if (/^[\d.,\s+-]+$/.test(v)) numerics += 1;
    if (/[a-zA-Z\u0900-\u097F]/.test(v)) alphas += 1;
    totalLen += v.length;
    totalWords += v.split(/\s+/).filter(Boolean).length;
    distinct.add(v.toLowerCase());
  }

  return {
    total,
    mTotal,
    phoneRate: mTotal ? phones / mTotal : 0,
    emailRate: mTotal ? emails / mTotal : 0,
    budgetRate: mTotal ? budgets / mTotal : 0,
    dateRate: mTotal ? dates / mTotal : 0,
    numericRate: mTotal ? numerics / mTotal : 0,
    uniqueRatio: mTotal ? distinct.size / mTotal : 0,
    avgLen: mTotal ? totalLen / mTotal : 0,
    avgWords: mTotal ? totalWords / mTotal : 0,
    alphaRate: mTotal ? alphas / mTotal : 0,
    isSerial: isSerialNumberColumn(meaningful)
  };
}

function deduplicateHeaders(rawHeaders = []) {
  const seen = new Map();
  return rawHeaders.map((h, idx) => {
    const base = String(h || '').trim() || `Column ${idx + 1}`;
    const key = base.toLowerCase();
    const count = seen.get(key) || 0;
    seen.set(key, count + 1);
    return count === 0 ? base : `${base} (${count + 1})`;
  });
}

const ROLE_DEFAULT_LABEL = {
  name: 'Name',
  phone: 'Phone',
  email: 'Email',
  businessName: 'Business',
  businessType: 'Business Type',
  website: 'Website',
  serviceInterest: 'Interested Service',
  project: 'Legacy Project',
  city: 'City',
  requirementSummary: 'Details',
  leadSource: 'Source',
  assignedAgent: 'Assigned To',
  consentBasis: 'Consent'
};

export function analyzeSheetMatrix(rawMatrix = [], options = {}) {
  const normalized = normalizeMatrix(rawMatrix);
  const { matrix, skippedBannerRows } = trimBannerRows(normalized);
  if (matrix.length === 0) {
    return {
      matrix: [],
      hasHeader: false,
      skippedBannerRows: 0,
      columns: [],
      dataRows: [],
      autoDetectedSummary: ''
    };
  }

  const autoHasHeader = detectHeaderRow(matrix);
  const hasHeader = typeof options.hasHeader === 'boolean' ? options.hasHeader : autoHasHeader;
  const dataRows = hasHeader ? matrix.slice(1) : matrix;
  const numCols = matrix[0].length;
  const rawHeaders = hasHeader
    ? deduplicateHeaders(matrix[0])
    : Array.from({ length: numCols }, (_, i) => `Column ${i + 1}`);

  const stats = Array.from({ length: numCols }, (_, i) => analyzeColumnStats(dataRows, i));
  const headerRoles = hasHeader ? rawHeaders.map((h) => matchHeaderRole(h)) : new Array(numCols).fill(null);
  const roles = new Array(numCols).fill(null);

  // 1. Mark obvious serial/ID columns as skip
  for (let i = 0; i < numCols; i += 1) {
    if (headerRoles[i] === 'skip' || (!hasHeader && stats[i].isSerial)) {
      roles[i] = 'skip';
    }
  }

  // 2. Detect PHONE column (mandatory) — prioritize actual phone content!
  let phoneIdx = -1;
  let bestPhoneScore = 0;
  for (let i = 0; i < numCols; i += 1) {
    if (roles[i] === 'skip') continue;
    let score = stats[i].phoneRate * 100;
    if (headerRoles[i] === 'phone') score += 45;
    if (stats[i].emailRate > 0.3) score -= 50;
    if (score > bestPhoneScore && (stats[i].phoneRate >= 0.25 || headerRoles[i] === 'phone')) {
      bestPhoneScore = score;
      phoneIdx = i;
    }
  }
  if (phoneIdx >= 0) roles[phoneIdx] = 'phone';

  // 3. Detect EMAIL column
  let emailIdx = -1;
  let bestEmailScore = 0;
  for (let i = 0; i < numCols; i += 1) {
    if (roles[i]) continue;
    let score = stats[i].emailRate * 100;
    if (headerRoles[i] === 'email') score += 45;
    if (score > bestEmailScore && (stats[i].emailRate >= 0.25 || headerRoles[i] === 'email')) {
      bestEmailScore = score;
      emailIdx = i;
    }
  }
  if (emailIdx >= 0) roles[emailIdx] = 'email';

  // 4. Detect NAME column (mandatory)
  let nameIdx = -1;
  let bestNameScore = -Infinity;
  for (let i = 0; i < numCols; i += 1) {
    if (roles[i]) continue;
    if (stats[i].numericRate > 0.8 || stats[i].dateRate > 0.6 || stats[i].budgetRate > 0.6) continue;
    let score = 0;
    if (headerRoles[i] === 'name') score += 100;
    else if (headerRoles[i]) score -= 35; // already clearly another CRM header like City/Project/Notes
    // Content score: alphabetic, high uniqueness across rows, reasonable short length (1-4 words)
    score += stats[i].alphaRate * 35;
    score += stats[i].uniqueRatio * 40;
    if (stats[i].avgLen >= 2 && stats[i].avgLen <= 28) score += 15;
    else if (stats[i].avgLen > 45) score -= 20;
    if (stats[i].avgWords >= 1 && stats[i].avgWords <= 3.5) score += 10;
    // Slight preference for earlier columns (Name is usually column 0 or 1)
    score -= i * 2;
    if (score > bestNameScore && (headerRoles[i] === 'name' || stats[i].alphaRate >= 0.5)) {
      bestNameScore = score;
      nameIdx = i;
    }
  }
  if (nameIdx >= 0) roles[nameIdx] = 'name';

  // 5. Map headers that match the company's qualification schema first (by label or key)
  const qFields = Array.isArray(options.qualificationFields) ? options.qualificationFields.filter((f) => f && f.key) : [];
  if (hasHeader && qFields.length) {
    const usedQ = new Set();
    for (let i = 0; i < numCols; i += 1) {
      if (roles[i]) continue;
      const h = normToken(rawHeaders[i]);
      if (!h) continue;
      const f = qFields.find((q) => !usedQ.has(q.key) && (normToken(q.label) === h || normToken(q.key) === h));
      if (f) {
        roles[i] = `q:${f.key}`;
        usedQ.add(f.key);
      }
    }
  }

  // 5b. Assign remaining known CRM roles by header (single-owner roles)
  const usedRoles = new Set(roles.filter(Boolean));
  const singleRoles = ['project', 'city', 'budget', 'requirementSummary', 'leadSource', 'assignedAgent', 'consentBasis'];
  for (let i = 0; i < numCols; i += 1) {
    if (roles[i]) continue;
    const hr = headerRoles[i];
    if (hr && singleRoles.includes(hr) && !usedRoles.has(hr)) {
      roles[i] = hr;
      usedRoles.add(hr);
    }
  }

  // 6. Content heuristics for remaining unmapped columns (especially on headerless sheets)
  for (let i = 0; i < numCols; i += 1) {
    if (roles[i]) continue;
    if (stats[i].mTotal === 0) {
      roles[i] = 'skip';
      continue;
    }
    // On a headerless sheet, a repeating descriptive column (like "Signature Global City 81 Sector-81") maps cleanly to project
    if (!hasHeader && !usedRoles.has('project') && stats[i].alphaRate >= 0.6 && (stats[i].uniqueRatio <= 0.6 || i >= 2)) {
      roles[i] = 'project';
      usedRoles.add('project');
      continue;
    }
    // Preserve EVERY other column from the uploaded sheet as a dynamic custom field!
    roles[i] = 'custom';
  }

  const columns = Array.from({ length: numCols }, (_, i) => {
    const role = roles[i] || 'custom';
    const sampleVal = dataRows.find((r) => cleanOptionalCell(r[i]))?.[i] || '';
    const inferredLabel = hasHeader
      ? rawHeaders[i]
      : (ROLE_DEFAULT_LABEL[role] || `Column ${i + 1}`);
    return {
      index: i,
      rawHeader: rawHeaders[i],
      label: inferredLabel,
      role,
      sample: sampleVal
    };
  });

  return {
    matrix,
    hasHeader,
    autoHasHeader,
    skippedBannerRows,
    columns,
    dataRows
  };
}

/**
 * Builds normalized preview rows and ready-to-import lead payloads from analyzed sheet data.
 * Enforces mandatory Name AND valid Phone Number on every row.
 */
export function buildImportRows({
  dataRows = [],
  columns = [],
  existingPhones = new Set(),
  importConsentChecked = false
}) {
  const seenInSheet = new Set();
  const findCol = (role) => columns.find((c) => c.role === role);
  const nameCol = findCol('name');
  const phoneCol = findCol('phone');
  const emailCol = findCol('email');
  const businessNameCol = findCol('businessName');
  const businessTypeCol = findCol('businessType');
  const websiteCol = findCol('website');
  const projectCol = findCol('project');
  const serviceInterestCol = findCol('serviceInterest');
  const cityCol = findCol('city');
  const budgetCol = findCol('budget');
  const notesCol = findCol('requirementSummary');
  const sourceCol = findCol('leadSource');
  const agentCol = findCol('assignedAgent');
  const consentCol = findCol('consentBasis');
  const qualCols = columns.filter((c) => typeof c.role === 'string' && c.role.startsWith('q:'));
  const customCols = columns.filter((c) => c.role === 'custom');

  const rows = dataRows.map((cols, idx) => {
    const rawName = nameCol ? (cols[nameCol.index] || '') : '';
    const name = cleanNameCell(rawName);
    const rawPhone = phoneCol ? (cols[phoneCol.index] || '') : '';
    const normalizedPhone = normalizeImportPhone(rawPhone);

    const rawEmail = emailCol ? cleanOptionalCell(cols[emailCol.index] || '') : '';
    const email = rawEmail && EMAIL_RE.test(rawEmail) ? rawEmail : '';
    const businessName = businessNameCol ? cleanOptionalCell(cols[businessNameCol.index] || '') : '';
    const businessType = businessTypeCol ? cleanOptionalCell(cols[businessTypeCol.index] || '') : '';
    const website = websiteCol ? cleanOptionalCell(cols[websiteCol.index] || '') : '';
    const project = projectCol ? cleanOptionalCell(cols[projectCol.index] || '') : '';
    const serviceInterests = serviceInterestCol
      ? cleanOptionalCell(cols[serviceInterestCol.index] || '').split(/[;,|]/).map((x) => x.trim()).filter(Boolean)
      : [];
    const city = cityCol ? cleanOptionalCell(cols[cityCol.index] || '') : '';
    const budget = budgetCol ? cleanOptionalCell(cols[budgetCol.index] || '') : '';
    const qualification = {};
    for (const col of qualCols) {
      const val = cleanOptionalCell(cols[col.index] || '');
      if (val) qualification[col.role.slice(2)] = val;
    }
    const requirementSummary = notesCol ? cleanOptionalCell(cols[notesCol.index] || '') : '';
    const leadSource = sourceCol ? cleanOptionalCell(cols[sourceCol.index] || '') : '';
    const assignedAgent = agentCol ? cleanOptionalCell(cols[agentCol.index] || '') : '';
    const sheetConsent = consentCol ? cleanOptionalCell(cols[consentCol.index] || '') : '';

    const customFields = {};
    for (const col of customCols) {
      const val = cleanOptionalCell(cols[col.index] || '');
      if (val) customFields[col.label] = val;
    }

    const missingName = !name;
    const missingPhone = !String(rawPhone || '').trim();
    const invalidPhone = Boolean(!missingPhone && !normalizedPhone);
    const isDuplicate = Boolean(
      !missingName && !missingPhone && !invalidPhone &&
      (existingPhones.has(normalizedPhone) || seenInSheet.has(normalizedPhone))
    );
    if (normalizedPhone && !missingName) seenInSheet.add(normalizedPhone);

    const consentBasis = importConsentChecked
      ? (sheetConsent || 'Imported opted-in list')
      : 'pending_verification';

    let status = 'ready';
    let statusReason = 'Ready';
    if (missingName && (missingPhone || invalidPhone)) {
      status = 'invalid';
      statusReason = 'Missing name & phone';
    } else if (missingName) {
      status = 'invalid';
      statusReason = 'Missing name';
    } else if (missingPhone) {
      status = 'invalid';
      statusReason = 'Missing phone';
    } else if (invalidPhone) {
      status = 'invalid';
      statusReason = 'Invalid phone';
    } else if (isDuplicate) {
      status = 'duplicate';
      statusReason = 'Duplicate (will skip)';
    }

    return {
      rowNum: idx + 1,
      name,
      rawName,
      rawPhone,
      normalizedPhone,
      email,
      businessName,
      businessType,
      website,
      project,
      serviceInterests,
      city,
      budget,
      qualification,
      requirementSummary,
      leadSource: leadSource || 'csv_import',
      assignedAgent,
      consentBasis,
      customFields,
      missingName,
      missingPhone,
      invalidPhone,
      isDuplicate,
      status,
      statusReason
    };
  });

  const readyRows = rows.filter((r) => r.status === 'ready');
  const duplicateRows = rows.filter((r) => r.status === 'duplicate');
  const invalidRows = rows.filter((r) => r.status === 'invalid');

  return {
    rows,
    readyRows,
    duplicateRows,
    invalidRows,
    hasRequiredMapping: Boolean(nameCol && phoneCol && nameCol.index !== phoneCol.index)
  };
}
