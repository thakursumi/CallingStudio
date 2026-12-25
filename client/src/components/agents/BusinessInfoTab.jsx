import { useState } from 'react';
import { HelpCircle, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { Card, CardHeader, StatusPill } from '../UI.jsx';

const BUSINESS_FIELDS = [
  { key: 'projectName', label: 'Company / Business Name', placeholder: 'e.g., your registered business name', span: 1 },
  { key: 'location', label: 'Location / Service Area', placeholder: 'Approved address or service area (Not Provided if unconfirmed)', span: 1 },
  { key: 'propertyType', label: 'Industry / Services', placeholder: 'e.g., main services or products offered', span: 1 },
  { key: 'plotSizes', label: 'Plans / Packages', placeholder: 'e.g., approved plans or packages (leave blank if Not Provided)', span: 1 },
  { key: 'pricing', label: 'Pricing', placeholder: 'Only verified pricing approved by management (leave blank if Not Provided)', span: 1 },
  { key: 'availability', label: 'Availability', placeholder: 'Current availability / capacity / slots', span: 1 },
  { key: 'projectDescription', label: 'Company Overview', placeholder: 'Short factual overview of the business...', multiline: true, span: 2 },
  { key: 'amenities', label: 'Highlights & Features', placeholder: 'Approved features, benefits, or inclusions', multiline: true, span: 1 },
  { key: 'siteVisitInfo', label: 'Appointment Information', placeholder: 'Working hours, booking process, meeting point...', multiline: true, span: 1 },
  { key: 'contactDetails', label: 'Contact Details', placeholder: 'Official helpline, office address, or brochure sharing info', span: 2 }
];

export default function BusinessInfoTab({
  businessInfo = {},
  faqs = [],
  knowledgeItems = [],
  canEdit = false,
  onChangeBusinessField,
  onChangeFaqs,
  onAddKnowledgeFact,
  onToggleKnowledgeStatus,
  togglingKnowledgeId = ''
}) {
  const [newFaq, setNewFaq] = useState({ question: '', answer: '' });
  const [knowledgeFilter, setKnowledgeFilter] = useState('approved');
  const [showAddFact, setShowAddFact] = useState(false);
  const [factForm, setFactForm] = useState({ title: '', claim: '' });
  const [savingFact, setSavingFact] = useState(false);

  const counts = {
    approved: knowledgeItems.filter((k) => k.verificationStatus === 'verified' && k.allowedToStateOnCall).length,
    needsReview: knowledgeItems.filter((k) => k.verificationStatus === 'unverified' || (k.verificationStatus === 'verified' && !k.allowedToStateOnCall)).length,
    blocked: knowledgeItems.filter((k) => k.verificationStatus === 'disputed' || k.verificationStatus === 'quarantined').length
  };

  const visibleFacts = knowledgeItems.filter((item) => {
    const isApproved = item.verificationStatus === 'verified' && item.allowedToStateOnCall;
    const isBlocked = item.verificationStatus === 'disputed' || item.verificationStatus === 'quarantined';
    if (knowledgeFilter === 'approved') return isApproved;
    if (knowledgeFilter === 'blocked') return isBlocked;
    if (knowledgeFilter === 'needs_review') return !isApproved && !isBlocked;
    return true;
  });

  const handleSaveFact = async (e) => {
    e.preventDefault();
    if (!factForm.title.trim() || !factForm.claim.trim()) return;
    setSavingFact(true);
    try {
      await onAddKnowledgeFact?.({
        title: factForm.title.trim(),
        claim: factForm.claim.trim(),
        category: 'overview'
      });
      setFactForm({ title: '', claim: '' });
      setShowAddFact(false);
    } finally {
      setSavingFact(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Structured business fields */}
      <Card>
        <CardHeader
          title="Business Information"
          subtitle="Verified business facts the assistant is permitted to share on calls. Blank fields show as Not Provided — the assistant never invents prices, approvals, or availability."
          action={
            <StatusPill tone="emerald">
              <ShieldCheck className="w-3 h-3" /> Verified Facts Only
            </StatusPill>
          }
        />

        <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          {BUSINESS_FIELDS.map((field) => {
            const val = businessInfo[field.key] || '';
            return (
              <div key={field.key} className={`space-y-1.5 ${field.span === 2 ? 'md:col-span-2' : ''}`}>
                <div className="flex items-center justify-between gap-2">
                  <label className="font-bold text-slate-800 dark:text-slate-200">{field.label}</label>
                  {!val.trim() && (
                    <span className="text-[10px] font-semibold text-slate-400">Not Provided</span>
                  )}
                </div>
                {field.multiline ? (
                  <textarea
                    rows={2}
                    readOnly={!canEdit}
                    value={val}
                    onChange={(e) => onChangeBusinessField?.(field.key, e.target.value)}
                    placeholder={field.placeholder}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-xs leading-relaxed focus:border-teal-500 focus:outline-none read-only:bg-slate-50 dark:read-only:bg-slate-900"
                  />
                ) : (
                  <input
                    type="text"
                    readOnly={!canEdit}
                    value={val}
                    onChange={(e) => onChangeBusinessField?.(field.key, e.target.value)}
                    placeholder={field.placeholder}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-xs focus:border-teal-500 focus:outline-none read-only:bg-slate-50 dark:read-only:bg-slate-900"
                  />
                )}
              </div>
            );
          })}
        </div>
      </Card>

      {/* Frequently Asked Questions */}
      <Card>
        <CardHeader
          title="Frequently Asked Questions"
          subtitle="Common customer questions and approved answers for live phone calls."
        />
        <div className="p-5 space-y-3 text-xs">
          {faqs.length === 0 && (
            <p className="text-slate-500">No FAQs added yet. Add common customer questions and approved answers below.</p>
          )}
          {faqs.map((faq, idx) => (
            <div key={idx} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 p-3 flex items-start gap-2.5">
              <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <input
                  readOnly={!canEdit}
                  value={faq.question || ''}
                  onChange={(e) => {
                    const next = [...faqs];
                    next[idx] = { ...next[idx], question: e.target.value };
                    onChangeFaqs?.(next);
                  }}
                  placeholder="Customer question..."
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-semibold"
                />
                <input
                  readOnly={!canEdit}
                  value={faq.answer || ''}
                  onChange={(e) => {
                    const next = [...faqs];
                    next[idx] = { ...next[idx], answer: e.target.value };
                    onChangeFaqs?.(next);
                  }}
                  placeholder="Approved answer..."
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => onChangeFaqs?.(faqs.filter((_, i) => i !== idx))}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600"
                  title="Remove FAQ"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          ))}

          {canEdit && (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-3.5 grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
              <input
                value={newFaq.question}
                onChange={(e) => setNewFaq((p) => ({ ...p, question: e.target.value }))}
                placeholder="Add Question (e.g., Do you work on Sundays?)"
                className="md:col-span-5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              />
              <input
                value={newFaq.answer}
                onChange={(e) => setNewFaq((p) => ({ ...p, answer: e.target.value }))}
                placeholder="Add Answer (e.g., Yes, appointments are open 7 days a week after coordinator confirmation.)"
                className="md:col-span-5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              />
              <button
                type="button"
                disabled={!newFaq.question.trim() || !newFaq.answer.trim()}
                onClick={() => {
                  onChangeFaqs?.([...faqs, { question: newFaq.question.trim(), answer: newFaq.answer.trim() }]);
                  setNewFaq({ question: '', answer: '' });
                }}
                className="md:col-span-2 inline-flex items-center justify-center gap-1 rounded-lg bg-teal-600 hover:bg-teal-700 text-white px-3 py-2 font-semibold disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" /> Add FAQ
              </button>
            </div>
          )}
        </div>
      </Card>

      {/* Verified Knowledge Base Entries */}
      <Card>
        <CardHeader
          title="Approved Business Knowledge Base"
          subtitle="Additional verified business facts stored in your CRM"
          action={
            canEdit && (
              <button
                type="button"
                onClick={() => setShowAddFact((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50/70 px-3 py-1.5 text-xs font-semibold text-teal-700 hover:bg-teal-100"
              >
                <Plus className="w-3.5 h-3.5" /> Add Approved Fact
              </button>
            )
          }
        />
        <div className="p-5 space-y-4 text-xs">
          {showAddFact && canEdit && (
            <form onSubmit={handleSaveFact} className="rounded-xl border border-teal-200 bg-teal-50/40 p-3.5 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  required
                  value={factForm.title}
                  onChange={(e) => setFactForm((p) => ({ ...p, title: e.target.value }))}
                  placeholder="Fact Title (e.g., Registry Status)"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2"
                />
                <input
                  required
                  value={factForm.claim}
                  onChange={(e) => setFactForm((p) => ({ ...p, claim: e.target.value }))}
                  placeholder="Approved factual statement..."
                  className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowAddFact(false)} className="px-3 py-1.5 rounded-lg border font-semibold">Cancel</button>
                <button type="submit" disabled={savingFact} className="px-3.5 py-1.5 rounded-lg bg-teal-600 text-white font-semibold">
                  {savingFact ? 'Saving...' : 'Save Approved Fact'}
                </button>
              </div>
            </form>
          )}

          <div className="flex flex-wrap gap-1.5">
            {[
              { id: 'approved', label: `Approved (${counts.approved})` },
              { id: 'needs_review', label: `Needs Review (${counts.needsReview})` },
              { id: 'blocked', label: `Not Approved (${counts.blocked})` }
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setKnowledgeFilter(t.id)}
                className={`px-3 py-1 rounded-full text-[11px] font-semibold transition ${
                  knowledgeFilter === t.id
                    ? 'bg-teal-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {visibleFacts.length === 0 ? (
            <div className="py-4 text-slate-500 flex items-center gap-2">
              <HelpCircle className="w-4 h-4 text-slate-400" />
              <span>No business facts in this category.</span>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {visibleFacts.slice(0, 12).map((item) => {
                const isApproved = item.verificationStatus === 'verified' && item.allowedToStateOnCall;
                const isBlocked = item.verificationStatus === 'disputed' || item.verificationStatus === 'quarantined';
                return (
                  <div key={item.itemId} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 flex flex-col justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">{item.title}</span>
                        <StatusPill tone={isApproved ? 'emerald' : isBlocked ? 'rose' : 'amber'}>
                          {isApproved ? 'Approved' : isBlocked ? 'Blocked' : 'Needs Review'}
                        </StatusPill>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">{item.claim}</p>
                    </div>
                    {canEdit && !isBlocked && (
                      <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
                        <button
                          type="button"
                          disabled={togglingKnowledgeId === item.itemId}
                          onClick={() => onToggleKnowledgeStatus?.(item, !isApproved)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                            isApproved
                              ? 'border border-slate-200 text-slate-600 hover:bg-slate-50'
                              : 'bg-emerald-600 text-white hover:bg-emerald-700'
                          }`}
                        >
                          {togglingKnowledgeId === item.itemId ? 'Updating...' : (isApproved ? 'Move to Review' : 'Approve for Calls')}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
