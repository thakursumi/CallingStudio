import { useState } from 'react';
import {
  Eye,
  GitCompare,
  History,
  Rocket,
  RotateCcw
} from 'lucide-react';
import { Card, CardHeader, EmptyState, FriendlyErrorNotice, Modal, StatusNotice, StatusPill } from '../UI.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { humanizeError, isProviderBlockedTestReport } from '../../lib/friendlyErrors.js';

function statusMeta(v, liveAppVersion) {
  const isLiveNow =
    v.lifecycleStatus === 'live' ||
    (liveAppVersion && Number(v.sarvamAppVersion) === Number(liveAppVersion));
  if (isLiveNow) return { label: 'Live Now', tone: 'emerald' };
  if (v.lifecycleStatus === 'tested') {
    return isProviderBlockedTestReport(v.testReport)
      ? { label: 'Provider Test Needed', tone: 'amber' }
      : { label: 'Ready to Publish', tone: 'teal' };
  }
  if (v.lifecycleStatus === 'committed' || Number(v.sarvamAppVersion) >= 1) return { label: `Published v${v.sarvamAppVersion}`, tone: 'sky' };
  if (v.lifecycleStatus === 'synced_draft') return { label: 'Synced Draft', tone: 'indigo' };
  if (v.lifecycleStatus === 'local_draft') return { label: 'Saved Draft', tone: 'amber' };
  return { label: 'Previous Version', tone: 'slate' };
}

