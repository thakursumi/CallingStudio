import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, GitMerge, ShieldAlert } from 'lucide-react';
import { EmptyState, FriendlyErrorNotice, LoadingState, Modal, StatusNotice } from '../../components/UI.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { humanizeError } from '../../lib/friendlyErrors.js';

export default function LeadDuplicatesModal({ open = false, onClose, onMerged }) {
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(false);
  const [selectedPrimary, setSelectedPrimary] = useState({});
  const [confirmDistinct, setConfirmDistinct] = useState({});
  const [mergingKey, setMergingKey] = useState('');
  const [notice, setNotice] = useState('');
  const [errorObj, setErrorObj] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErrorObj(null);
    try {
      const res = await apiFetch('/api/leads/duplicates');
      const list = res.groups || [];
      setGroups(list);
      const defaults = {};
      for (const g of list) defaults[g.normalizedPhone] = g.recommendedPrimaryId;
      setSelectedPrimary(defaults);
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setNotice('');
      load();
    }
  }, [open, load]);

  const handleMergeGroup = async (group) => {
    const primaryLeadId = selectedPrimary[group.normalizedPhone] || group.recommendedPrimaryId;
    const duplicateLeadIds = group.records.map((r) => r.leadId).filter((id) => id !== primaryLeadId);
    if (!primaryLeadId || duplicateLeadIds.length === 0) return;

    setMergingKey(group.normalizedPhone);
    setErrorObj(null);
    setNotice('');
    try {
      const res = await apiFetch('/api/leads/duplicates/merge', {
        method: 'POST',
        body: JSON.stringify({
          primaryLeadId,
          duplicateLeadIds,
          confirmDistinctProjects: Boolean(confirmDistinct[group.normalizedPhone])
        })
      });
      setNotice(`Merged ${res.mergedCount} duplicate record(s) into "${res.primaryLead?.name || 'primary profile'}". Preserved all calls (${res.relinkedCallsCount} re-linked), notes, follow-ups, and communication restrictions.`);
      await load();
      onMerged?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setMergingKey('');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Duplicate Customer Review & Safe Merge"
      subtitle="Duplicates are matched strictly by normalized mobile number — never by name alone. Merging preserves all calls, recordings, transcripts, notes, follow-ups, appointments, and Do Not Call preferences."
      maxWidth="max-w-4xl"
    >
      <div className="space-y-4 text-xs">
        {errorObj && <FriendlyErrorNotice error={errorObj} onDismiss={() => setErrorObj(null)} />}
        {notice && <StatusNotice type="success">{notice}</StatusNotice>}

        {loading ? (
          <LoadingState label="Scanning normalized phone numbers for duplicates…" />
        ) : groups.length === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title="No Duplicate Phone Numbers Found"
            description="Every active customer record has a unique normalized mobile number."
          />
        ) : (
          <div className="space-y-4 max-h-[65vh] overflow-y-auto pr-1">
            {groups.map((grp) => {
              const primaryId = selectedPrimary[grp.normalizedPhone] || grp.recommendedPrimaryId;
              const busy = mergingKey === grp.normalizedPhone;
              return (
                <div key={grp.normalizedPhone} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-sm text-slate-900 dark:text-white">{grp.normalizedPhone}</span>
                      <span className="ml-2 text-slate-500">({grp.records.length} matching records)</span>
                    </div>
                    <button
                      type="button"
                      disabled={busy || (grp.hasDistinctProjects && !confirmDistinct[grp.normalizedPhone])}
                      onClick={() => handleMergeGroup(grp)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-45 text-white px-3.5 py-2 font-semibold"
                    >
                      <GitMerge className="w-3.5 h-3.5" />
                      {busy ? 'Merging…' : 'Merge into Selected Primary'}
                    </button>
                  </div>

                  {grp.hasDistinctProjects && (
                    <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-amber-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(confirmDistinct[grp.normalizedPhone])}
                        onChange={(e) => setConfirmDistinct((m) => ({ ...m, [grp.normalizedPhone]: e.target.checked }))}
                        className="mt-0.5"
                      />
                      <span className="flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Records span distinct projects ({grp.distinctProjects.join(', ')}). Confirm you want to combine them into one profile.
                      </span>
                    </label>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {grp.records.map((rec) => {
                      const isPrimary = primaryId === rec.leadId;
                      return (
                        <label
                          key={rec.leadId}
                          className={`block rounded-xl border p-3 cursor-pointer transition ${
                            isPrimary
                              ? 'border-teal-500 bg-teal-50/40 dark:bg-teal-950/30 ring-1 ring-teal-500/30'
                              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <input
                                type="radio"
                                name={`primary-${grp.normalizedPhone}`}
                                checked={isPrimary}
                                onChange={() => setSelectedPrimary((m) => ({ ...m, [grp.normalizedPhone]: rec.leadId }))}
                              />
                              <span className="font-bold text-slate-900 dark:text-white">{rec.name || 'Unnamed'}</span>
                            </div>
                            {isPrimary && (
                              <span className="rounded-full bg-teal-600 text-white px-2 py-0.5 text-[10px] font-bold">Keep Primary</span>
                            )}
                          </div>
                          <div className="mt-2 grid grid-cols-2 gap-1 text-[11px] text-slate-600 dark:text-slate-300">
                            <div>Phone: <span className="font-mono">{rec.phone}</span></div>
                            <div>Project: <strong>{rec.project || '—'}</strong></div>
                            <div>Budget: <strong>{rec.budget}</strong></div>
                            <div>Calls: <strong>{rec.callCount}</strong> · Notes: <strong>{rec.notesCount}</strong></div>
                            <div>Source: {rec.leadSource || '—'}</div>
                            <div>Added: {formatDateTime(rec.createdAt)}</div>
                          </div>
                          {rec.doNotCall && (
                            <div className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700">
                              <ShieldAlert className="w-3.5 h-3.5" /> Do Not Call restriction will be preserved
                            </div>
                          )}
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
