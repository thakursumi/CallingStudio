import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  Building2,
  FileText,
  ListChecks,
  PhoneCall,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Users
} from 'lucide-react';
import { Card, CardHeader, LoadingState, PageHeader, StatusNotice, StatusPill } from '../../components/UI.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';

const LIST_FIELDS = ['products', 'services', 'objectives'];
const INPUT_CLS = 'w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100';
const LABEL_CLS = 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1';

function toServiceList(raw = []) {
  return (Array.isArray(raw) ? raw : []).map((item) => (
    typeof item === 'string'
      ? { name: item, description: '', status: 'confirmed' }
      : { name: item?.name || '', description: item?.description || '', status: item?.status || 'confirmed' }
  )).filter((s) => s.name);
}

function roleLabel(value = '') {
  return String(value || 'member').replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function toForm(company = {}, profile = {}) {
  return {
    name: company.name || '',
    agentName: company.agentName || '',
    industryKey: profile.industryKey || company.industryKey || 'generic',
    industry: profile.industry || '',
    timezone: profile.timezone || 'Asia/Kolkata',
    description: profile.description || '',
    targetCustomers: profile.targetCustomers || '',
    website: profile.website || '',
    logoUrl: profile.logoUrl || '',
    services: toServiceList(profile.services),
    products: toServiceList(profile.products),
    appointmentTypesText: Array.isArray(profile.appointmentTypes) ? profile.appointmentTypes.join('\n') : '',
    followUpCategoriesText: Array.isArray(profile.followUpCategories) ? profile.followUpCategories.join('\n') : '',
    pipelineStagesText: Array.isArray(profile.pipelineStages) ? profile.pipelineStages.map((stage) => `${stage.id} | ${stage.label}`).join('\n') : '',
    objectives: (profile.objectives || []).join('\n'),
    faqs: Array.isArray(profile.faqs) ? profile.faqs.map((f) => ({ question: f.question || '', answer: f.answer || '', approved: f.approved !== false })) : [],
    pricing: Array.isArray(profile.pricing) ? profile.pricing.map((p) => ({ item: p.item || '', price: p.price || '', approved: p.approved !== false })) : [],
    qualificationFields: Array.isArray(profile.qualification?.fields) ? profile.qualification.fields.map((f) => ({ ...f })) : [],
    preferredLanguage: profile.preferredLanguage || profile.voice?.language || 'hinglish',
    tone: profile.tone || '',
    callToAction: profile.callToAction || '',
    openingExample: profile.openingExample || '',
    voiceSpeaker: profile.voice?.speaker || '',
    recordingDisclosure: profile.recordingDisclosure || '',
    phone: profile.contact?.phone || '',
    email: profile.contact?.email || '',
    address: profile.contact?.address || '',
    hours: profile.contact?.hours || '',
    apiKeyEnvVar: profile.provider?.apiKeyEnvVar || ''
  };
}

function toProfilePayload(form, includeProvider) {
  const lines = (v) => String(v || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const cleanOfferings = (arr) => (arr || [])
    .filter((s) => String(s.name || '').trim())
    .map((s) => ({
      name: s.name.trim(),
      ...(String(s.description || '').trim() ? { description: s.description.trim() } : {}),
      status: s.status === 'proposed' ? 'proposed' : 'confirmed'
    }));
  const cleanFaqs = (form.faqs || [])
    .filter((f) => f.question.trim() && f.answer.trim())
    .map((f) => ({ question: f.question.trim(), answer: f.answer.trim(), approved: f.approved !== false }));
  const cleanPricing = (form.pricing || [])
    .filter((p) => p.item.trim() && p.price.trim())
    .map((p) => ({ item: p.item.trim(), price: p.price.trim(), approved: p.approved !== false }));
  const cleanQual = (form.qualificationFields || [])
    .filter((f) => f.key && f.label)
    .map((f) => ({
      key: String(f.key).trim(),
      label: String(f.label).trim(),
      type: f.type || 'text',
      ...(f.question ? { question: String(f.question).trim() } : {}),
      ...(Array.isArray(f.options) && f.options.length ? { options: f.options } : {})
    }));
  const pipelineStages = String(form.pipelineStagesText || '').split('\n').map((line) => {
    const [id, ...labelParts] = line.split('|');
    return { id: String(id || '').trim(), label: labelParts.join('|').trim() };
  }).filter((stage) => stage.id && stage.label);

  const payload = {
    industryKey: form.industryKey,
    industry: form.industry,
    timezone: form.timezone,
    description: form.description,
    targetCustomers: form.targetCustomers,
    website: form.website,
    logoUrl: form.logoUrl,
    services: cleanOfferings(form.services),
    products: cleanOfferings(form.products),
    appointmentTypes: String(form.appointmentTypesText || '').split('\n').map((x) => x.trim()).filter(Boolean),
    followUpCategories: String(form.followUpCategoriesText || '').split('\n').map((x) => x.trim()).filter(Boolean),
    pipelineStages,
    objectives: lines(form.objectives),
    faqs: cleanFaqs,
    pricing: cleanPricing,
    qualification: { fields: cleanQual },
    preferredLanguage: form.preferredLanguage,
    tone: form.tone,
    callToAction: form.callToAction,
    openingExample: form.openingExample,
    contact: { phone: form.phone, email: form.email, address: form.address, hours: form.hours },
    recordingDisclosure: form.recordingDisclosure,
    voice: {
      language: form.preferredLanguage,
      ...(form.voiceSpeaker ? { speaker: form.voiceSpeaker } : {})
    }
  };
  if (includeProvider) payload.provider = { apiKeyEnvVar: form.apiKeyEnvVar };
  return payload;
}

export default function CompanyPage({ user, company, onCompanyChanged }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const isPlatformAdmin = user?.role === 'admin' && !company?.archived;
  const companyRole = company?.accessRole || '';
  const isAdmin = !company?.archived && (isPlatformAdmin || ['owner', 'company_admin', 'manager'].includes(companyRole));
  const isTeamAdmin = !company?.archived && (isPlatformAdmin || ['owner', 'company_admin'].includes(companyRole));
  const companyId = company?.companyId;

  const [tab, setTab] = useState(() => searchParams.get('tab') || 'profile');
  const [form, setForm] = useState(null);
  const [companyMeta, setCompanyMeta] = useState(null);
  const [industries, setIndustries] = useState([]);
  const [readiness, setReadiness] = useState(null);
  const [teamUsers, setTeamUsers] = useState([]);
  const [invitations, setInvitations] = useState([]);
  const [teamRoleEdits, setTeamRoleEdits] = useState({});
  const [inviteForm, setInviteForm] = useState({ name: '', email: '', role: 'sales_executive' });
  const [invitationUrl, setInvitationUrl] = useState('');
  const [newService, setNewService] = useState({ name: '', status: 'confirmed' });
  const [newQual, setNewQual] = useState({ key: '', label: '', type: 'text', question: '', optionsText: '' });
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(null);
  const loadSeqRef = useRef(0);

  const requestedTab = searchParams.get('tab');
  useEffect(() => {
    const available = ['profile', 'qualification', 'scripts'].includes(requestedTab)
      || (requestedTab === 'calling' && isTeamAdmin)
      || (requestedTab === 'access' && isTeamAdmin);
    setTab(available ? requestedTab : 'profile');
  }, [requestedTab, isTeamAdmin]);

  const selectTab = (nextTab) => {
    setTab(nextTab);
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (nextTab === 'profile') next.delete('tab');
      else next.set('tab', nextTab);
      return next;
    }, { replace: true });
  };

  const load = useCallback(async () => {
    if (!companyId) return;
    const requestSeq = ++loadSeqRef.current;
    setBusy(true);
    try {
      const [p, r, ind, uRes, inviteRes] = await Promise.all([
        apiFetch(`/api/companies/${companyId}/profile`),
        isTeamAdmin ? apiFetch(`/api/companies/${companyId}/readiness`).catch(() => null) : Promise.resolve(null),
        apiFetch('/api/companies/industries').catch(() => ({ industries: [] })),
        isTeamAdmin ? apiFetch(`/api/companies/${companyId}/access`).catch(() => ({ members: [] })) : Promise.resolve({ members: [] }),
        isTeamAdmin ? apiFetch(`/api/companies/${companyId}/invitations`).catch(() => ({ invitations: [] })) : Promise.resolve({ invitations: [] })
      ]);
      if (requestSeq !== loadSeqRef.current) return;
      setCompanyMeta(p.company);
      setForm(toForm(p.company, p.company.profile));
      setReadiness(r);
      setIndustries(ind?.industries || []);
      setTeamUsers(uRes?.members || []);
      setInvitations(inviteRes?.invitations || []);
      setTeamRoleEdits(Object.fromEntries((uRes?.members || []).map((member) => [member.email, member.role || ''])));
    } catch (err) {
      if (requestSeq === loadSeqRef.current) setNotice({ type: 'error', text: err?.message || 'Could not load the company.' });
    } finally {
      if (requestSeq === loadSeqRef.current) setBusy(false);
    }
  }, [companyId, isAdmin, isTeamAdmin]);

  useEffect(() => {
    setForm(null);
    setCompanyMeta(null);
    setNotice(null);
    load();
  }, [load]);
  const run = async (fn, okText) => {
    setSaving(true);
    setNotice(null);
    try {
      await fn();
      setNotice({ type: 'success', text: okText });
      await load();
      onCompanyChanged?.();
    } catch (err) {
      setNotice({ type: 'error', text: err?.message || 'Request failed.' });
    } finally {
      setSaving(false);
    }
  };

  if (busy && !form) return <LoadingState label="Loading company configuration..." />;
  if (!form) return null;

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const proposedCount = (form.services || []).filter((s) => s.status === 'proposed').length;
  const confirmedCount = (form.services || []).filter((s) => s.status === 'confirmed').length;

  const saveAllProfile = async () => {
    if (form.name.trim() !== (companyMeta?.name || '') || form.agentName.trim() !== (companyMeta?.agentName || '')) {
      await apiFetch(`/api/companies/${companyId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          ...(form.name.trim() ? { name: form.name.trim() } : {}),
          ...(form.agentName.trim() ? { agentName: form.agentName.trim() } : {})
        })
      });
    }
    await apiFetch(`/api/companies/${companyId}/profile`, {
      method: 'PUT',
      body: JSON.stringify(toProfilePayload(form, isPlatformAdmin))
    });
  };

  const addServiceRow = () => {
    const clean = newService.name.trim();
    if (!clean) return;
    setForm((f) => ({ ...f, services: [...f.services, { name: clean, description: '', status: newService.status }] }));
    setNewService({ name: '', status: 'confirmed' });
  };

  const addQualField = () => {
    const labelClean = newQual.label.trim();
    if (!labelClean) return;
    const keyClean = (newQual.key.trim() || labelClean.toLowerCase().replace(/[^a-z0-9]+(.)/g, (_, c) => c.toUpperCase()).replace(/[^a-zA-Z0-9_]/g, '')).replace(/^[^a-zA-Z]+/, 'f');
    if (!keyClean || form.qualificationFields.some((q) => q.key === keyClean)) return;
    setForm((f) => ({
      ...f,
      qualificationFields: [...f.qualificationFields, {
        key: keyClean,
        label: labelClean,
        type: newQual.type,
        question: newQual.question.trim(),
        ...(['select', 'multi_select'].includes(newQual.type) && newQual.optionsText.trim()
          ? { options: [...new Set(newQual.optionsText.split(',').map((item) => item.trim()).filter(Boolean))].slice(0, 12) }
          : {})
      }]
    }));
    setNewQual({ key: '', label: '', type: 'text', question: '', optionsText: '' });
  };

  const inviteMember = async (event) => {
    event.preventDefault();
    setSaving(true);
    setNotice(null);
    setInvitationUrl('');
    try {
      const result = await apiFetch(`/api/companies/${companyId}/invitations`, {
        method: 'POST',
        retryOnNetworkError: false,
        body: JSON.stringify(inviteForm)
      });
      setInviteForm({ name: '', email: '', role: 'sales_executive' });
      setInvitationUrl(result.invitation?.invitationUrl || '');
      setNotice({ type: 'success', text: `Invitation sent to ${result.invitation?.email || inviteForm.email}.` });
      await load();
    } catch (err) {
      setNotice({ type: 'error', text: err?.message || 'Could not invite this team member.' });
    } finally { setSaving(false); }
  };

  const revokeInvitation = async (invitation) => {
    setSaving(true);
    setNotice(null);
    try {
      await apiFetch(`/api/companies/${companyId}/invitations/${encodeURIComponent(invitation.invitationId)}`, {
        method: 'DELETE', retryOnNetworkError: false
      });
      setNotice({ type: 'success', text: `Invitation for ${invitation.email} was revoked.` });
      await load();
    } catch (err) {
      setNotice({ type: 'error', text: err?.message || 'Could not revoke the invitation.' });
    } finally { setSaving(false); }
  };

  const resetQualToIndustry = () => {
    const tpl = industries.find((t) => t.id === form.industryKey);
    if (!tpl?.qualificationFields?.length) return;
    setForm((f) => ({ ...f, qualificationFields: tpl.qualificationFields.map((q) => ({ ...q })) }));
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={companyMeta?.profile?.industry || 'Company Workspace'}
        title={companyMeta?.name || company?.name || 'Company'}
        subtitle="Manage this company's independent profile, confirmed services, lead qualification schema, AI scripts, and access controls."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && (
              <button
                type="button"
                disabled={saving}
                onClick={() => run(saveAllProfile, 'Company profile saved. Draft scripts updated if affected.')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" /> {saving ? 'Saving…' : 'Save Changes'}
              </button>
            )}
            <button type="button" onClick={load} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold">
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </button>
          </div>
        }
      />

      {company?.archived && (
        <StatusNotice type="warning" title="Historical archive — read only">
          Records in this workspace are preserved for historical review. They cannot be used to start campaigns, edit scripts, or place calls.
        </StatusNotice>
      )}

      {notice && <StatusNotice type={notice.type}>{notice.text}</StatusNotice>}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
        {[
          { id: 'profile', label: 'Profile & Services', icon: Building2 },
          { id: 'qualification', label: `Qualification Fields (${form.qualificationFields.length})`, icon: ListChecks },
          { id: 'scripts', label: 'AI Script Studio', icon: FileText },
          ...(isTeamAdmin ? [{ id: 'calling', label: 'Calling Setup', icon: PhoneCall }] : []),
          ...(isTeamAdmin ? [{ id: 'access', label: 'Team Access', icon: Users }] : [])
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => selectTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
                tab === t.id
                  ? 'bg-teal-600 text-white shadow-sm'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {t.label}
            </button>
          );
        })}
      </div>

      {tab === 'calling' && isTeamAdmin && (
        <div className="space-y-5">
          <Card>
            <CardHeader title="Calling provider readiness" subtitle="Provider state is checked from this customer account’s saved Sarvam connection and calling number." action={<StatusPill tone={readiness?.provider?.ready ? 'emerald' : 'amber'}>{readiness?.provider?.ready ? 'Ready' : 'Not ready'}</StatusPill>} />
            <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2">
              <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Agent / script</div><div className="mt-1 text-xs font-semibold">{readiness?.approvedScript ? `Approved version ${readiness.approvedScript.number}${readiness.approvedScript.stale ? ' · outdated' : ''}` : 'No approved production script'}</div></div>
              <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Phone route</div><div className="mt-1 text-xs font-semibold">{readiness?.provider?.numberConfigured || company?.isLive ? 'Customer account number configured' : 'Not configured for this customer account'}</div></div>
            </div>
            <div className="px-5 pb-5"><StatusNotice type="info">This workspace uses the Sarvam deployment and authorized number configured for its customer account. Switching workspaces never changes the provider route. Verify provider readiness and publish this company’s current script before placing calls.</StatusNotice></div>
          </Card>
          <Card>
            <CardHeader title="Readiness checks" subtitle="Complete these before anyone requests production publication or phone routing." />
            <div className="grid grid-cols-1 gap-2 p-5 sm:grid-cols-2 text-xs">
              {[
                ['Company profile', readiness?.profile?.complete],
                ['Provider configuration', readiness?.provider?.configured],
                ['Supported calling number', readiness?.provider?.numberConfigured],
                ['Production script approval', Boolean(readiness?.approvedScript && !readiness.approvedScript.stale)]
              ].map(([label, ready]) => <div key={label} className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2.5 dark:border-slate-700"><span>{label}</span><StatusPill tone={ready ? 'emerald' : 'amber'}>{ready ? 'Ready' : 'Needs setup'}</StatusPill></div>)}
            </div>
          </Card>
        </div>
      )}

      {/* TAB 1: PROFILE & SERVICES */}
      {tab === 'profile' && (
        <div className="space-y-5">
          <Card>
            <CardHeader
              title="Identity, Industry & Voice Preferences"
              subtitle="Only verified details saved here (and approved KB facts) enter generated AI calling scripts."
              action={companyMeta?.profileCompleteness && (
                <StatusPill tone={companyMeta.profileCompleteness.complete ? 'emerald' : 'amber'}>
                  {companyMeta.profileCompleteness.complete ? 'Profile Complete' : `${companyMeta.profileCompleteness.missing.length} Missing`}
                </StatusPill>
              )}
            />
            <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div><label className={LABEL_CLS}>Company Name</label><input className={INPUT_CLS} value={form.name} onChange={set('name')} disabled={!isAdmin} /></div>
              <div><label className={LABEL_CLS}>AI Voice Agent Name</label><input className={INPUT_CLS} value={form.agentName} onChange={set('agentName')} disabled={!isAdmin} /></div>
              <div>
                <label className={LABEL_CLS}>Industry Template</label>
                <select
                  className={INPUT_CLS}
                  value={form.industryKey}
                  disabled={!isAdmin}
                  onChange={(e) => {
                    const key = e.target.value;
                    const tpl = industries.find((t) => t.id === key);
                    setForm((f) => {
                      const previousTemplate = industries.find((item) => item.id === f.industryKey);
                      const currentTypes = String(f.appointmentTypesText || '').split('\n').map((x) => x.trim()).filter(Boolean);
                      const wasTemplateTypes = !currentTypes.length || JSON.stringify(currentTypes) === JSON.stringify(previousTemplate?.appointmentTypes || []);
                      const currentFollowUpCategories = String(f.followUpCategoriesText || '').split('\n').map((x) => x.trim()).filter(Boolean);
                      const wasTemplateFollowUpCategories = !currentFollowUpCategories.length || JSON.stringify(currentFollowUpCategories) === JSON.stringify(previousTemplate?.followUpCategories || []);
                      const currentStages = String(f.pipelineStagesText || '').split('\n').map((line) => {
                        const [id, ...label] = line.split('|');
                        return { id: String(id || '').trim(), label: label.join('|').trim() };
                      }).filter((stage) => stage.id && stage.label);
                      const wasTemplateStages = !currentStages.length || JSON.stringify(currentStages) === JSON.stringify(previousTemplate?.pipelineStages || []);
                      return {
                        ...f,
                        industryKey: key,
                        ...(wasTemplateTypes && tpl?.appointmentTypes ? { appointmentTypesText: tpl.appointmentTypes.join('\n') } : {}),
                        ...(wasTemplateFollowUpCategories && tpl?.followUpCategories ? { followUpCategoriesText: tpl.followUpCategories.join('\n') } : {}),
                        ...(wasTemplateStages && tpl?.pipelineStages ? { pipelineStagesText: tpl.pipelineStages.map((stage) => `${stage.id} | ${stage.label}`).join('\n') } : {}),
                        ...(tpl && key !== 'generic' && !f.industry ? { industry: tpl.label } : {})
                      };
                    });
                  }}
                >
                  {industries.map((ind) => <option key={ind.id} value={ind.id}>{ind.label}</option>)}
                </select>
              </div>

              <div><label className={LABEL_CLS}>Industry Name</label><input className={INPUT_CLS} value={form.industry} onChange={set('industry')} disabled={!isAdmin} /></div>
              <div><label className={LABEL_CLS}>Appointment Timezone</label><input className={INPUT_CLS} value={form.timezone} onChange={set('timezone')} disabled={!isAdmin} placeholder="Asia/Kolkata" /></div>
              <div className="md:col-span-2"><label className={LABEL_CLS}>Business Description</label><textarea className={INPUT_CLS} rows={3} value={form.description} onChange={set('description')} disabled={!isAdmin} /></div>
              <div><label className={LABEL_CLS}>Target Customers</label><input className={INPUT_CLS} value={form.targetCustomers} onChange={set('targetCustomers')} disabled={!isAdmin} /></div>
              <div><label className={LABEL_CLS}>Conversation Tone</label><input className={INPUT_CLS} value={form.tone} onChange={set('tone')} disabled={!isAdmin} /></div>
              <div>
                <label className={LABEL_CLS}>Preferred Language</label>
                <select className={INPUT_CLS} value={form.preferredLanguage} onChange={set('preferredLanguage')} disabled={!isAdmin}>
                  <option value="hinglish">Hinglish</option>
                  <option value="hi-IN">Hindi</option>
                  <option value="en-IN">Indian English</option>
                </select>
              </div>
              <div><label className={LABEL_CLS}>Primary Call-to-Action</label><input className={INPUT_CLS} value={form.callToAction} onChange={set('callToAction')} disabled={!isAdmin} /></div>
              <div className="md:col-span-2"><label className={LABEL_CLS}>Appointment Types (one per line)</label><textarea className={INPUT_CLS} rows={4} value={form.appointmentTypesText} onChange={set('appointmentTypesText')} disabled={!isAdmin} placeholder="Consultation&#10;Product Demo&#10;Requirements Meeting" /><p className="mt-1 text-[10px] text-slate-500">New workspaces start with industry defaults. Editing this list configures this company's booking form.</p></div>
              <div className="md:col-span-2"><label className={LABEL_CLS}>Follow-up Categories (one per line)</label><textarea className={INPUT_CLS} rows={4} value={form.followUpCategoriesText} onChange={set('followUpCategoriesText')} disabled={!isAdmin} placeholder="Consultation follow-up&#10;Proposal follow-up&#10;Customer callback" /><p className="mt-1 text-[10px] text-slate-500">New workspaces start with industry defaults. Admins can customize this company's follow-up categories.</p></div>
              <div className="md:col-span-2"><label className={LABEL_CLS}>CRM Pipeline Stages (stage_id | display name, one per line)</label><textarea className={`${INPUT_CLS} font-mono`} rows={6} value={form.pipelineStagesText} onChange={set('pipelineStagesText')} disabled={!isAdmin} placeholder="new | New Lead&#10;contacted | Contacted&#10;qualified | Qualified" /><p className="mt-1 text-[10px] text-slate-500">Keep stage IDs stable when you change display names. Previous stage history stays attached to its original ID.</p></div>
              <div className="md:col-span-2"><label className={LABEL_CLS}>Preferred Outbound Opening Example</label><textarea className={INPUT_CLS} rows={2} value={form.openingExample} onChange={set('openingExample')} disabled={!isAdmin} /></div>
              <div className="md:col-span-2"><label className={LABEL_CLS}>Business / Campaign Objectives (one per line)</label><textarea className={INPUT_CLS} rows={2} value={form.objectives} onChange={set('objectives')} disabled={!isAdmin} /></div>
              <div className="md:col-span-2"><label className={LABEL_CLS}>Recording Disclosure</label><input className={INPUT_CLS} value={form.recordingDisclosure} onChange={set('recordingDisclosure')} disabled={!isAdmin} placeholder="This call may be recorded for quality and training purposes." /></div>
            </div>
          </Card>

          {/* Editable Service Catalog with Confirmed vs Proposed Confirmation Gate */}
          <Card>
            <CardHeader
              title="Services & Offerings Catalog"
              subtitle="Proposed services are editable drafts and are NEVER advertised to customers until confirmed."
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill tone="emerald">{confirmedCount} Confirmed</StatusPill>
                  {proposedCount > 0 && <StatusPill tone="amber">{proposedCount} Proposed (Needs Confirmation)</StatusPill>}
                  {isAdmin && proposedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, services: f.services.map((s) => ({ ...s, status: 'confirmed' })) }))}
                      className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                    >
                      Confirm All Proposed
                    </button>
                  )}
                </div>
              }
            />
            <div className="p-5 space-y-3 text-xs">
              {proposedCount > 0 && (
                <StatusNotice type="warning">
                  {proposedCount} service(s) are marked <strong>Proposed</strong>. Click <strong>Confirm</strong> on the services you want the AI assistant to mention on calls, then click <strong>Save Changes</strong>.
                </StatusNotice>
              )}

              {isAdmin && (
                <div className="flex flex-wrap gap-2">
                  <input
                    className={`${INPUT_CLS} flex-1 min-w-[200px]`}
                    value={newService.name}
                    onChange={(e) => setNewService((s) => ({ ...s, name: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addServiceRow(); } }}
                    placeholder="Add new service name..."
                  />
                  <select className="px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs" value={newService.status} onChange={(e) => setNewService((s) => ({ ...s, status: e.target.value }))}>
                    <option value="confirmed">Confirmed</option>
                    <option value="proposed">Proposed</option>
                  </select>
                  <button type="button" onClick={addServiceRow} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold">
                    <Plus className="w-3.5 h-3.5" /> Add Service
                  </button>
                </div>
              )}

              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                {form.services.length === 0 ? (
                  <div className="p-4 text-slate-500">No services added yet.</div>
                ) : form.services.map((svc, idx) => (
                  <div key={`${svc.name}-${idx}`} className="p-3 flex flex-wrap items-center gap-2 justify-between">
                    <div className="flex-1 min-w-[180px] grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        className={INPUT_CLS}
                        disabled={!isAdmin}
                        value={svc.name}
                        onChange={(e) => setForm((f) => ({ ...f, services: f.services.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)) }))}
                      />
                      <input
                        className={INPUT_CLS}
                        disabled={!isAdmin}
                        value={svc.description || ''}
                        placeholder="Short approved description (optional)"
                        onChange={(e) => setForm((f) => ({ ...f, services: f.services.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)) }))}
                      />
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <StatusPill tone={svc.status === 'confirmed' ? 'emerald' : 'amber'}>
                        {svc.status === 'confirmed' ? 'Confirmed' : 'Proposed'}
                      </StatusPill>
                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            onClick={() => setForm((f) => ({ ...f, services: f.services.map((x, i) => (i === idx ? { ...x, status: x.status === 'confirmed' ? 'proposed' : 'confirmed' } : x)) }))}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            {svc.status === 'confirmed' ? 'Mark Proposed' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setForm((f) => ({ ...f, services: f.services.filter((_, i) => i !== idx) }))}
                            className="p-1.5 text-slate-400 hover:text-rose-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </Card>

          {/* FAQs, Pricing, Contact & Provider */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <Card>
              <CardHeader
                title="Approved FAQs & Pricing"
                subtitle="Only entries approved here are quoted on calls; AI never invents prices."
              />
              <div className="p-5 space-y-4 text-xs">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Frequently Asked Questions</span>
                    {isAdmin && <button type="button" onClick={() => setForm((f) => ({ ...f, faqs: [...f.faqs, { question: '', answer: '', approved: true }] }))} className="inline-flex items-center gap-1 text-teal-600 font-semibold"><Plus className="w-3 h-3" /> Add FAQ</button>}
                  </div>
                  {form.faqs.length === 0 ? <div className="text-slate-400">No FAQs configured yet.</div> : form.faqs.map((faq, idx) => (
                    <div key={idx} className="space-y-1.5 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
                      <div className="flex gap-1.5">
                        <input className={INPUT_CLS} disabled={!isAdmin} value={faq.question} placeholder="Question" onChange={(e) => setForm((f) => ({ ...f, faqs: f.faqs.map((x, i) => (i === idx ? { ...x, question: e.target.value } : x)) }))} />
                        {isAdmin && <button type="button" onClick={() => setForm((f) => ({ ...f, faqs: f.faqs.filter((_, i) => i !== idx) }))} className="p-1.5 text-slate-400 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>}
                      </div>
                      <input className={INPUT_CLS} disabled={!isAdmin} value={faq.answer} placeholder="Approved answer" onChange={(e) => setForm((f) => ({ ...f, faqs: f.faqs.map((x, i) => (i === idx ? { ...x, answer: e.target.value } : x)) }))} />
                    </div>
                  ))}
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Approved Pricing</span>
                    {isAdmin && <button type="button" onClick={() => setForm((f) => ({ ...f, pricing: [...f.pricing, { item: '', price: '', approved: true }] }))} className="inline-flex items-center gap-1 text-teal-600 font-semibold"><Plus className="w-3 h-3" /> Add Price</button>}
                  </div>
                  {form.pricing.length === 0 ? <div className="text-slate-400">No pricing approved — AI will offer a team callback for quotes.</div> : form.pricing.map((pr, idx) => (
                    <div key={idx} className="flex gap-1.5 items-center">
                      <input className={INPUT_CLS} disabled={!isAdmin} value={pr.item} placeholder="Service / Plan" onChange={(e) => setForm((f) => ({ ...f, pricing: f.pricing.map((x, i) => (i === idx ? { ...x, item: e.target.value } : x)) }))} />
                      <input className={INPUT_CLS} disabled={!isAdmin} value={pr.price} placeholder="Approved Price" onChange={(e) => setForm((f) => ({ ...f, pricing: f.pricing.map((x, i) => (i === idx ? { ...x, price: e.target.value } : x)) }))} />
                      {isAdmin && <button type="button" onClick={() => setForm((f) => ({ ...f, pricing: f.pricing.filter((_, i) => i !== idx) }))} className="p-1.5 text-slate-400 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>}
                    </div>
                  ))}
                </div>
              </div>
            </Card>

            <Card>
              <CardHeader
                title="Verified Contact & Calling Provider"
                subtitle="Provider secrets are referenced by server env-var NAME only, never stored in the database."
              />
              <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div><label className={LABEL_CLS}>Verified Phone</label><input className={INPUT_CLS} value={form.phone} onChange={set('phone')} disabled={!isAdmin} /></div>
                <div><label className={LABEL_CLS}>Verified Email</label><input className={INPUT_CLS} value={form.email} onChange={set('email')} disabled={!isAdmin} /></div>
                <div><label className={LABEL_CLS}>Website</label><input className={INPUT_CLS} value={form.website} onChange={set('website')} disabled={!isAdmin} placeholder="https://" /></div>
                <div><label className={LABEL_CLS}>Business Hours</label><input className={INPUT_CLS} value={form.hours} onChange={set('hours')} disabled={!isAdmin} /></div>
                <div className="sm:col-span-2"><label className={LABEL_CLS}>Address</label><input className={INPUT_CLS} value={form.address} onChange={set('address')} disabled={!isAdmin} /></div>
                <div><label className={LABEL_CLS}>Logo URL</label><input className={INPUT_CLS} value={form.logoUrl} onChange={set('logoUrl')} disabled={!isAdmin} placeholder="https://" /></div>
                {isPlatformAdmin && (
                  <div><label className={LABEL_CLS}>Dedicated API Key Env Var NAME</label><input className={INPUT_CLS} value={form.apiKeyEnvVar} onChange={set('apiKeyEnvVar')} placeholder="Leave empty for shared line" /></div>
                )}
                {readiness && (
                  <div className="sm:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-3 space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <ShieldCheck className={`w-3.5 h-3.5 ${readiness.provider.ready ? 'text-emerald-600' : 'text-amber-600'}`} />
                      Provider Readiness ({readiness.provider.mode} line): {readiness.provider.ready ? 'Ready' : 'Blocked'}
                    </div>
                    {!readiness.provider.ready && (
                      <div className="text-[11px] text-amber-700 dark:text-amber-300">{readiness.provider.blockers.join(' ')}</div>
                    )}
                  </div>
                )}
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* TAB 2: LEAD QUALIFICATION SCHEMA & WORKFLOW TEMPLATES */}
      {tab === 'qualification' && (
        <div className="space-y-5">
          <Card>
            <CardHeader
              title="Dynamic Lead Qualification Schema"
              subtitle="These fields drive AI discovery questions, post-call extraction, lead forms, and CSV/Excel exports for this company."
              action={isAdmin && (
                <button type="button" onClick={resetQualToIndustry} className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
                  Reset to {form.industryKey} Defaults
                </button>
              )}
            />
            <div className="p-5 space-y-3 text-xs">
              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                {form.qualificationFields.map((qf, idx) => (
                  <div key={qf.key} className="p-3 grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
                    <div className="md:col-span-3">
                      <input className={INPUT_CLS} disabled={!isAdmin} value={qf.label} onChange={(e) => setForm((f) => ({ ...f, qualificationFields: f.qualificationFields.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)) }))} />
                      <div className="text-[10px] font-mono text-slate-400 mt-0.5">{qf.key}</div>
                    </div>
                    <div className="md:col-span-2">
                      <select className={INPUT_CLS} disabled={!isAdmin} value={qf.type || 'text'} onChange={(e) => setForm((f) => ({ ...f, qualificationFields: f.qualificationFields.map((x, i) => (i === idx ? { ...x, type: e.target.value, ...(['select', 'multi_select'].includes(e.target.value) ? {} : { options: undefined }) } : x)) }))}>
                        <option value="text">Text</option>
                        <option value="long_text">Long text</option>
                        <option value="select">Select</option>
                        <option value="multi_select">Multiple selection</option>
                        <option value="number">Number</option>
                        <option value="currency">Currency</option>
                        <option value="boolean">Yes/No</option>
                        <option value="date">Date</option>
                      </select>
                    </div>
                    <div className="md:col-span-6">
                      <input className={INPUT_CLS} disabled={!isAdmin} value={qf.question || ''} placeholder="Adaptive question hint for the AI assistant" onChange={(e) => setForm((f) => ({ ...f, qualificationFields: f.qualificationFields.map((x, i) => (i === idx ? { ...x, question: e.target.value } : x)) }))} />
                    </div>
                    {['select', 'multi_select'].includes(qf.type) && (
                      <input className="md:col-span-11 w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs dark:border-slate-700 dark:bg-slate-900" disabled={!isAdmin} value={(qf.options || []).join(', ')} placeholder="Allowed options, comma separated" onChange={(e) => {
                        const options = [...new Set(e.target.value.split(',').map((item) => item.trim()).filter(Boolean))].slice(0, 12);
                        setForm((f) => ({ ...f, qualificationFields: f.qualificationFields.map((x, i) => (i === idx ? { ...x, options } : x)) }));
                      }} />
                    )}
                    <div className="md:col-span-1 flex justify-end">
                      {isAdmin && (
                        <div className="flex items-center gap-1">
                          <button type="button" disabled={idx === 0} aria-label={`Move ${qf.label} up`} onClick={() => setForm((f) => { const list = [...f.qualificationFields]; [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]]; return { ...f, qualificationFields: list }; })} className="rounded p-1 text-slate-400 disabled:opacity-30"><ArrowUp className="h-3.5 w-3.5" /></button>
                          <button type="button" disabled={idx === form.qualificationFields.length - 1} aria-label={`Move ${qf.label} down`} onClick={() => setForm((f) => { const list = [...f.qualificationFields]; [list[idx + 1], list[idx]] = [list[idx], list[idx + 1]]; return { ...f, qualificationFields: list }; })} className="rounded p-1 text-slate-400 disabled:opacity-30"><ArrowDown className="h-3.5 w-3.5" /></button>
                          <button type="button" aria-label={`Archive ${qf.label}`} onClick={() => setForm((f) => ({ ...f, qualificationFields: f.qualificationFields.filter((_, i) => i !== idx) }))} className="rounded p-1.5 text-slate-400 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {(companyMeta?.profile?.qualification?.archivedFields || []).length > 0 && (
                <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/20 p-3">
                  <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">Archived fields retained for historical answers</div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {companyMeta.profile.qualification.archivedFields.map((field) => (
                      <span key={`${field.key}-${field.archivedAt || ''}`} className="rounded-lg border border-amber-200 dark:border-amber-900/60 px-2 py-1 text-[10px] text-amber-800 dark:text-amber-300" title={field.key}>
                        {field.label}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {isAdmin && (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-2 pt-2">
                  <input className={`${INPUT_CLS} md:col-span-3`} value={newQual.label} onChange={(e) => setNewQual((q) => ({ ...q, label: e.target.value }))} placeholder="New field label (e.g. Company Size)" />
                  <select className={`${INPUT_CLS} md:col-span-2`} value={newQual.type} onChange={(e) => setNewQual((q) => ({ ...q, type: e.target.value }))}>
                    <option value="text">Text</option><option value="long_text">Long text</option><option value="number">Number</option><option value="currency">Currency</option><option value="select">Dropdown</option><option value="multi_select">Multiple selection</option><option value="date">Date</option><option value="boolean">Yes/No</option>
                  </select>
                  <input className={`${INPUT_CLS} md:col-span-5`} value={newQual.question} onChange={(e) => setNewQual((q) => ({ ...q, question: e.target.value }))} placeholder="Question hint for AI assistant" />
                  {['select', 'multi_select'].includes(newQual.type) && <input className={`${INPUT_CLS} md:col-span-5`} value={newQual.optionsText} onChange={(e) => setNewQual((q) => ({ ...q, optionsText: e.target.value }))} placeholder="Options, comma separated" />}
                  <button type="button" onClick={addQualField} className="md:col-span-2 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold">
                    <Plus className="w-3.5 h-3.5" /> Add Field
                  </button>
                </div>
              )}
            </div>
          </Card>

          {companyMeta?.profile?.initialized && (
            <Card>
              <CardHeader title="Initialized Industry Templates & Workflows" subtitle="Automatically configured for this company's industry (no code changes needed)." />
              <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-700 dark:text-slate-200">Campaign Templates</div>
                  {(companyMeta.profile.initialized.campaignTemplates || []).map((tpl, idx) => (
                    <div key={idx} className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
                      <div className="font-semibold">{tpl.name} <span className="text-[10px] uppercase text-teal-600">({tpl.direction})</span></div>
                      <div className="text-slate-500 text-[11px]">{tpl.objective}</div>
                    </div>
                  ))}
                </div>
                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-700 dark:text-slate-200">Follow-up Workflow & Analytics</div>
                  <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1">
                    <div>Auto-start calls on creation: <strong>{companyMeta.profile.initialized.followUpWorkflow?.autoStart ? 'Yes' : 'Disabled (Safe)'}</strong></div>
                    <div>Follow-up steps: {(companyMeta.profile.initialized.followUpWorkflow?.steps || []).map((s) => `${s.afterHours}h ${s.action}`).join(' → ')}</div>
                    <div>Tracked metrics: {(companyMeta.profile.initialized.analytics?.metrics || []).join(', ')}</div>
                  </div>
                </div>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* TAB 3: CENTRAL AI SCRIPT STUDIO */}
      {tab === 'scripts' && (
        <Card>
          <CardHeader
            title="Company scripts use the central AI Agent Studio"
            subtitle="Drafts, tests, approvals, publishing, and rollback live in the agent version history for this company."
          />
          <div className="p-5 flex flex-col items-start gap-3 text-xs">
            <p className="max-w-2xl text-slate-600 dark:text-slate-300">Company profile and approved knowledge updates prepare a local draft in this company&apos;s Agent Studio. Saving a draft never changes the active provider routing.</p>
            <Link to="/agents" className="inline-flex items-center gap-2 rounded-xl bg-teal-600 px-4 py-2.5 font-bold text-white hover:bg-teal-700">Open AI Agent Studio</Link>
          </div>
        </Card>
      )}

      {/* TAB 4: COMPANY-SCOPED TEAM ROLES */}
      {tab === 'access' && isTeamAdmin && (
        <div className="space-y-5">
        <Card>
          <CardHeader title="Invite a team member" subtitle="Invitations grant access to this workspace only and expire after 48 hours." />
          <form onSubmit={inviteMember} className="grid grid-cols-1 gap-3 p-5 text-xs sm:grid-cols-4 sm:items-end">
            <div><label className={LABEL_CLS}>Name</label><input required minLength={2} maxLength={80} className={INPUT_CLS} value={inviteForm.name} onChange={(event) => setInviteForm((current) => ({ ...current, name: event.target.value }))} /></div>
            <div><label className={LABEL_CLS}>Email</label><input required type="email" maxLength={120} className={INPUT_CLS} value={inviteForm.email} onChange={(event) => setInviteForm((current) => ({ ...current, email: event.target.value }))} /></div>
            <div><label className={LABEL_CLS}>Workspace role</label><select className={INPUT_CLS} value={inviteForm.role} onChange={(event) => setInviteForm((current) => ({ ...current, role: event.target.value }))}><option value="company_admin">Company admin</option><option value="manager">Manager</option><option value="sales_executive">Sales executive</option><option value="viewer">Viewer</option></select></div>
            <button type="submit" disabled={saving || company?.platformStatus !== 'active'} className="rounded-xl bg-teal-600 px-3 py-2.5 font-semibold text-white disabled:opacity-50">{saving ? 'Sending…' : 'Send invitation'}</button>
          </form>
          {invitationUrl && <div className="px-5 pb-4 text-[11px] text-slate-500">Local development invite link: <a className="break-all font-semibold text-teal-700 underline dark:text-teal-300" href={invitationUrl}>{invitationUrl}</a></div>}
        </Card>

        <Card>
          <CardHeader title="Workspace invitations" subtitle="Pending, accepted, expired and revoked invitations are recorded for this company." />
          <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {invitations.length ? invitations.map((invitation) => <div key={invitation.invitationId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"><div><div className="font-semibold text-slate-900 dark:text-white">{invitation.name} · {invitation.email}</div><div className="mt-0.5 text-[10px] text-slate-500">{roleLabel(invitation.role)} · {invitation.status} · expires {formatDateTime(invitation.expiresAt)}</div></div><div className="flex items-center gap-2"><StatusPill tone={invitation.status === 'pending' ? 'amber' : invitation.status === 'accepted' ? 'emerald' : 'slate'}>{invitation.status}</StatusPill>{invitation.status === 'pending' && <button type="button" disabled={saving} onClick={() => revokeInvitation(invitation)} className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-semibold text-rose-700 disabled:opacity-50 dark:border-slate-700 dark:text-rose-300">Revoke</button>}</div></div>) : <div className="p-5 text-slate-500">No workspace invitations yet.</div>}
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Team access and roles"
            subtitle="Company roles apply only to this workspace. Platform administrators keep global access."
          />
          <div className="p-5 space-y-2 text-xs">
            {teamUsers.length === 0 ? (
              <div className="text-slate-500">No team accounts are available yet. A platform administrator can create accounts in Settings → Team.</div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                {teamUsers.map((u) => {
                  return (
                    <div key={u.userId || u.email} className="p-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-white">{u.name || u.email}</div>
                        <div className="text-[11px] text-slate-500">{u.email} · {u.platformAdmin ? 'Platform administrator' : (u.role || 'No access')}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusPill tone={u.platformAdmin || u.status === 'active' ? 'emerald' : u.status === 'invited' ? 'amber' : 'slate'}>
                          {u.platformAdmin ? 'All companies' : u.status === 'invited' ? 'Invitation pending' : u.role ? u.role.replaceAll('_', ' ') : 'No access'}
                        </StatusPill>
                        {!u.platformAdmin && u.status === 'active' && (
                          <select
                            className={`${INPUT_CLS} !w-auto min-w-36`}
                            aria-label={`Role for ${u.email}`}
                            value={teamRoleEdits[u.email] || ''}
                            onChange={(event) => setTeamRoleEdits((current) => ({ ...current, [u.email]: event.target.value }))}
                          >
                            <option value="">No access</option>
                            <option value="owner">Company owner</option>
                            <option value="company_admin">Company admin</option>
                            <option value="manager">Manager</option>
                            <option value="sales_executive">Sales executive</option>
                            <option value="viewer">Viewer</option>
                          </select>
                        )}
                        {!u.platformAdmin && u.status === 'active' && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => run(
                              () => apiFetch(`/api/companies/${companyId}/access`, { method: 'PUT', body: JSON.stringify({ email: u.email, role: teamRoleEdits[u.email] || null }) }),
                              teamRoleEdits[u.email] ? `Set ${u.email} to ${teamRoleEdits[u.email].replaceAll('_', ' ')}.` : `Removed ${u.email} from this company.`
                            )}
                            className="px-2.5 py-1.5 rounded-lg bg-teal-600 text-white font-semibold hover:bg-teal-700 disabled:opacity-50"
                          >
                            Save role
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>
        </div>
      )}
    </div>
  );
}

export { LIST_FIELDS };
