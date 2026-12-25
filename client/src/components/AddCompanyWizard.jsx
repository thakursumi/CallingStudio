import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2
} from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { Modal, StatusNotice, StatusPill } from './UI.jsx';

const INPUT_CLS =
  'w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:border-teal-500 focus:outline-none';
const LABEL_CLS = 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1';

const FALLBACK_INDUSTRIES = [
  { id: 'software', label: 'Software Development & Technology', consultationLabel: 'technical consultation', qualificationFields: [], campaignTemplates: [] },
  { id: 'marketing', label: 'Marketing, Branding & Digital Growth', consultationLabel: 'marketing consultation', qualificationFields: [], campaignTemplates: [] },
  { id: 'healthcare', label: 'Healthcare', consultationLabel: 'appointment', qualificationFields: [], campaignTemplates: [] },
  { id: 'education', label: 'Education & Training', consultationLabel: 'counselling session', qualificationFields: [], campaignTemplates: [] },
  { id: 'manufacturing', label: 'Manufacturing & Industrial', consultationLabel: 'sales discussion', qualificationFields: [], campaignTemplates: [] },
  { id: 'retail', label: 'Retail & E-commerce', consultationLabel: 'callback', qualificationFields: [], campaignTemplates: [] },
  { id: 'generic', label: 'General Business / Other', consultationLabel: 'consultation', qualificationFields: [], campaignTemplates: [] }
];

const STEPS = [
  { id: 1, title: 'Company profile' },
  { id: 2, title: 'Services & goals' },
  { id: 3, title: 'AI agent' },
  { id: 4, title: 'Calling setup' },
  { id: 5, title: 'Review & test' },
  { id: 6, title: 'Create workspace' }
];

