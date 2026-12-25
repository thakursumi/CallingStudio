import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  FileUp,
  Maximize2,
  Minimize2,
  Plus,
  RotateCcw,
  Star
} from 'lucide-react';
import { Card, CardHeader, Modal, StatusNotice, StatusPill } from '../UI.jsx';
import { formatDateTime } from '../../lib/api.js';

const DIRECTION_LABELS = {
  both: 'Incoming & Outgoing',
  inbound: 'Incoming Calls',
  outbound: 'Outgoing Calls'
};

function detectGreetingMismatch(assistantName = '', inboundGreeting = '', outboundGreeting = '') {
  const cleanAssistant = String(assistantName || '').trim();
  if (!cleanAssistant) return null;
  const combined = `${inboundGreeting || ''}\n${outboundGreeting || ''}`;
  // Match patterns like "se Geetakshi baat kar rahi hoon", "main Geetakshi bol rahi hoon", "I am Geetakshi"
  const patterns = [
    /\bse\s+([A-Za-z\u0900-\u097f]{2,24})\s+(?:baat|bol)\s+(?:kar\s+)?rah/i,
    /\bmain\s+([A-Za-z\u0900-\u097f]{2,24})\s+(?:baat|bol)\s+(?:kar\s+)?rah/i,
    /\b(?:i\s+am|this\s+is|my\s+name\s+is)\s+([A-Za-z]{2,24})\b/i
  ];
  for (const re of patterns) {
    const m = combined.match(re);
    if (m && m[1]) {
      const spokenName = m[1].trim();
      const ignoreWords = new Set(['aapki', 'apki', 'ai', 'assistant', 'calling', 'speaking']);
      if (!ignoreWords.has(spokenName.toLowerCase()) && spokenName.toLowerCase() !== cleanAssistant.toLowerCase()) {
        return { expected: cleanAssistant, found: spokenName };
      }
    }
  }
  return null;
}

