import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Download, FileSpreadsheet, Upload } from 'lucide-react';
import { FriendlyErrorNotice, Modal, StatusNotice } from '../../components/UI.jsx';
import { apiFetch } from '../../lib/api.js';
import {
  getSheetFieldOptions,
  analyzeSheetMatrix,
  buildImportRows,
  normalizeImportPhone,
  parseDelimitedMatrix
} from '../../lib/sheetImport.js';
import { humanizeError } from '../../lib/friendlyErrors.js';

const SINGLE_SLOT_ROLES = new Set([
  'name', 'phone', 'email', 'businessName', 'businessType', 'website', 'serviceInterest', 'project', 'city',
  'requirementSummary', 'leadSource', 'assignedAgent'
]);

const isSingleSlotRole = (role) => SINGLE_SLOT_ROLES.has(role) || String(role || '').startsWith('q:');

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export default function LeadImportModal({
  open = false,
  companyName = 'Your Company',
  company = null,
  onClose,
  onImported
}) {
  const [csvText, setCsvText] = useState('');
  const [rawMatrix, setRawMatrix] = useState([]);
  const [sheetMeta, setSheetMeta] = useState(null);
  const [hasHeaderRow, setHasHeaderRow] = useState(true);
  const [sheetColumns, setSheetColumns] = useState([]);
  const [sheetDataRows, setSheetDataRows] = useState([]);
  const [existingPhoneSet, setExistingPhoneSet] = useState(() => new Set());
  const [duplicateStrategy, setDuplicateStrategy] = useState('skip'); // 'skip' | 'update_empty'

  const [sheetLoading, setSheetLoading] = useState(false);
  const [sheetParseError, setSheetParseError] = useState('');
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState(null);
  const [errorObj, setErrorObj] = useState(null);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setSheetParseError('');
    setErrorObj(null);
    apiFetch('/api/leads?limit=200')
      .then((res) => {
        const set = new Set((res.leads || []).map((l) => normalizeImportPhone(l.normalizedPhone || l.phone)).filter(Boolean));
        setExistingPhoneSet(set);
      })
      .catch(() => {});
  }, [open]);

  const qualificationFields = company?.profile?.qualification?.fields;
  const applyAnalyzedMatrix = useCallback((matrix, headerOverride = undefined) => {
    setRawMatrix(matrix);
    setResult(null);
    setSheetParseError('');
    const analyzed = analyzeSheetMatrix(matrix, { ...(headerOverride !== undefined ? { hasHeader: headerOverride } : {}), qualificationFields });
    setHasHeaderRow(analyzed.hasHeader);
    setSheetColumns(analyzed.columns);
    setSheetDataRows(analyzed.dataRows);
  }, [qualificationFields]);

  const handleSheetFile = async (file, requestedSheetIndex = 0, cachedBase64 = '') => {
    if (!file && !cachedBase64) return;
    setSheetLoading(true);
    setSheetParseError('');
    setResult(null);
    try {
      const filename = file?.name || sheetMeta?.filename || 'sheet.xlsx';
      if (file && !/\.xlsx?$/i.test(filename)) {
        const text = await file.text();
        setCsvText(text);
        setSheetMeta({ filename, format: 'csv', sheetNames: ['Sheet1'], activeSheetIndex: 0, fileBase64: '' });
        applyAnalyzedMatrix(parseDelimitedMatrix(text));
        return;
      }
      const fileBase64 = cachedBase64 || arrayBufferToBase64(await file.arrayBuffer());
      const res = await apiFetch('/api/leads/parse-sheet', {
        method: 'POST',
        body: JSON.stringify({ filename, fileBase64, sheetIndex: requestedSheetIndex })
      });
      const matrix = res.matrix || [];
      setSheetMeta({
        filename,
        format: res.format || 'xlsx',
        sheetNames: res.sheetNames || ['Sheet1'],
        activeSheetIndex: res.activeSheetIndex ?? requestedSheetIndex,
        fileBase64
      });
      setCsvText('');
      applyAnalyzedMatrix(matrix);
      if (matrix.length === 0) setSheetParseError('This worksheet appears empty.');
    } catch (err) {
      setSheetParseError(err?.message || 'Could not parse this file. Upload a valid .xlsx or .csv file.');
    } finally {
      setSheetLoading(false);
    }
  };

  const handleColumnRoleChange = (colIndex, nextRole) => {
    setSheetColumns((prev) => prev.map((col) => {
      if (col.index === colIndex) return { ...col, role: nextRole };
      if (isSingleSlotRole(nextRole) && col.role === nextRole) return { ...col, role: 'custom' };
      return col;
    }));
  };

  const analysis = buildImportRows({
    dataRows: sheetDataRows,
    columns: sheetColumns,
    existingPhones: duplicateStrategy === 'update_empty' ? new Set() : existingPhoneSet,
    importConsentChecked: false
  });

  // Extra email validation check on preview rows
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const approvedServiceNames = new Set(
    [...(company?.profile?.services || []), ...(company?.profile?.products || [])]
      .filter((item) => item && typeof item === 'object' && item.status === 'confirmed')
      .map((item) => String(item.name || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const validatedReady = [];
  const clientInvalid = [...analysis.invalidRows];
  for (const r of analysis.readyRows) {
    if (r.email && !emailRegex.test(r.email)) {
      clientInvalid.push({ ...r, reason: 'Invalid email address' });
    } else if (r.website && !/^https?:\/\/[^\s]+$/i.test(r.website)) {
      clientInvalid.push({ ...r, reason: 'Website must start with http:// or https://' });
    } else if ((r.serviceInterests || []).some((service) => !approvedServiceNames.has(String(service).trim().toLowerCase()))) {
      clientInvalid.push({ ...r, reason: 'Interested service is not in this company’s approved service catalog' });
    } else {
      validatedReady.push(r);
    }
  }

  const handleImport = async () => {
    if (!analysis.hasRequiredMapping || validatedReady.length === 0) return;
    setImporting(true);
    setErrorObj(null);
    setProgress('');
    try {
      const BATCH_SIZE = 250;
      let totalImported = 0;
      let totalUpdated = 0;
      let totalDups = analysis.duplicateRows.length;
      const failedRows = clientInvalid.map((r) => ({
        name: r.name || '',
        phone: r.phone || r.rawPhone || '',
        email: r.email || '',
        reason: r.reason || 'Invalid row'
      }));

      for (let offset = 0; offset < validatedReady.length; offset += BATCH_SIZE) {
        const chunk = validatedReady.slice(offset, offset + BATCH_SIZE);
        if (validatedReady.length > BATCH_SIZE) {
          setProgress(`Importing ${Math.min(offset + chunk.length, validatedReady.length)} of ${validatedReady.length}…`);
        }
        const res = await apiFetch('/api/leads/import', {
          method: 'POST',
          body: JSON.stringify({
            duplicateStrategy,
            leads: chunk.map((r) => ({
              name: r.name,
              phone: r.normalizedPhone,
              email: r.email,
              businessName: r.businessName,
              businessType: r.businessType,
              website: r.website,
              serviceInterests: r.serviceInterests || [],
              project: r.project,
              city: r.city,
              qualification: r.qualification || {},
              requirementSummary: r.requirementSummary,
              leadSource: r.leadSource || 'csv_import',
              ...(r.assignedAgent ? { assignedAgent: r.assignedAgent } : {}),
              customFields: r.customFields,
            }))
          })
        });
        totalImported += res.count ?? 0;
        totalUpdated += res.updatedCount ?? 0;
        totalDups += res.skippedDuplicatesCount ?? 0;
        for (const bad of (res.invalidRows || [])) {
          failedRows.push({ name: bad.name || '', phone: bad.phone || '', email: bad.email || '', reason: bad.reason || 'Invalid row' });
        }
      }

      setResult({
        totalRows: sheetDataRows.length,
        imported: totalImported,
        updated: totalUpdated,
        skippedDuplicates: totalDups,
        invalid: failedRows.length,
        failedRows
      });
      onImported?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setProgress('');
      setImporting(false);
    }
  };

  const downloadFailedRows = () => {
    if (!result?.failedRows?.length) return;
    const esc = (v) => {
      const s = String(v ?? '').trim();
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const csv = '\uFEFF' + [
      ['Name', 'Phone', 'Email', 'Reason'].join(','),
      ...result.failedRows.map((r) => [r.name, r.phone, r.email, r.reason].map(esc).join(','))
    ].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'failed-customer-import-rows.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Import Customers (CSV / Excel)"
      subtitle="Upload a spreadsheet, map columns, validate numbers, and import safely without automatically calling anyone."
      maxWidth="max-w-4xl"
    >
      <div className="space-y-4 text-xs">
        {errorObj && <FriendlyErrorNotice error={errorObj} onDismiss={() => setErrorObj(null)} />}
        {sheetParseError && <StatusNotice type="error">{sheetParseError}</StatusNotice>}

        {/* Step 1: Upload File or Paste */}
        <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/40 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 flex items-center justify-center">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <div className="font-bold text-slate-900 dark:text-white">
                {sheetMeta ? `Loaded: ${sheetMeta.filename}` : 'Upload Excel (.xlsx) or CSV File'}
              </div>
              <div className="text-[11px] text-slate-500">
                Customer Name and Mobile Number are required. Country codes are normalized automatically.
              </div>
            </div>
          </div>
          <label className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white px-4 py-2 font-semibold cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            {sheetLoading ? 'Reading File…' : 'Choose File'}
            <input
              type="file"
              accept=".csv,.tsv,.txt,.xlsx"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleSheetFile(f);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {/* Optional Paste Box when no Excel loaded */}
        {!sheetMeta?.fileBase64 && (
          <textarea
            rows={3}
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setSheetMeta(null);
              applyAnalyzedMatrix(parseDelimitedMatrix(e.target.value));
            }}
            placeholder="Or paste rows here (Name, Mobile Number, Email, City, Project, Notes…)"
            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 p-3 font-mono text-[11px]"
          />
        )}

        {/* Sheet Tab Selector + Header Toggle */}
        {rawMatrix.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 dark:bg-slate-950/50 rounded-xl px-3.5 py-2.5 border border-slate-200/80 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-3">
              {sheetMeta?.sheetNames?.length > 1 && (
                <label className="inline-flex items-center gap-1.5 font-semibold">
                  <span>Sheet:</span>
                  <select
                    value={sheetMeta.activeSheetIndex}
                    onChange={(e) => handleSheetFile(null, Number(e.target.value), sheetMeta.fileBase64)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1"
                  >
                    {sheetMeta.sheetNames.map((n, idx) => <option key={n} value={idx}>{n}</option>)}
                  </select>
                </label>
              )}
              <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium">
                <input
                  type="checkbox"
                  checked={hasHeaderRow}
                  onChange={(e) => applyAnalyzedMatrix(rawMatrix, e.target.checked)}
                />
                First row contains column headers
              </label>
            </div>

            <label className="inline-flex items-center gap-1.5 font-semibold">
              <span>Duplicate Handling:</span>
              <select
                value={duplicateStrategy}
                onChange={(e) => setDuplicateStrategy(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs"
              >
                <option value="skip">Skip duplicate (Recommended)</option>
                <option value="update_empty">Update empty fields only</option>
              </select>
            </label>
          </div>
        )}

        {/* Step 2: Column Mapping */}
        {sheetColumns.length > 0 && (
          <div className="space-y-2">
            <div className="font-bold text-slate-900 dark:text-white">Map Columns</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
              {sheetColumns.map((col) => (
                <div key={col.index} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-1">
                  <div className="text-[10px] font-semibold text-slate-400 truncate" title={col.header}>
                    Column {col.index + 1}: {col.header || '(Unnamed)'}
                  </div>
                  <select
                    value={col.role}
                    onChange={(e) => handleColumnRoleChange(col.index, e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-[11px] font-semibold"
                  >
                    {getSheetFieldOptions(qualificationFields).map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Step 3: Validation Preview */}
        {sheetDataRows.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
              <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-1">Total Rows: {sheetDataRows.length}</span>
              <span className="rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 px-2.5 py-1">
                Ready to Import: {validatedReady.length}
              </span>
              <span className="rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 px-2.5 py-1">
                Duplicates: {analysis.duplicateRows.length}
              </span>
              <span className="rounded-full bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 px-2.5 py-1">
                Invalid: {clientInvalid.length}
              </span>
            </div>

            {!analysis.hasRequiredMapping && (
              <StatusNotice type="warning">Map both <strong>Customer Name</strong> and <strong>Mobile Number</strong> columns to continue.</StatusNotice>
            )}

            <div className="max-h-44 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-[11px]">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 uppercase text-[10px] sticky top-0">
                  <tr>
                    <th className="px-3 py-2">Name</th>
                    <th className="px-3 py-2">Normalized Phone</th>
                    <th className="px-3 py-2">Email</th>
                    <th className="px-3 py-2">Business</th>
                    <th className="px-3 py-2">Interested Service</th>
                    <th className="px-3 py-2">Legacy Project</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {validatedReady.slice(0, 6).map((r, i) => (
                    <tr key={`ok-${i}`}>
                      <td className="px-3 py-1.5 font-semibold">{r.name}</td>
                      <td className="px-3 py-1.5 font-mono">{r.normalizedPhone}</td>
                      <td className="px-3 py-1.5 text-slate-500">{r.email || '—'}</td>
                      <td className="px-3 py-1.5">{r.businessName || r.businessType || '—'}</td>
                      <td className="px-3 py-1.5">{(r.serviceInterests || []).join(', ') || '—'}</td>
                      <td className="px-3 py-1.5">{r.project || '—'}</td>
                      <td className="px-3 py-1.5 text-emerald-700 font-semibold">Valid</td>
                    </tr>
                  ))}
                  {clientInvalid.slice(0, 4).map((r, i) => (
                    <tr key={`bad-${i}`} className="bg-rose-50/40 dark:bg-rose-950/20">
                      <td className="px-3 py-1.5">{r.name || '—'}</td>
                      <td className="px-3 py-1.5 font-mono">{r.phone || r.rawPhone || '—'}</td>
                      <td className="px-3 py-1.5">{r.email || '—'}</td>
                      <td className="px-3 py-1.5">{r.businessName || r.businessType || '—'}</td>
                      <td className="px-3 py-1.5">{(r.serviceInterests || []).join(', ') || '—'}</td>
                      <td className="px-3 py-1.5">{r.project || '—'}</td>
                      <td className="px-3 py-1.5 text-rose-600 font-semibold">{r.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3 text-[11px] text-slate-600 dark:text-slate-300">
              Imported contacts stay at <strong>Pending Verification</strong>. Import never grants call or WhatsApp permission and never starts a call.
            </div>
          </div>
        )}

        {/* Step 6: Import Summary */}
        {result && (
          <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/25 p-4 space-y-3">
            <div className="flex items-center gap-2 font-bold text-sm text-emerald-900 dark:text-emerald-200">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              Import Complete
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
              {[
                ['Total Rows', result.totalRows],
                ['Imported', result.imported],
                ['Updated', result.updated],
                ['Skipped Duplicates', result.skippedDuplicates],
                ['Invalid', result.invalid]
              ].map(([lbl, val]) => (
                <div key={lbl} className="rounded-lg bg-white dark:bg-slate-900 border border-emerald-100 dark:border-emerald-900 px-2 py-2">
                  <div className="text-[10px] text-slate-500">{lbl}</div>
                  <div className="text-base font-bold text-slate-900 dark:text-white">{val}</div>
                </div>
              ))}
            </div>
            {result.failedRows.length > 0 && (
              <button
                type="button"
                onClick={downloadFailedRows}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 px-3 py-1.5 font-semibold"
              >
                <Download className="w-3.5 h-3.5" />
                Download Failed Rows ({result.failedRows.length}) for Correction
              </button>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
          <span className="text-[11px] text-slate-500">{progress}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 font-semibold text-slate-600 hover:bg-slate-50"
            >
              Close
            </button>
            <button
              type="button"
              disabled={importing || !analysis.hasRequiredMapping || validatedReady.length === 0}
              onClick={handleImport}
              className="rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-45 text-white px-5 py-2 font-semibold"
            >
              {importing ? 'Importing…' : `Import ${validatedReady.length} Valid Row${validatedReady.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