export default function AddCompanyWizard({ open, onClose, onCreated }) {
  const [step, setStep] = useState(1);
  const [industries, setIndustries] = useState(FALLBACK_INDUSTRIES);
  const [onboarding, setOnboarding] = useState(null);
  const [optionsError, setOptionsError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Step 1
  const [name, setName] = useState('');
  const [agentName, setAgentName] = useState('');
  const [industryKey, setIndustryKey] = useState('software');
  const [industry, setIndustry] = useState('Software Development & Technology');
  const [description, setDescription] = useState('');
  const [targetCustomers, setTargetCustomers] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [country, setCountry] = useState('India');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [contactConfirmed, setContactConfirmed] = useState(false);

  // Step 2
  const [services, setServices] = useState([]);
  const [newServiceName, setNewServiceName] = useState('');
  const [newServiceStatus, setNewServiceStatus] = useState('confirmed');
  const [objectives, setObjectives] = useState('');
  const [faqs, setFaqs] = useState([]);
  const [pricing, setPricing] = useState([]);

  // Step 3
  const [preferredLanguage, setPreferredLanguage] = useState('hinglish');
  const [tone, setTone] = useState('warm, polite, professional and consultative');
  const [voiceSpeaker, setVoiceSpeaker] = useState('simran_enhi_customer');
  const [callToAction, setCallToAction] = useState('');
  const [recordingDisclosure, setRecordingDisclosure] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [hours, setHours] = useState('');
  const [address, setAddress] = useState('');
  const [testMessage, setTestMessage] = useState('');
  const [testReply, setTestReply] = useState('');
  const [testingAssistant, setTestingAssistant] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const draftLoadedRef = useRef(false);
  const draftTimerRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    draftLoadedRef.current = false;
    Promise.all([
      apiFetch('/api/companies/industries'),
      apiFetch('/api/companies/onboarding-options'),
      apiFetch('/api/companies/onboarding-draft').catch(() => ({ status: 'empty', draft: null }))
    ])
      .then(([res, options, saved]) => {
        if (Array.isArray(res?.industries) && res.industries.length) {
          setIndustries(res.industries);
        }
        setOnboarding(options);
        const draft = saved?.status === 'in_progress' ? saved.draft : null;
        const profile = draft?.profile || {};
        const contact = profile.contact || {};
        if (draft) {
          setStep(Math.max(1, Math.min(6, Number(saved.step) || 1)));
          setRequestId(draft.requestId || crypto.randomUUID());
          setName(draft.name || '');
          setAgentName(draft.agentName || '');
          setIndustryKey(profile.industryKey || 'software');
          setIndustry(profile.industry || 'Software Development & Technology');
          setDescription(profile.description || '');
          setTargetCustomers(profile.targetCustomers || '');
          setLogoUrl(profile.logoUrl || '');
          setCountry(profile.country || 'India');
          setTimezone(profile.timezone || 'Asia/Kolkata');
          setContactConfirmed(contact.verificationStatus === 'owner_confirmed');
          setServices(Array.isArray(profile.services) ? profile.services : []);
          setObjectives(Array.isArray(profile.objectives) ? profile.objectives.join('\n') : '');
          setFaqs(Array.isArray(profile.faqs) ? profile.faqs : []);
          setPricing(Array.isArray(profile.pricing) ? profile.pricing : []);
          setPreferredLanguage(profile.preferredLanguage || profile.voice?.language || 'hinglish');
          setTone(profile.tone || 'warm, polite, professional and consultative');
          setVoiceSpeaker(profile.voice?.speaker || 'simran_enhi_customer');
          setCallToAction(profile.callToAction || '');
          setRecordingDisclosure(profile.recordingDisclosure || '');
          setPhone(contact.phone || '');
          setEmail(contact.email || '');
          setWebsite(profile.website || '');
          setHours(contact.hours || '');
          setAddress(contact.address || '');
        }
        draftLoadedRef.current = true;
      })
      .catch((err) => setOptionsError(err?.message || 'Could not load workspace setup options.'));
  }, [open]);

  useEffect(() => () => clearTimeout(draftTimerRef.current), []);

  const selectedTemplate = useMemo(
    () => industries.find((t) => t.id === industryKey) || industries[industries.length - 1],
    [industries, industryKey]
  );
  const handleSelectIndustry = (key) => {
    setIndustryKey(key);
    const tpl = industries.find((t) => t.id === key);
    if (tpl && key !== 'generic') {
      setIndustry(tpl.label);
    }
  };

  const addService = () => {
    const clean = newServiceName.trim();
    if (!clean) return;
    if (services.some((s) => s.name.toLowerCase() === clean.toLowerCase())) return;
    setServices((prev) => [...prev, { name: clean, status: newServiceStatus }]);
    setNewServiceName('');
  };

  const addFaq = () => setFaqs((prev) => [...prev, { question: '', answer: '', approved: true }]);
  const addPricing = () => setPricing((prev) => [...prev, { item: '', price: '', approved: true }]);

  const resetAndClose = () => {
    draftLoadedRef.current = false;
    clearTimeout(draftTimerRef.current);
    setStep(1);
    setError('');
    setBusy(false);
    setOptionsError('');
    setName(''); setAgentName(''); setIndustryKey('software'); setIndustry('Software Development & Technology');
    setDescription(''); setTargetCustomers(''); setLogoUrl(''); setCountry('India'); setTimezone('Asia/Kolkata'); setContactConfirmed(false);
    setServices([]); setNewServiceName(''); setNewServiceStatus('confirmed'); setObjectives(''); setFaqs([]); setPricing([]);
    setPreferredLanguage('hinglish'); setTone('warm, polite, professional and consultative'); setVoiceSpeaker('simran_enhi_customer');
    setCallToAction(''); setRecordingDisclosure(''); setPhone(''); setEmail(''); setWebsite(''); setHours(''); setAddress('');
    setTestMessage('');
    setTestReply('');
    setRequestId(crypto.randomUUID());
    onClose?.();
  };

  const buildProfile = () => {
    const cleanServices = [...services, ...(newServiceName.trim() ? [{ name: newServiceName.trim(), status: newServiceStatus }] : [])].filter((item) => item.name);
    const cleanObjectives = objectives.split('\n').map((item) => item.trim()).filter(Boolean);
    const cleanFaqs = faqs.filter((item) => item.question.trim() && item.answer.trim()).map((item) => ({ question: item.question.trim(), answer: item.answer.trim(), approved: item.approved !== false }));
    const cleanPricing = pricing.filter((item) => item.item.trim() && item.price.trim()).map((item) => ({ item: item.item.trim(), price: item.price.trim(), approved: item.approved !== false }));
    return {
      ...(industryKey ? { industryKey } : {}), industry: industry.trim(), description: description.trim(),
      targetCustomers: targetCustomers.trim(), ...(logoUrl.trim() ? { logoUrl: logoUrl.trim() } : {}),
      country: country.trim(), timezone: timezone.trim(), services: cleanServices, objectives: cleanObjectives,
      ...(cleanFaqs.length ? { faqs: cleanFaqs } : {}), ...(cleanPricing.length ? { pricing: cleanPricing } : {}),
      preferredLanguage, tone: tone.trim(), callToAction: callToAction.trim(), recordingDisclosure: recordingDisclosure.trim(),
      voice: { language: preferredLanguage, ...(voiceSpeaker ? { speaker: voiceSpeaker } : {}) },
      ...(website.trim() ? { website: website.trim() } : {}),
      contact: {
        ...(phone.trim() ? { phone: phone.trim() } : {}), ...(email.trim() ? { email: email.trim() } : {}),
        ...(hours.trim() ? { hours: hours.trim() } : {}), ...(address.trim() ? { address: address.trim() } : {}),
        verificationStatus: contactConfirmed ? 'owner_confirmed' : 'unverified'
      }
    };
  };

  const makeDraftPayload = () => ({
    step,
    requestId,
    name: name.trim(),
    agentName: agentName.trim(),
    profile: buildProfile()
  });

  const saveDraft = async () => {
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/companies/onboarding-draft', {
        method: 'PUT', retryOnNetworkError: false, body: JSON.stringify(makeDraftPayload())
      });
      resetAndClose();
    } catch (err) {
      setError(err?.message || 'Could not save your workspace setup.');
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!open || !draftLoadedRef.current || (!name.trim() && step === 1)) return undefined;
    clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      apiFetch('/api/companies/onboarding-draft', {
        method: 'PUT', retryOnNetworkError: false, body: JSON.stringify(makeDraftPayload())
      }).catch(() => {});
    }, 700);
    return () => clearTimeout(draftTimerRef.current);
  }, [open, step, requestId, name, agentName, industryKey, industry, description, targetCustomers, logoUrl, country, timezone,
    services, newServiceName, newServiceStatus, objectives, faqs, pricing, preferredLanguage, tone, voiceSpeaker, callToAction,
    recordingDisclosure, phone, email, website, hours, address, contactConfirmed]);

  const handleTestAssistant = async () => {
    setTestingAssistant(true); setError('');
    try {
      const result = await apiFetch('/api/companies/preview-assistant', {
        method: 'POST', retryOnNetworkError: false,
        body: JSON.stringify({ name: name.trim(), agentName: agentName.trim() || 'AI Assistant', profile: buildProfile(), message: testMessage })
      });
      setTestReply(result.reply || '');
    } catch (err) { setError(err?.message || 'The assistant test could not run.'); }
    finally { setTestingAssistant(false); }
  };

  const handleCreate = async () => {
    if (!name.trim()) {
      setStep(1);
      setError('Company name is required.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const cleanServices = [
        ...services,
        ...(newServiceName.trim() ? [{ name: newServiceName.trim(), status: newServiceStatus }] : [])
      ].filter((s) => s.name);
      const cleanObjectives = objectives.split('\n').map((x) => x.trim()).filter(Boolean);
      const cleanFaqs = faqs.filter((f) => f.question.trim() && f.answer.trim()).map((f) => ({
        question: f.question.trim(),
        answer: f.answer.trim(),
        approved: f.approved !== false
      }));
      const cleanPricing = pricing.filter((p) => p.item.trim() && p.price.trim()).map((p) => ({
        item: p.item.trim(),
        price: p.price.trim(),
        approved: p.approved !== false
      }));
      const profile = {
        ...(industryKey ? { industryKey } : {}),
        ...(industry.trim() ? { industry: industry.trim() } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(targetCustomers.trim() ? { targetCustomers: targetCustomers.trim() } : {}),
        ...(logoUrl.trim() ? { logoUrl: logoUrl.trim() } : {}),
        country: country.trim(),
        timezone: timezone.trim(),
        ...(cleanServices.length ? { services: cleanServices } : {}),
        ...(cleanObjectives.length ? { objectives: cleanObjectives } : {}),
        ...(cleanFaqs.length ? { faqs: cleanFaqs } : {}),
        ...(cleanPricing.length ? { pricing: cleanPricing } : {}),
        preferredLanguage,
        ...(tone.trim() ? { tone: tone.trim() } : {}),
        ...(callToAction.trim() ? { callToAction: callToAction.trim() } : {}),
        ...(recordingDisclosure.trim() ? { recordingDisclosure: recordingDisclosure.trim() } : {}),
        voice: {
          language: preferredLanguage,
          ...(voiceSpeaker ? { speaker: voiceSpeaker } : {})
        },
        ...(website.trim() ? { website: website.trim() } : {}),
        contact: {
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          ...(email.trim() ? { email: email.trim() } : {}),
          ...(hours.trim() ? { hours: hours.trim() } : {}),
          ...(address.trim() ? { address: address.trim() } : {}),
          verificationStatus: contactConfirmed ? 'owner_confirmed' : 'unverified'
        }
      };

      const res = await apiFetch('/api/companies', {
        method: 'POST',
        retryOnNetworkError: false,
        body: JSON.stringify({
          name: name.trim(),
          agentName: agentName.trim(),
          profile,
          requestId
        })
      });
      onCreated?.(res.company);
      resetAndClose();
    } catch (err) {
      setError(err?.message || 'Could not create the company.');
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={resetAndClose}
      title="Add New Company"
      subtitle="Initialize an isolated company workspace, knowledge base, industry qualification fields, campaign templates, and AI script drafts. No calls are started automatically."
      maxWidth="max-w-3xl"
      footer={
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <ShieldCheck className="w-3.5 h-3.5 text-teal-600" />
            Step {step} of {STEPS.length} · Isolated workspace (no auto-dialing)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={saveDraft}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              Save &amp; finish later
            </button>
            {step > 1 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => { setError(''); setStep((s) => s - 1); }}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Back
              </button>
            )}
            {step < 6 ? (
              <button
                type="button"
                disabled={busy || (step === 1 && !name.trim())}
                onClick={() => {
                  if (step === 1 && !name.trim()) {
                    setError('Please enter a company name to continue.');
                    return;
                  }
                  setError('');
                  setStep((s) => s + 1);
                }}
                className="inline-flex items-center gap-1 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold"
              >
                Next <ChevronRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || !name.trim() || !onboarding?.policy?.selfServiceEnabled}
                onClick={handleCreate}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-semibold"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {busy ? 'Initializing company…' : 'Create Workspace'}
              </button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Stepper */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
          {STEPS.map((s) => (
            <button
              key={s.id}
              type="button"
              disabled={s.id > step}
              onClick={() => { if (s.id < step) { setError(''); setStep(s.id); } }}
              className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                step === s.id
                  ? 'border-teal-500 bg-teal-50 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200 font-semibold'
                  : step > s.id
                    ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-300'
                    : 'border-slate-200 dark:border-slate-800 text-slate-500'
              }`}
            >
              <div className="flex items-center gap-1.5">
                {step > s.id ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> : <Building2 className="w-3.5 h-3.5" />}
                <span>{s.id}. {s.title}</span>
              </div>
            </button>
          ))}
        </div>

        {error && <StatusNotice type="error">{error}</StatusNotice>}
        {optionsError && <StatusNotice type="error">{optionsError}</StatusNotice>}
        {onboarding?.policy?.selfServiceEnabled === false && <StatusNotice type="warning">Self-service workspace creation is disabled by the platform owner.</StatusNotice>}

        {step === 1 && (
          <div className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={LABEL_CLS}>Company Name *</label>
                <input autoFocus className={INPUT_CLS} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. CarePlus Diagnostics, Nova Academy" />
              </div>
              <div>
                <label className={LABEL_CLS}>AI Voice Agent Name</label>
                <input className={INPUT_CLS} value={agentName} maxLength={40} onChange={(e) => setAgentName(e.target.value)} placeholder="e.g. Riya, Anika, Kabir" />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={LABEL_CLS}>Industry Template</label>
                <select className={INPUT_CLS} value={industryKey} onChange={(e) => handleSelectIndustry(e.target.value)}>
                  {industries.map((ind) => (
                    <option key={ind.id} value={ind.id}>{ind.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={LABEL_CLS}>Industry Name (editable for any sector)</label>
                <input className={INPUT_CLS} value={industry} maxLength={120} onChange={(e) => setIndustry(e.target.value)} placeholder="e.g. Dental Clinic, Logistics, EdTech" />
              </div>
            </div>

            <div>
              <label className={LABEL_CLS}>Business Description</label>
              <textarea className={INPUT_CLS} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Briefly describe what this company does and how it helps customers." />
            </div>

            <div>
              <label className={LABEL_CLS}>Target Customers</label>
              <input className={INPUT_CLS} value={targetCustomers} onChange={(e) => setTargetCustomers(e.target.value)} placeholder="e.g. Small & mid-sized businesses, families, students, B2B buyers" />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div><label className={LABEL_CLS}>Logo URL (HTTPS)</label><input className={INPUT_CLS} type="url" value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} placeholder="https://company.example/logo.png" /></div>
              <div><label className={LABEL_CLS}>Website</label><input className={INPUT_CLS} type="url" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://company.example" /></div>
              <div><label className={LABEL_CLS}>Country</label><input className={INPUT_CLS} value={country} onChange={(e) => setCountry(e.target.value)} placeholder="India" /></div>
              <div><label className={LABEL_CLS}>Timezone (IANA)</label><input className={INPUT_CLS} value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="Asia/Kolkata" /></div>
              <div><label className={LABEL_CLS}>Business contact phone</label><input className={INPUT_CLS} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91…" /></div>
              <div><label className={LABEL_CLS}>Business contact email</label><input className={INPUT_CLS} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="contact@company.com" /></div>
              <div><label className={LABEL_CLS}>Business hours</label><input className={INPUT_CLS} value={hours} onChange={(e) => setHours(e.target.value)} placeholder="Mon–Sat, 10am–7pm" /></div>
              <div><label className={LABEL_CLS}>Office or service address</label><input className={INPUT_CLS} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Business address" /></div>
            </div>
            <label className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-300">
              <input type="checkbox" checked={contactConfirmed} onChange={(e) => setContactConfirmed(e.target.checked)} className="mt-0.5" />
              <span>I confirm the business contact details are accurate. Without this confirmation, the assistant will not share them during calls.</span>
            </label>

            {selectedTemplate?.qualificationFields?.length > 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-2">
                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                  Auto-initialized for {selectedTemplate.label} (editable anytime):
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selectedTemplate.qualificationFields.map((f) => (
                    <StatusPill key={f.key} tone="teal">{f.label}</StatusPill>
                  ))}
                </div>
                {selectedTemplate.campaignTemplates?.length > 0 && (
                  <div className="text-[11px] text-slate-500">
                    Campaign templates: {selectedTemplate.campaignTemplates.map((c) => c.name).join(' · ')}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div className="space-y-2">
              <label className={LABEL_CLS}>Products & Services (only Confirmed items are spoken on calls)</label>
              <div className="flex gap-2">
                <input
                  className={INPUT_CLS}
                  value={newServiceName}
                  onChange={(e) => setNewServiceName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addService(); } }}
                  placeholder="Add a product or service name"
                />
                <select className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs" value={newServiceStatus} onChange={(e) => setNewServiceStatus(e.target.value)}>
                  <option value="confirmed">Confirmed</option>
                  <option value="proposed">Proposed (draft)</option>
                </select>
                <button type="button" onClick={addService} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold shrink-0">
                  <Plus className="w-3.5 h-3.5" /> Add
                </button>
              </div>
              {services.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {services.map((s, idx) => (
                    <span key={`${s.name}-${idx}`} className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                      s.status === 'confirmed'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/30 dark:border-emerald-900 dark:text-emerald-200'
                        : 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/30 dark:border-amber-900 dark:text-amber-200'
                    }`}>
                      {s.name}
                      <button
                        type="button"
                        onClick={() => setServices((prev) => prev.map((it, i) => (i === idx ? { ...it, status: it.status === 'confirmed' ? 'proposed' : 'confirmed' } : it)))}
                        className="underline text-[10px]"
                      >
                        ({s.status})
                      </button>
                      <button type="button" onClick={() => setServices((prev) => prev.filter((_, i) => i !== idx))} className="text-slate-400 hover:text-rose-600">×</button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className={LABEL_CLS}>Business & Campaign Objectives (one per line)</label>
              <textarea className={INPUT_CLS} rows={2} value={objectives} onChange={(e) => setObjectives(e.target.value)} placeholder={`e.g. Understand caller needs and schedule a ${selectedTemplate?.consultationLabel || 'consultation'}.`} />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className={LABEL_CLS}>Frequently Asked Questions (Optional)</label>
                <button type="button" onClick={addFaq} className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-600 hover:text-teal-700"><Plus className="w-3 h-3" /> Add FAQ</button>
              </div>
              {faqs.map((faq, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-start p-2.5 rounded-xl border border-slate-200 dark:border-slate-800">
                  <input className={INPUT_CLS} value={faq.question} onChange={(e) => setFaqs((p) => p.map((x, i) => (i === idx ? { ...x, question: e.target.value } : x)))} placeholder="Customer question" />
                  <div className="flex gap-1.5">
                    <input className={INPUT_CLS} value={faq.answer} onChange={(e) => setFaqs((p) => p.map((x, i) => (i === idx ? { ...x, answer: e.target.value } : x)))} placeholder="Approved answer" />
                    <button type="button" onClick={() => setFaqs((p) => p.filter((_, i) => i !== idx))} className="p-2 text-slate-400 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className={LABEL_CLS}>Approved Pricing (Optional — leave empty if pricing is discussed only on callbacks)</label>
                <button type="button" onClick={addPricing} className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-600 hover:text-teal-700"><Plus className="w-3 h-3" /> Add Price</button>
              </div>
              {pricing.map((pr, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-start p-2.5 rounded-xl border border-slate-200 dark:border-slate-800">
                  <input className={INPUT_CLS} value={pr.item} onChange={(e) => setPricing((p) => p.map((x, i) => (i === idx ? { ...x, item: e.target.value } : x)))} placeholder="Service / plan name" />
                  <div className="flex gap-1.5">
                    <input className={INPUT_CLS} value={pr.price} onChange={(e) => setPricing((p) => p.map((x, i) => (i === idx ? { ...x, price: e.target.value } : x)))} placeholder="Exact approved price" />
                    <button type="button" onClick={() => setPricing((p) => p.filter((_, i) => i !== idx))} className="p-2 text-slate-400 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={LABEL_CLS}>Preferred Language</label>
                <select className={INPUT_CLS} value={preferredLanguage} onChange={(e) => setPreferredLanguage(e.target.value)}>
                  <option value="hinglish">Hinglish (Hindi + English)</option>
                  <option value="hi-IN">Hindi</option>
                  <option value="en-IN">Indian English</option>
                </select>
              </div>
              <div>
                <label className={LABEL_CLS}>AI Voice Persona</label>
                <select className={INPUT_CLS} value={voiceSpeaker} onChange={(e) => setVoiceSpeaker(e.target.value)}>
                  <option value="simran_enhi_customer">Simran (Hinglish Warm)</option>
                  <option value="simran_hi_conversation">Simran (Hindi Conversational)</option>
                  <option value="ritu_hi_sales">Ritu (Hindi Sales)</option>
                  <option value="kavya_hi_conversational">Kavya (Hindi Natural)</option>
                  <option value="simran_en_conversation">Simran (Indian English)</option>
                </select>
              </div>
              <div>
                <label className={LABEL_CLS}>Conversation Tone</label>
                <input className={INPUT_CLS} value={tone} onChange={(e) => setTone(e.target.value)} placeholder="warm, consultative" />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={LABEL_CLS}>Primary Call-to-Action</label>
                <input className={INPUT_CLS} value={callToAction} onChange={(e) => setCallToAction(e.target.value)} placeholder={`e.g. schedule a ${selectedTemplate?.consultationLabel || 'consultation'}`} />
              </div>
              <div>
                <label className={LABEL_CLS}>Recording Disclosure (optional)</label>
                <input className={INPUT_CLS} value={recordingDisclosure} onChange={(e) => setRecordingDisclosure(e.target.value)} placeholder="This call may be recorded for quality purposes." />
              </div>
            </div>

          </div>
        )}

        {step === 4 && (
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/50">
              <div><div className="text-sm font-semibold text-slate-900 dark:text-white">Calling provider</div>
                <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{onboarding?.provider?.reason || 'Provider readiness is checked by the server.'}</p></div>
              <StatusPill tone={onboarding?.provider?.status === 'verified' ? 'emerald' : 'amber'}>{onboarding?.provider?.status?.replaceAll('_', ' ') || 'Checking'}</StatusPill>
            </div>
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              A workspace can be created before calling is configured. Connect this customer account’s Sarvam deployment and select a number reported by that deployment in Workspace Admin → Integrations before live calls. Creating a workspace never changes another account’s provider route.
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Provider readiness</div><div className="mt-1 text-xs font-semibold text-slate-800 dark:text-slate-200">{onboarding?.provider?.outboundReady ? 'Verified for outbound operations' : 'Not ready for production calls'}</div></div>
              <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Dedicated routing</div><div className="mt-1 text-xs font-semibold text-slate-800 dark:text-slate-200">{onboarding?.provider?.dedicatedRoutingAvailable ? 'Available' : 'Not configured'}</div></div>
            </div>
            <StatusNotice type="info">You can create and configure the workspace before calling infrastructure is ready.</StatusNotice>
          </div>
        )}

        {step === 5 && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"><div className="text-[10px] text-slate-500">Company</div><div className="text-sm font-semibold">{name || 'Unnamed company'}</div><div className="text-[10px] text-slate-500">{industry || 'Industry not set'} · {country} · {timezone}</div></div>
              <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"><div className="text-[10px] text-slate-500">Agent draft</div><div className="text-sm font-semibold">{agentName || 'AI Assistant'}</div><div className="text-[10px] text-slate-500">{preferredLanguage} · {voiceSpeaker} · {tone}</div></div>
              <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"><div className="text-[10px] text-slate-500">Contact status</div><div className="text-sm font-semibold">{contactConfirmed ? 'Owner confirmed' : 'Not approved for the assistant to share'}</div><div className="text-[10px] text-slate-500">Script starts as a reviewable draft; production publication requires authorization.</div></div>
            </div>
            <label className={LABEL_CLS}>Ask the draft assistant a question</label>
            <div className="flex flex-col gap-2 sm:flex-row"><input className={INPUT_CLS} value={testMessage} onChange={(e) => setTestMessage(e.target.value)} maxLength={1200} placeholder="Enter a real question to test the draft" /><button type="button" disabled={testingAssistant || !name.trim() || !testMessage.trim()} onClick={handleTestAssistant} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900"><Sparkles className="h-3.5 w-3.5" />{testingAssistant ? 'Testing…' : 'Test Assistant'}</button></div>
            {testReply && <div className="rounded-xl border border-teal-200 bg-teal-50 p-3 text-xs leading-relaxed text-teal-950 dark:border-teal-900 dark:bg-teal-950/30 dark:text-teal-100"><strong>Draft response:</strong><p className="mt-1">{testReply}</p><p className="mt-2 text-[10px] opacity-70">Text-only provider test. No phone call was placed.</p></div>}
          </div>
        )}

        {step === 6 && (
          <div className="space-y-3">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/50">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Ready to create {name || 'your workspace'}?</h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">This creates an empty, isolated CRM and a company-specific AI agent and script draft. No contacts are copied, no calls are queued, and no phone routing changes.</p>
              <div className="mt-3 flex flex-wrap gap-1.5"><StatusPill tone="teal">Owner: your account</StatusPill><StatusPill tone="emerald">Available after creation</StatusPill></div>
            </div>
            <StatusNotice type="info">Create Workspace does not initiate live calls. Production calling still depends on verified database, provider, number, script approval, and consent checks.</StatusNotice>
          </div>
        )}
      </div>
    </Modal>
  );
}