export default function CallingScriptTab({
  scripts = [],
  activeScript = null,
  showArchived = false,
  onToggleShowArchived,
  onSelectScript,
  onCreateScript,
  onRenameScript,
  onDuplicateScript,
  onArchiveScript,
  onSetDefaultScript,
  onExportScript,
  onOpenImport,
  fields,
  onUpdateField,
  canEdit = false,
  retrievalError = '',
  onRetryLoad,
  companyName = 'Your Company',
  projectDefault = ''
}) {
  const [scriptSubTab, setScriptSubTab] = useState('common'); // 'common' | 'inbound' | 'outbound'
  const [expandedEditor, setExpandedEditor] = useState(false);

  // Create / Rename modals
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    project: projectDefault,
    callDirection: 'outbound',
    notes: ''
  });
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [modalBusy, setModalBusy] = useState(false);

  const identityMismatch = useMemo(
    () => detectGreetingMismatch(fields.assistantDisplayName, fields.inboundGreeting, fields.outboundGreeting),
    [fields.assistantDisplayName, fields.inboundGreeting, fields.outboundGreeting]
  );

  const handleFixIdentityMismatch = () => {
    if (!identityMismatch || !canEdit) return;
    const re = new RegExp(`\\b${identityMismatch.found.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
    if (fields.inboundGreeting) {
      onUpdateField('inboundGreeting', fields.inboundGreeting.replace(re, identityMismatch.expected));
    }
    if (fields.outboundGreeting) {
      onUpdateField('outboundGreeting', fields.outboundGreeting.replace(re, identityMismatch.expected));
    }
  };

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    if (!createForm.name.trim()) return;
    setModalBusy(true);
    try {
      await onCreateScript?.({
        name: createForm.name.trim(),
        companyName,
        project: createForm.project.trim() || projectDefault,
        callDirection: createForm.callDirection,
        notes: createForm.notes.trim()
      });
      setCreateOpen(false);
      setCreateForm({ name: '', project: projectDefault, callDirection: 'outbound', notes: '' });
    } finally {
      setModalBusy(false);
    }
  };

  const handleRenameSubmit = async (e) => {
    e.preventDefault();
    if (!activeScript || !renameValue.trim()) return;
    setModalBusy(true);
    try {
      await onRenameScript?.(activeScript.scriptId, renameValue.trim());
      setRenameOpen(false);
    } finally {
      setModalBusy(false);
    }
  };

  const editorHeightClass = expandedEditor ? 'min-h-[680px]' : 'min-h-[480px]';
  const charCountCommon = String(fields.commonInstructions || '').length;
  const charCountInbound = String(fields.inboundScript || '').length;
  const charCountOutbound = String(fields.outboundScript || '').length;

  return (
    <div className="space-y-5">
      {/* Clear retrieval error banner (never silently show an empty script editor) */}
      {retrievalError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-rose-900">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">Could not load the saved calling script</div>
              <p className="mt-0.5">{retrievalError}</p>
            </div>
          </div>
          {onRetryLoad && (
            <button
              type="button"
              onClick={onRetryLoad}
              className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700"
            >
              Retry Loading Script
            </button>
          )}
        </div>
      )}

      {/* Identity Consistency Notice (e.g., Priya vs Geetakshi in Greeting) */}
      {identityMismatch && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-100">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">Assistant Name Mismatch Detected</div>
              <p className="mt-0.5">
                Your assistant name is set to <strong>{identityMismatch.expected}</strong>, but the greeting introduces{' '}
                <strong>{identityMismatch.found}</strong>. Aligning them keeps incoming calls, outgoing calls, and previews consistent.
              </p>
            </div>
          </div>
          {canEdit && (
            <button
              type="button"
              onClick={handleFixIdentityMismatch}
              className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold shrink-0"
            >
              Update Greeting to &ldquo;{identityMismatch.expected}&rdquo;
            </button>
          )}
        </div>
      )}

      {/* Script Library Bar (Multiple Calling Scripts per Company & Project) */}
      <Card>
        <div className="p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-200 shrink-0">
              Calling Script:
            </label>
            <select
              value={activeScript?.scriptId || ''}
              onChange={(e) => onSelectScript?.(e.target.value)}
              aria-label="Select calling script"
              className="min-w-[260px] max-w-md rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white focus:border-teal-500 focus:outline-none"
            >
              {scripts.map((s) => (
                <option key={s.scriptId} value={s.scriptId}>
                  {s.name}
                  {s.isDefault ? ' (Default)' : ''}
                  {s.publishedVersion ? ` · Live v${s.publishedVersion}` : ' · Draft'}
                  {s.status === 'archived' ? ' [Archived]' : ''}
                </option>
              ))}
            </select>

            {activeScript && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <StatusPill tone={activeScript.publishedVersion ? 'emerald' : 'amber'}>
                  {activeScript.publishedVersion ? `Published v${activeScript.publishedVersion}` : `Draft v${activeScript.draftVersion || 1}`}
                </StatusPill>
                <StatusPill tone="teal">
                  {DIRECTION_LABELS[activeScript.callDirection] || 'Incoming & Outgoing'}
                </StatusPill>
                {activeScript.isDefault && (
                  <StatusPill tone="indigo">
                    <Star className="w-3 h-3" /> Default
                  </StatusPill>
                )}
                {activeScript.status === 'archived' && (
                  <StatusPill tone="slate">Archived</StatusPill>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold"
                >
                  <Plus className="w-3.5 h-3.5" /> New Script
                </button>
                <button
                  type="button"
                  onClick={onOpenImport}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold hover:bg-slate-50"
                >
                  <FileUp className="w-3.5 h-3.5 text-teal-600" /> Import
                </button>
              </>
            )}
            {activeScript && (
              <>
                <button
                  type="button"
                  onClick={() => onExportScript?.(activeScript.scriptId)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold hover:bg-slate-50"
                >
                  <Download className="w-3.5 h-3.5" /> Export
                </button>
                {canEdit && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setRenameValue(activeScript.name || '');
                        setRenameOpen(true);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold hover:bg-slate-50"
                      title="Rename script"
                    >
                      <Edit3 className="w-3.5 h-3.5" /> Rename
                    </button>
                    <button
                      type="button"
                      onClick={() => onDuplicateScript?.(activeScript.scriptId)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold hover:bg-slate-50"
                      title="Duplicate script"
                    >
                      <Copy className="w-3.5 h-3.5" /> Duplicate
                    </button>
                    {!activeScript.isDefault && activeScript.status !== 'archived' && (
                      <button
                        type="button"
                        onClick={() => onSetDefaultScript?.(activeScript.scriptId)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-teal-200 bg-teal-50/70 text-teal-700 font-semibold hover:bg-teal-100"
                      >
                        <Star className="w-3.5 h-3.5" /> Set Default
                      </button>
                    )}
                    {!activeScript.isDefault && (
                      <button
                        type="button"
                        onClick={() => onArchiveScript?.(activeScript.scriptId, activeScript.status === 'archived' ? 'active' : 'archived')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 font-semibold hover:bg-slate-100"
                      >
                        {activeScript.status === 'archived' ? <RotateCcw className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                        {activeScript.status === 'archived' ? 'Restore' : 'Archive'}
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {/* Script Metadata Strip */}
        {activeScript && (
          <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/30 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>Company: <strong className="text-slate-700 dark:text-slate-200">{activeScript.companyName || companyName}</strong></span>
              <span>Project: <strong className="text-slate-700 dark:text-slate-200">{activeScript.project || projectDefault}</strong></span>
              <span>Draft Revision: <strong className="text-slate-700 dark:text-slate-200">r{activeScript.draftVersion || 1}</strong></span>
              <span>Last Updated: <strong className="text-slate-700 dark:text-slate-200">{formatDateTime(activeScript.updatedAt)}</strong></span>
            </div>
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => onToggleShowArchived?.(e.target.checked)}
              />
              <span>Show archived scripts</span>
            </label>
          </div>
        )}
      </Card>

      {/* Main Full-Width Calling Script Workspace (Directly in Simple Mode!) */}
      <Card>
        <CardHeader
          title="Calling Script Editor"
          subtitle="Write or edit your complete script in natural Hindi, English, Hinglish, or Devanagari. Supported variables: {{user_name}}, {{customer_city}}, {{budget_interest}}."
          action={
            <button
              type="button"
              onClick={() => setExpandedEditor((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50"
            >
              {expandedEditor ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              {expandedEditor ? 'Compact Height' : 'Expand Editor'}
            </button>
          }
        />

        <div className="p-5 space-y-5 text-xs">
          {/* 3 Clean Script Section Tabs */}
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            {[
              { id: 'common', label: 'Common Conversation Instructions (Full Script)', count: `${charCountCommon.toLocaleString()} chars` },
              { id: 'inbound', label: 'Incoming Call Script', count: charCountInbound > 0 ? `${charCountInbound} chars` : 'Greeting set' },
              { id: 'outbound', label: 'Outgoing Call Script', count: charCountOutbound > 0 ? `${charCountOutbound} chars` : 'Greeting set' }
            ].map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setScriptSubTab(st.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border transition ${
                  scriptSubTab === st.id
                    ? 'bg-teal-600 text-white border-teal-600 shadow-xs'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50'
                }`}
              >
                <span>{st.label}</span>
                <span className={`text-[10px] px-1.5 py-0.5 rounded-md ${scriptSubTab === st.id ? 'bg-teal-700 text-teal-50' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'}`}>
                  {st.count}
                </span>
              </button>
            ))}
          </div>

          {/* Section 1: Common Conversation Instructions (Complete Restored Active Script) */}
          {scriptSubTab === 'common' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block font-bold text-slate-800 dark:text-slate-200">
                    Incoming Call Greeting
                  </label>
                  <textarea
                    rows={2}
                    readOnly={!canEdit}
                    value={fields.inboundGreeting}
                    onChange={(e) => onUpdateField('inboundGreeting', e.target.value)}
                    placeholder="First sentence spoken when a customer calls the configured number..."
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm leading-relaxed focus:border-teal-500 focus:outline-none read-only:bg-slate-50 dark:read-only:bg-slate-900"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block font-bold text-slate-800 dark:text-slate-200">
                    Outgoing Call Greeting
                  </label>
                  <textarea
                    rows={2}
                    readOnly={!canEdit}
                    value={fields.outboundGreeting}
                    onChange={(e) => onUpdateField('outboundGreeting', e.target.value)}
                    placeholder="First sentence spoken on outgoing calls (supports {{user_name}})..."
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm leading-relaxed focus:border-teal-500 focus:outline-none read-only:bg-slate-50 dark:read-only:bg-slate-900"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="font-bold text-slate-800 dark:text-slate-200 text-sm">
                    Complete Calling Script &amp; Common Conversation Instructions
                  </label>
                  <span className="text-[11px] text-slate-500">
                    {charCountCommon.toLocaleString()} characters · Multi-line Hindi, English &amp; Hinglish supported
                  </span>
                </div>
                <textarea
                  readOnly={!canEdit}
                  value={fields.commonInstructions}
                  onChange={(e) => onUpdateField('commonInstructions', e.target.value)}
                  placeholder="Write or paste your full calling script, pitch, qualification flow, objection handling, and closing..."
                  className={`w-full ${editorHeightClass} rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-4 py-3.5 text-sm leading-relaxed text-slate-900 dark:text-slate-100 focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 focus:outline-none resize-y read-only:bg-slate-50 dark:read-only:bg-slate-900`}
                />
                <div className="flex items-center gap-2 text-[11px] text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Mandatory call-transfer tools, Do-Not-Call safeguards, and Calling Studio pronunciation rules are automatically protected when saving and publishing.
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Section 2: Incoming Call Script */}
          {scriptSubTab === 'inbound' && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="block font-bold text-slate-800 dark:text-slate-200 text-sm">
                  Incoming Greeting (First Sentence)
                </label>
                <p className="text-[11px] text-slate-500">
                  Spoken immediately when a customer dials the configured number.
                </p>
                <textarea
                  rows={3}
                  readOnly={!canEdit}
                  value={fields.inboundGreeting}
                  onChange={(e) => onUpdateField('inboundGreeting', e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-4 py-3 text-sm leading-relaxed focus:border-teal-500 focus:outline-none read-only:bg-slate-50"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block font-bold text-slate-800 dark:text-slate-200 text-sm">
                  Incoming Call Script Flow (Optional Add-on / Specific Instructions)
                </label>
                <p className="text-[11px] text-slate-500">
                  Define how the assistant should handle incoming customer enquiries (questions to ask, project explanation, appointment booking). Leave blank to use the Common Conversation Instructions for both directions.
                </p>
                <textarea
                  readOnly={!canEdit}
                  value={fields.inboundScript}
                  onChange={(e) => onUpdateField('inboundScript', e.target.value)}
                  placeholder="Optional incoming-specific flow, e.g. Step 1: Welcome caller and ask what they are looking for. Step 2: Understand their requirements & availability..."
                  className={`w-full ${editorHeightClass} rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-4 py-3.5 text-sm leading-relaxed focus:border-teal-500 focus:outline-none resize-y read-only:bg-slate-50`}
                />
              </div>
            </div>
          )}

          {/* Section 3: Outgoing Call Script */}
          {scriptSubTab === 'outbound' && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="block font-bold text-slate-800 dark:text-slate-200 text-sm">
                  Outgoing Greeting (First Sentence)
                </label>
                <p className="text-[11px] text-slate-500">
                  Spoken when placing an outbound call. Use <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800">{'{{user_name}}'}</code> to address the customer by name automatically.
                </p>
                <textarea
                  rows={3}
                  readOnly={!canEdit}
                  value={fields.outboundGreeting}
                  onChange={(e) => onUpdateField('outboundGreeting', e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-4 py-3 text-sm leading-relaxed focus:border-teal-500 focus:outline-none read-only:bg-slate-50"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block font-bold text-slate-800 dark:text-slate-200 text-sm">
                  Outgoing Call Script Flow (Optional Add-on / Outbound Pitch)
                </label>
                <p className="text-[11px] text-slate-500">
                  Write your outbound follow-up, new lead outreach, or appointment confirmation pitch here. Combines cleanly with your Common Conversation Instructions on publish.
                </p>
                <textarea
                  readOnly={!canEdit}
                  value={fields.outboundScript}
                  onChange={(e) => onUpdateField('outboundScript', e.target.value)}
                  placeholder="Optional outgoing-specific flow, e.g. Confirm whether customer has 2 minutes, reference their enquiry, ask key requirements & preferred appointment slot..."
                  className={`w-full ${editorHeightClass} rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-4 py-3.5 text-sm leading-relaxed focus:border-teal-500 focus:outline-none resize-y read-only:bg-slate-50`}
                />
              </div>
            </div>
          )}
        </div>
      </Card>

      {/* Create New Calling Script Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create New Calling Script"
        subtitle={`Create an additional calling script isolated to ${companyName}. It starts as a safe draft and never affects live calls until published.`}
        maxWidth="max-w-lg"
        footer={
          <>
            <button type="button" onClick={() => setCreateOpen(false)} className="px-3.5 py-2 rounded-lg border text-xs font-medium">Cancel</button>
            <button
              type="submit"
              form="create-call-script-form"
              disabled={modalBusy || !createForm.name.trim()}
              className="px-4 py-2 rounded-lg bg-teal-600 text-white text-xs font-semibold disabled:opacity-40"
            >
              {modalBusy ? 'Creating...' : 'Create Script Draft'}
            </button>
          </>
        }
      >
        <form id="create-call-script-form" onSubmit={handleCreateSubmit} className="space-y-3 text-xs">
          <label className="block space-y-1">
            <span className="font-semibold">Script Name *</span>
            <input
              required
              type="text"
              value={createForm.name}
              onChange={(e) => setCreateForm((p) => ({ ...p, name: e.target.value }))}
              placeholder={`e.g., ${projectDefault} — Appointment Confirmation`}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-semibold">Project</span>
              <input
                type="text"
                value={createForm.project}
                onChange={(e) => setCreateForm((p) => ({ ...p, project: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold">Call Direction</span>
              <select
                value={createForm.callDirection}
                onChange={(e) => setCreateForm((p) => ({ ...p, callDirection: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="both">Incoming &amp; Outgoing</option>
                <option value="outbound">Outgoing Calls</option>
                <option value="inbound">Incoming Calls</option>
              </select>
            </label>
          </div>
          <label className="block space-y-1">
            <span className="font-semibold">Notes (optional)</span>
            <input
              type="text"
              value={createForm.notes}
              onChange={(e) => setCreateForm((p) => ({ ...p, notes: e.target.value }))}
              placeholder="e.g., For weekend follow-up leads"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </label>
          <StatusNotice type="info">
            Your new script will start with a copy of your current company identity and guardrails so you can customise it safely.
          </StatusNotice>
        </form>
      </Modal>

      {/* Rename Script Modal */}
      <Modal
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="Rename Calling Script"
        maxWidth="max-w-md"
        footer={
          <>
            <button type="button" onClick={() => setRenameOpen(false)} className="px-3.5 py-2 rounded-lg border text-xs font-medium">Cancel</button>
            <button
              type="submit"
              form="rename-script-form"
              disabled={modalBusy || !renameValue.trim()}
              className="px-4 py-2 rounded-lg bg-teal-600 text-white text-xs font-semibold disabled:opacity-40"
            >
              {modalBusy ? 'Saving...' : 'Save Name'}
            </button>
          </>
        }
      >
        <form id="rename-script-form" onSubmit={handleRenameSubmit} className="space-y-3 text-xs">
          <label className="block space-y-1">
            <span className="font-semibold">New Script Name</span>
            <input
              required
              type="text"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </label>
        </form>
      </Modal>
    </div>
  );
}
