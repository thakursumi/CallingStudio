import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Search,
  ShieldAlert,
  Sparkles,
  XCircle
} from 'lucide-react';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { humanizeError } from '../../lib/friendlyErrors.js';
import {
  Card,
  CardHeader,
  EmptyState,
  FriendlyErrorNotice,
  Modal,
  PaginationBar,
  SkeletonTable,
  StatusNotice,
  StatusPill
} from '../UI.jsx';

const PRIORITY_TONES = {
  High: 'rose',
  Medium: 'amber',
  Low: 'slate'
};

const STATUS_META = {
  pending: { label: 'Pending', tone: 'amber' },
  applied: { label: 'Applied to Draft', tone: 'emerald' },
  ignored: { label: 'Ignored', tone: 'slate' }
};

export default function AiImprovementsTab({
  agent,
  activeScript = null,
  currentScriptText = '',
  canEdit = false,
  uiMode = 'simple',
  onAppliedToDraft
}) {
  const [statusFilter, setStatusFilter] = useState('pending');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const limit = 10;

  const [data, setData] = useState({
    items: [],
    total: 0,
    counts: { all: 0, pending: 0, applied: 0, ignored: 0, totalRawPending: 0 }
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  // Review detail drawer/modal
  const [selectedGroup, setSelectedGroup] = useState(null);
  const [editedSuggestion, setEditedSuggestion] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  const load = useCallback(async (targetPage = page) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        status: statusFilter,
        page: String(targetPage),
        limit: String(limit)
      });
      if (q.trim()) qs.set('q', q.trim());
      const res = await apiFetch(`/api/learning/proposals/grouped?${qs.toString()}`);
      setData(res);
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, q, page]);

  useEffect(() => {
    load(page);
  }, [page, statusFilter, load]);

  const openReview = (group) => {
    setSelectedGroup(group);
    setEditedSuggestion(group.suggestedImprovement || '');
    setError(null);
    setNotice('');
  };

  const handleApplyToDraft = async () => {
    if (!selectedGroup || !canEdit) return;
    setActionBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/learning/proposals/apply-group', {
        method: 'POST',
        body: JSON.stringify({
          proposalIds: selectedGroup.proposalIds,
          editedSuggestion: editedSuggestion.trim(),
          agentId: agent?.agentId || '',
          scriptId: activeScript?.scriptId || ''
        })
      });
      setSelectedGroup(null);
      setNotice(
        res.alreadyPresent
          ? `This guidance was already covered in your draft script. Marked ${res.appliedCount} related suggestion(s) as reviewed.`
          : `Applied safely to your Draft Script (${res.appliedCount} supporting suggestion(s) resolved). Live calls remain unchanged until you publish.`
      );
      await load(1);
      setPage(1);
      await onAppliedToDraft?.(res.draftVersion?.versionId);
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleIgnoreGroup = async (group) => {
    if (!group || !canEdit) return;
    setActionBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/learning/proposals/ignore-group', {
        method: 'POST',
        body: JSON.stringify({ proposalIds: group.proposalIds })
      });
      if (selectedGroup?.groupId === group.groupId) setSelectedGroup(null);
      setNotice(`Ignored ${res.ignoredCount} suggestion(s).`);
      await load(page);
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setActionBusy(false);
    }
  };

  const counts = data.counts || {};
  const previewBeforeTail = String(currentScriptText || '').trim().split(/\r?\n/).slice(-5).join('\n');

  return (
    <div className="space-y-5">
      {error && <FriendlyErrorNotice error={error} showAdvanced={uiMode === 'advanced'} onDismiss={() => setError(null)} />}
      {notice && <StatusNotice type="success">{notice}</StatusNotice>}

      <Card>
        <CardHeader
          title="AI Script Improvements"
          subtitle={`Similar call learnings are automatically grouped (${counts.totalRawPending || 0} raw pending call note(s) grouped into ${counts.pending || 0} actionable item(s)). Applying updates Draft only — never live calls.`}
        />

        <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {[
              { id: 'pending', label: `Pending (${counts.pending ?? 0})` },
              { id: 'applied', label: `Applied (${counts.applied ?? 0})` },
              { id: 'ignored', label: `Ignored (${counts.ignored ?? 0})` },
              { id: 'all', label: `All (${counts.all ?? 0})` }
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => { setStatusFilter(f.id); setPage(1); }}
                className={`px-3 py-1.5 rounded-full border font-semibold transition ${
                  statusFilter === f.id
                    ? 'bg-teal-600 text-white border-teal-600'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { setPage(1); load(1); } }}
                placeholder="Search suggestions..."
                className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs w-56"
              />
            </div>
            <button
              type="button"
              onClick={() => { setPage(1); load(1); }}
              className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold"
            >
              Filter
            </button>
          </div>
        </div>

        {loading && data.items.length === 0 ? (
          <SkeletonTable rows={5} />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={Sparkles}
            title="No improvement suggestions in this view"
            description="When real customer calls finish, grouped script learnings appear here for your review."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-2.5">Improvement Title</th>
                    <th className="px-4 py-2.5">Category</th>
                    <th className="px-4 py-2.5">Supporting Calls</th>
                    <th className="px-4 py-2.5">Priority</th>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.items.map((g) => {
                    const stMeta = STATUS_META[g.status] || STATUS_META.pending;
                    return (
                      <tr key={g.groupId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3 max-w-md">
                          <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                            {g.safetyBlocked && <ShieldAlert className="w-3.5 h-3.5 text-rose-600 shrink-0" />}
                            <span>{g.title}</span>
                          </div>
                          <div className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">{g.whatWentWrong}</div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <StatusPill tone="teal">{g.category}</StatusPill>
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                          {g.supportingCallsCount} {g.supportingCallsCount === 1 ? 'call' : 'calls'}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <StatusPill tone={PRIORITY_TONES[g.priority] || 'slate'}>{g.priority}</StatusPill>
                        </td>
                        <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                          {formatDateTime(g.latestDate)}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <StatusPill tone={g.safetyBlocked ? 'rose' : stMeta.tone}>
                            {g.safetyBlocked ? 'Blocked (Safety)' : stMeta.label}
                          </StatusPill>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openReview(g)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 text-teal-700 dark:text-teal-300 font-semibold hover:bg-teal-100"
                            >
                              <Eye className="w-3.5 h-3.5" /> Review
                            </button>
                            {canEdit && g.status === 'pending' && (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => handleIgnoreGroup(g)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-semibold hover:bg-slate-100"
                              >
                                <XCircle className="w-3.5 h-3.5" /> Ignore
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
            <PaginationBar page={page} total={data.total} limit={limit} onPageChange={setPage} />
          </>
        )}
      </Card>

      {/* Review & Before/After Comparison Drawer Modal */}
      <Modal
        open={Boolean(selectedGroup)}
        onClose={() => setSelectedGroup(null)}
        title={selectedGroup?.title || 'Review Improvement'}
        subtitle={selectedGroup ? `${selectedGroup.category} · Supported by ${selectedGroup.supportingCallsCount} conversation(s)` : ''}
        maxWidth="max-w-3xl"
        footer={
          selectedGroup && (
            <>
              <button type="button" onClick={() => setSelectedGroup(null)} className="px-3.5 py-2 rounded-lg border text-xs font-medium">
                Close
              </button>
              {canEdit && selectedGroup.status === 'pending' && (
                <>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => handleIgnoreGroup(selectedGroup)}
                    className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <XCircle className="w-3.5 h-3.5" /> Ignore
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy || selectedGroup.safetyBlocked || !editedSuggestion.trim()}
                    onClick={handleApplyToDraft}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold disabled:opacity-40"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {actionBusy ? 'Applying...' : 'Apply to Draft'}
                  </button>
                </>
              )}
            </>
          )
        }
      >
        {selectedGroup && (
          <div className="space-y-4 text-xs">
            {selectedGroup.safetyBlocked && (
              <div className="rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-rose-900 space-y-1">
                <div className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-rose-600" />
                  Blocked by Safety Guardrail
                </div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {(selectedGroup.safetyReasons || []).map((r, i) => <li key={i}>{r}</li>)}
                </ul>
                <p className="text-[11px] pt-1">
                  This suggestion cannot be auto-applied because it violates accuracy, transfer, or company-isolation rules. You can safely Ignore it.
                </p>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 space-y-1">
              <div className="text-[10px] font-bold uppercase text-slate-500">What Went Wrong</div>
              <p className="text-slate-800 dark:text-slate-200 leading-relaxed">{selectedGroup.whatWentWrong}</p>
            </div>

            <div className="space-y-1.5">
              <label className="block font-bold text-slate-800 dark:text-slate-200">
                Suggested Improvement (Editable before applying to Draft)
              </label>
              <textarea
                rows={3}
                readOnly={!canEdit || selectedGroup.status !== 'pending'}
                value={editedSuggestion}
                onChange={(e) => setEditedSuggestion(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-xs leading-relaxed focus:border-teal-500 focus:outline-none"
              />
            </div>

            {/* Before & After Comparison Preview */}
            <div className="space-y-1.5">
              <div className="font-bold text-slate-800 dark:text-slate-200">Before &amp; After Draft Preview</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-3">
                  <div className="text-[10px] font-bold uppercase text-slate-500 mb-1">Before (Current Draft End)</div>
                  <pre className="whitespace-pre-wrap font-sans text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed max-h-40 overflow-y-auto">
                    {previewBeforeTail || '(Current draft script)'}
                  </pre>
                </div>
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 p-3">
                  <div className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 mb-1">After (Proposed Addition — Draft Only)</div>
                  <pre className="whitespace-pre-wrap font-sans text-[11px] text-slate-700 dark:text-slate-200 leading-relaxed max-h-40 overflow-y-auto">
                    {previewBeforeTail ? `${previewBeforeTail}\n` : ''}
                    <span className="font-semibold text-emerald-800 dark:text-emerald-300 bg-emerald-100/80 dark:bg-emerald-900/50 px-1 rounded">
                      + {editedSuggestion || '(empty)'}
                    </span>
                  </pre>
                </div>
              </div>
            </div>

            {/* Related Supporting Conversations */}
            {selectedGroup.callIds?.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  Related Conversations ({selectedGroup.callIds.length})
                </div>
                <div className="flex flex-wrap gap-2">
                  {selectedGroup.callIds.slice(0, 12).map((cid) => (
                    <Link
                      key={cid}
                      to={`/calls/${cid}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-teal-200 bg-teal-50/60 text-teal-700 font-semibold hover:bg-teal-100 text-[11px]"
                    >
                      <Eye className="w-3 h-3" /> View Call ({cid.slice(0, 12)})
                    </Link>
                  ))}
                  {selectedGroup.callIds.length > 12 && (
                    <span className="text-[11px] text-slate-500 self-center">
                      +{selectedGroup.callIds.length - 12} more calls
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
