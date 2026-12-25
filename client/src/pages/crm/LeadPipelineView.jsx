import { useState } from 'react';
import { PhoneOutgoing, User } from 'lucide-react';
import { maskPhoneDisplay } from '../../lib/friendlyErrors.js';

export const PIPELINE_STAGES = [
  { id: 'new', label: 'New Lead', dot: 'bg-slate-400' },
  { id: 'contact_attempted', label: 'Contact Attempted', dot: 'bg-sky-500' },
  { id: 'interested', label: 'Interested', dot: 'bg-teal-500' },
  { id: 'highly_interested', label: 'Highly Interested', dot: 'bg-rose-500' },
  { id: 'followup_scheduled', label: 'Follow-up Scheduled', dot: 'bg-amber-500' },
  { id: 'site_visit_scheduled', label: 'Appointment Scheduled', dot: 'bg-indigo-500' },
  { id: 'site_visit_completed', label: 'Appointment Completed', dot: 'bg-violet-500' },
  { id: 'negotiation', label: 'Negotiation', dot: 'bg-cyan-600' },
  { id: 'converted', label: 'Converted', dot: 'bg-emerald-600' },
  { id: 'closed', label: 'Closed', dot: 'bg-slate-500' }
];

export default function LeadPipelineView({
  leads = [],
  stages = PIPELINE_STAGES,
  isSalesExec = false,
  onMoveStage,
  onOpenProfile,
  onCallCustomer
}) {
  const [draggingId, setDraggingId] = useState('');
  const [dragOverStage, setDragOverStage] = useState('');
  const [updatingId, setUpdatingId] = useState('');
  const [optimisticStages, setOptimisticStages] = useState({});
  const [columnPages, setColumnPages] = useState({});

  const stageIds = new Set(stages.map((stage) => stage.id));
  const unexpectedStages = [...new Set(leads.map((lead) => optimisticStages[lead.leadId] || lead.salesStage).filter((id) => id && !stageIds.has(id)))];
  const legacyLabels = Object.fromEntries(PIPELINE_STAGES.map((stage) => [stage.id, stage.label]));
  const visibleStages = [
    ...stages,
    ...unexpectedStages.map((id) => ({ id, label: legacyLabels[id] || `Historical stage: ${id}`, dot: 'bg-slate-400' }))
  ];
  const byStage = new Map(visibleStages.map((s) => [s.id, []]));
  for (const lead of leads) {
    const st = optimisticStages[lead.leadId] || lead.salesStage;
    const resolvedStage = byStage.has(st) ? st : (byStage.has('new') ? 'new' : visibleStages[0]?.id);
    if (resolvedStage) byStage.get(resolvedStage).push(lead);
  }

  const handleStageChange = async (lead, nextStage) => {
    const currentStage = optimisticStages[lead?.leadId] || lead?.salesStage;
    if (!lead || currentStage === nextStage) return;
    setOptimisticStages((current) => ({ ...current, [lead.leadId]: nextStage }));
    setUpdatingId(lead.leadId);
    try {
      await onMoveStage?.(lead.leadId, nextStage);
      setOptimisticStages((current) => {
        const next = { ...current };
        delete next[lead.leadId];
        return next;
      });
    } catch {
      setOptimisticStages((current) => {
        const next = { ...current };
        delete next[lead.leadId];
        return next;
      });
    } finally {
      setUpdatingId('');
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-[11px] text-slate-500">
        Drag a customer card or pick a stage to update its sales pipeline stage. Moving stages never places automatic phone calls.
      </p>
      <div className="flex gap-3 overflow-x-auto pb-3">
        {visibleStages.map((stage) => {
          const cards = byStage.get(stage.id) || [];
          const pageCount = Math.max(1, Math.ceil(cards.length / 10));
          const page = Math.min(columnPages[stage.id] || 1, pageCount);
          const pageCards = cards.slice((page - 1) * 10, page * 10);
          const isDropTarget = dragOverStage === stage.id;
          return (
            <div
              key={stage.id}
              onDragOver={(e) => { e.preventDefault(); setDragOverStage(stage.id); }}
              onDragLeave={() => setDragOverStage('')}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverStage('');
                const id = e.dataTransfer.getData('text/plain') || draggingId;
                const dragged = leads.find((l) => l.leadId === id);
                setDraggingId('');
                if (dragged) handleStageChange(dragged, stage.id);
              }}
              className={`w-64 shrink-0 rounded-2xl border flex flex-col max-h-[68vh] transition ${
                isDropTarget
                  ? 'border-teal-500 bg-teal-50/40 dark:bg-teal-950/30'
                  : 'border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/50'
              }`}
            >
              <div className="px-3.5 py-2.5 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${stage.dot}`} />
                  <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">{stage.label}</span>
                </div>
                <span className="rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2 py-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                  {cards.length}
                </span>
              </div>

              <div className="p-2.5 space-y-2 overflow-y-auto flex-1">
                {cards.length === 0 ? (
                  <div className="text-[11px] text-slate-400 text-center py-6">No customers</div>
                ) : (
                  pageCards.map((lead) => {
                    const phoneDisplay = lead.phone ? (isSalesExec ? maskPhoneDisplay(lead.phone) : lead.phone) : '—';
                    return (
                      <div
                        key={lead.leadId}
                        draggable
                        onDragStart={(e) => {
                          setDraggingId(lead.leadId);
                          e.dataTransfer.setData('text/plain', lead.leadId);
                        }}
                        onDragEnd={() => { setDraggingId(''); setDragOverStage(''); }}
                        className={`rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 shadow-2xs space-y-2 cursor-grab active:cursor-grabbing ${
                          updatingId === lead.leadId ? 'opacity-50' : ''
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenProfile?.(lead.leadId)}
                            className="text-left font-bold text-xs text-slate-900 dark:text-white hover:text-teal-700 dark:hover:text-teal-300 truncate"
                          >
                            {lead.name || 'Customer'}
                          </button>
                          {lead.effectiveDoNotCall && (
                            <span className="shrink-0 rounded bg-rose-100 text-rose-700 px-1.5 py-0.5 text-[9px] font-bold">DNC</span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">{phoneDisplay}</div>
                        {(lead.businessName || lead.businessType) && <div className="text-[10px] text-slate-500 truncate">{lead.businessName || lead.businessType}</div>}
                        {(lead.serviceInterests || []).length > 0 && <div className="text-[10px] text-slate-600 dark:text-slate-300 truncate">{lead.serviceInterests.join(', ')}</div>}
                        <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-slate-500">
                          {lead.classification && <span>{lead.classification === 'HOT' ? 'High priority' : lead.classification}</span>}
                          {lead.callbackTime && <span>Next: {lead.callbackTime}</span>}
                          {lead.assignedAgent && lead.assignedAgent !== 'Unassigned' && <span>{lead.assignedAgent}</span>}
                        </div>
                        <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-1.5">
                          <select
                            aria-label={`Change stage for ${lead.name}`}
                            value={optimisticStages[lead.leadId] || stage.id}
                            disabled={updatingId === lead.leadId}
                            onChange={(e) => handleStageChange(lead, e.target.value)}
                            className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-1.5 py-1 text-[10px] font-semibold"
                          >
                            {visibleStages.map((st) => (
                              <option key={st.id} value={st.id}>{st.label}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => onOpenProfile?.(lead.leadId)}
                            title="Open Profile"
                            className="p-1 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50"
                          >
                            <User className="w-3.5 h-3.5" />
                          </button>
                          {!lead.effectiveDoNotCall && lead.outboundPhoneValid && (
                            <button
                              type="button"
                              onClick={() => onCallCustomer?.(lead)}
                              title="Call Customer"
                              className="p-1 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50"
                            >
                              <PhoneOutgoing className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              {pageCount > 1 && (
                <div className="flex items-center justify-between border-t border-slate-200/70 dark:border-slate-800 px-2.5 py-2 text-[10px]">
                  <button type="button" aria-label={`Previous ${stage.label} cards`} disabled={page <= 1} onClick={() => setColumnPages((current) => ({ ...current, [stage.id]: page - 1 }))} className="rounded px-2 py-1 font-semibold disabled:opacity-40">Previous</button>
                  <span>{page} / {pageCount}</span>
                  <button type="button" aria-label={`Next ${stage.label} cards`} disabled={page >= pageCount} onClick={() => setColumnPages((current) => ({ ...current, [stage.id]: page + 1 }))} className="rounded px-2 py-1 font-semibold disabled:opacity-40">Next</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