export default function VersionHistoryTab({
  agent,
  versions = [],
  liveAppVersion = null,
  canEdit = false,
  isAdmin = false,
  onRestored,
  onPublished
}) {
  const [previewVer, setPreviewVer] = useState(null);
  const [compareLeft, setCompareLeft] = useState(null);
  const [compareRightId, setCompareRightId] = useState('');
  const [busyId, setBusyId] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState(null);

  const liveVersionDoc = versions.find((v) => v.lifecycleStatus === 'live' || (liveAppVersion && Number(v.sarvamAppVersion) === Number(liveAppVersion))) || versions[0] || null;

  const handleRestoreAsDraft = async (v) => {
    if (!agent?.agentId || !canEdit) return;
    setBusyId(`restore-${v.versionId}`);
    setError(null);
    setNotice('');
    try {
      const res = await apiFetch(`/api/agents/${agent.agentId}/versions/${v.versionId}/restore-draft`, {
        method: 'POST',
        body: JSON.stringify({})
      });
      setNotice(`Restored "${v.label}" into a new editable draft. Open the Calling Script tab to review or publish it.`);
      await onRestored?.(res.version);
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setBusyId('');
    }
  };

  const handlePublishRestored = async (v) => {
    if (!agent?.agentId || !isAdmin || !v.sarvamAppVersion) return;
    const ok = window.confirm(
      `Publish version "${v.label}" (Sarvam v${v.sarvamAppVersion}) live on the configured number?\n\nExisting call history and previous versions remain preserved.`
    );
    if (!ok) return;
    setBusyId(`pub-${v.versionId}`);
    setError(null);
    setNotice('');
    try {
      const restored = await apiFetch(`/api/agents/${agent.agentId}/versions/rollback`, {
        method: 'POST',
        body: JSON.stringify({
          confirmRollback: true,
          targetVersionId: v.versionId,
          targetAppVersion: Number(v.sarvamAppVersion),
          reason: `Restored and published ${v.label} from Version History`
        })
      });
      setNotice(`Restored "${v.label}" (Sarvam v${v.sarvamAppVersion}) for ${restored.scope === 'instant_outbound' ? 'this company’s outbound calls' : 'incoming and outgoing calls'}.`);
      await onPublished?.();
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setBusyId('');
    }
  };

  const compareRight = versions.find((v) => v.versionId === compareRightId) || liveVersionDoc;

  return (
    <div className="space-y-5">
      {error && <FriendlyErrorNotice error={error} onDismiss={() => setError(null)} />}
      {notice && <StatusNotice type="success">{notice}</StatusNotice>}

      <Card>
        <CardHeader
          title={`Script Version History (${versions.length})`}
          subtitle="Every saved draft and published version is safely preserved. Preview, compare, restore as a draft, or republish a verified version anytime."
        />

        {versions.length === 0 ? (
          <EmptyState icon={History} title="No version history yet" description="Saved drafts and published script versions will appear here automatically." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-2.5">Version</th>
                  <th className="px-4 py-2.5">Script Name</th>
                  <th className="px-4 py-2.5">Updated By</th>
                  <th className="px-4 py-2.5">Date &amp; Time</th>
                  <th className="px-4 py-2.5">Change Summary</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {versions.map((v) => {
                  const meta = statusMeta(v, liveAppVersion);
                  const isLiveNow = meta.label === 'Live Now';
                  return (
                    <tr key={v.versionId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 align-top">
                      <td className="px-4 py-3 font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap">
                        {v.sarvamAppVersion ? `v${v.sarvamAppVersion}` : `Draft v${v.versionNumber}`}
                        <div className="text-[10px] font-normal text-slate-400">rev {v.revision || 1}</div>
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-100">
                        {v.label || `Version ${v.versionNumber}`}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {v.approvedBy || v.createdBy || 'System'}
                      </td>
                      <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                        {formatDateTime(v.updatedAt || v.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300 max-w-xs">
                        <div className="line-clamp-2">{v.commitNotes || 'Saved script snapshot'}</div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPreviewVer(v)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold hover:bg-slate-50"
                          >
                            <Eye className="w-3.5 h-3.5" /> Preview
                          </button>
                          {versions.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                setCompareLeft(v);
                                const other = liveVersionDoc && liveVersionDoc.versionId !== v.versionId
                                  ? liveVersionDoc
                                  : versions.find((x) => x.versionId !== v.versionId);
                                setCompareRightId(other?.versionId || '');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold hover:bg-slate-50"
                            >
                              <GitCompare className="w-3.5 h-3.5" /> Compare
                            </button>
                          )}
                          {canEdit && (
                            <button
                              type="button"
                              disabled={busyId === `restore-${v.versionId}`}
                              onClick={() => handleRestoreAsDraft(v)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-teal-200 bg-teal-50/70 text-teal-700 font-semibold hover:bg-teal-100 disabled:opacity-50"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              {busyId === `restore-${v.versionId}` ? 'Restoring...' : 'Restore as Draft'}
                            </button>
                          )}
                          {isAdmin && !isLiveNow && Number(v.sarvamAppVersion) >= 1 && (
                            <button
                              type="button"
                              disabled={busyId === `pub-${v.versionId}`}
                              onClick={() => handlePublishRestored(v)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold disabled:opacity-50"
                            >
                              <Rocket className="w-3.5 h-3.5" />
                              {busyId === `pub-${v.versionId}` ? 'Publishing...' : 'Publish Live'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Preview Version Modal */}
      <Modal
        open={Boolean(previewVer)}
        onClose={() => setPreviewVer(null)}
        title={`Preview: ${previewVer?.label || ''}`}
        subtitle={`Saved ${formatDateTime(previewVer?.updatedAt || previewVer?.createdAt)} · Voice: ${previewVer?.editedConfig?.voice || 'Default'}`}
        maxWidth="max-w-3xl"
      >
        {previewVer && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-1">
                <div className="font-bold text-slate-500 uppercase text-[10px]">Incoming Greeting</div>
                <div className="text-slate-900 dark:text-white leading-relaxed">{previewVer.editedConfig?.inboundGreeting || 'Not set'}</div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-1">
                <div className="font-bold text-slate-500 uppercase text-[10px]">Outgoing Greeting</div>
                <div className="text-slate-900 dark:text-white leading-relaxed">{previewVer.editedConfig?.outboundGreeting || 'Not set'}</div>
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="font-bold text-slate-700 dark:text-slate-200">Complete Calling Script</div>
              <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 max-h-[420px] overflow-y-auto">
                {previewVer.editedConfig?.commonInstructions || previewVer.editedConfig?.systemPrompt || '(No script content stored)'}
              </pre>
            </div>
          </div>
        )}
      </Modal>

      {/* Compare Two Versions Modal */}
      <Modal
        open={Boolean(compareLeft)}
        onClose={() => setCompareLeft(null)}
        title="Compare Script Versions"
        subtitle="Inspect greeting and script differences side by side"
        maxWidth="max-w-5xl"
      >
        {compareLeft && (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold">Comparing:</span>
              <StatusPill tone="teal">{compareLeft.label}</StatusPill>
              <span>against</span>
              <select
                value={compareRight?.versionId || ''}
                onChange={(e) => setCompareRightId(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
              >
                {versions.filter((x) => x.versionId !== compareLeft.versionId).map((x) => (
                  <option key={x.versionId} value={x.versionId}>
                    {x.label}{x.sarvamAppVersion ? ` (v${x.sarvamAppVersion})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {[
                { label: compareLeft.label, ver: compareLeft },
                { label: compareRight?.label || 'Other Version', ver: compareRight }
              ].map((side, idx) => (
                <div key={idx} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="font-bold text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2">
                    {side.label}
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-slate-500">Incoming Greeting</div>
                    <div className="mt-0.5 text-slate-800 dark:text-slate-200">{side.ver?.editedConfig?.inboundGreeting || '—'}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-slate-500">Outgoing Greeting</div>
                    <div className="mt-0.5 text-slate-800 dark:text-slate-200">{side.ver?.editedConfig?.outboundGreeting || '—'}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-slate-500">Script Body</div>
                    <pre className="mt-1 whitespace-pre-wrap font-sans text-[11px] leading-relaxed p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 max-h-80 overflow-y-auto">
                      {side.ver?.editedConfig?.commonInstructions || side.ver?.editedConfig?.systemPrompt || '—'}
                    </pre>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
