import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, ExternalLink, Save, UserPlus } from 'lucide-react';
import { FriendlyErrorNotice, Modal } from '../../components/UI.jsx';
import { apiFetch } from '../../lib/api.js';
import { normalizeOutboundInputPhone } from '../../lib/outboundForm.js';
import { humanizeError } from '../../lib/friendlyErrors.js';
import { QualificationFieldsForm, LegacyPropertyDetails } from '../../components/QualificationFields.jsx';

const COUNTRY_CODES = [
  { code: '+91', label: 'IN +91' },
  { code: '+971', label: 'UAE +971' },
  { code: '+1', label: 'US +1' },
  { code: '+44', label: 'UK +44' },
  { code: '+65', label: 'SG +65' }
];

const LEAD_SOURCES = [
  { value: 'manual', label: 'Manual Entry' },
  { value: 'website', label: 'Website Enquiry' },
  { value: 'walk_in', label: 'Walk-in / Appointment' },
  { value: 'referral', label: 'Customer Referral' },
  { value: 'meta_ads', label: 'Facebook / Instagram Ads' },
  { value: 'google_ads', label: 'Google Ads' },
  { value: 'listing_portal', label: 'Listing / Directory Portal' },
  { value: 'whatsapp', label: 'WhatsApp Enquiry' }
];

function splitPhone(raw = '') {
  const s = String(raw || '').trim();
  for (const c of COUNTRY_CODES) {
    if (s.startsWith(c.code)) return { countryCode: c.code, local: s.slice(c.code.length).trim() };
  }
  const d = s.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) return { countryCode: '+91', local: d.slice(2) };
  return { countryCode: '+91', local: s.replace(/^\+91\s*/, '') };
}

function makeEmptyForm(defaultService = '') {
  return {
    name: '',
    countryCode: '+91',
    phone: '',
    email: '',
    businessName: '',
    businessType: '',
    website: '',
    city: '',
    serviceInterests: defaultService ? [defaultService] : [],
    leadSource: 'manual',
    qualification: {},
    assignedAgent: 'Unassigned',
    consentStatus: 'not_recorded',
    consentBasis: 'pending_verification',
    whatsappConsent: false,
    initialNote: ''
  };
}

export default function LeadAddEditModal({
  open = false,
  editLead = null,
  defaultService = '',
  company = null,
  executives = [],
  onClose,
  onSaved,
  onOpenExisting
}) {
  const isEdit = Boolean(editLead?.leadId);
  const [form, setForm] = useState(() => makeEmptyForm(defaultService));
  const [showOptional, setShowOptional] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fieldError, setFieldError] = useState('');
  const [duplicateInfo, setDuplicateInfo] = useState(null);
  const [errorObj, setErrorObj] = useState(null);
  const [serviceSearch, setServiceSearch] = useState('');
  const serviceCatalog = [...(company?.profile?.services || []), ...(company?.profile?.products || [])]
    .map((item) => typeof item === 'string' ? { name: item, status: 'proposed' } : item)
    .filter((item) => item?.status === 'confirmed' && String(item.name || '').trim());
  const filteredServices = serviceCatalog.filter((item) => String(item.name).toLowerCase().includes(serviceSearch.trim().toLowerCase()));

  useEffect(() => {
    if (!open) return;
    setFieldError('');
    setDuplicateInfo(null);
    setErrorObj(null);
    if (editLead) {
      const split = splitPhone(editLead.phone || '');
      setForm({
        name: editLead.name || '',
        countryCode: split.countryCode,
        phone: split.local,
        email: editLead.email || '',
        businessName: editLead.businessName || '',
        businessType: editLead.businessType || '',
        website: editLead.website || '',
        city: editLead.city || '',
        serviceInterests: Array.isArray(editLead.serviceInterests) ? [...editLead.serviceInterests] : [],
        leadSource: editLead.leadSource || 'manual',
        qualification: { ...(editLead.qualification || {}) },
        assignedAgent: editLead.assignedAgent || 'Unassigned',
        consentStatus: editLead.effectiveDoNotCall || editLead.doNotCall ? 'do_not_contact' : (editLead.outboundConsentOnFile ? 'documented' : 'not_recorded'),
        consentBasis: editLead.consentBasis || 'pending_verification',
        whatsappConsent: Boolean(editLead.whatsappConsent),
        initialNote: ''
      });
      setShowOptional(true);
    } else {
      setForm(makeEmptyForm(defaultService));
      setShowOptional(false);
    }
  }, [open, editLead, defaultService]);

  const phoneCheck = normalizeOutboundInputPhone(form.phone, form.countryCode);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFieldError('');
    setDuplicateInfo(null);
    setErrorObj(null);

    if (!form.name.trim()) {
      setFieldError('Customer name is required.');
      return;
    }
    if (!isEdit && !phoneCheck.valid) {
      setFieldError(phoneCheck.error || 'Enter a valid mobile number.');
      return;
    }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      setFieldError('Please enter a valid email address.');
      return;
    }
    if (form.website.trim() && !/^https?:\/\/[^\s]+$/i.test(form.website.trim())) {
      setFieldError('Website must start with http:// or https://.');
      return;
    }
    if (form.consentStatus === 'documented' && !form.consentBasis.trim()) {
      setFieldError('Add the source or evidence for the documented call permission.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        email: form.email.trim(),
        businessName: form.businessName.trim(),
        businessType: form.businessType.trim(),
        website: form.website.trim(),
        city: form.city.trim(),
        serviceInterests: [...new Set(form.serviceInterests.map((value) => value.trim()).filter(Boolean))],
        leadSource: form.leadSource || 'manual',
        qualification: Object.fromEntries(
          Object.entries(form.qualification || {})
            .map(([k, v]) => [k, v == null ? '' : String(v).trim()])
            .filter(([, v]) => v !== '')
        ),
        assignedAgent: form.assignedAgent || 'Unassigned',
        doNotCall: form.consentStatus === 'do_not_contact' || Boolean(isEdit && (editLead.doNotCall || editLead.effectiveDoNotCall)),
        consentBasis: form.consentStatus === 'documented'
          ? form.consentBasis.trim()
          : form.consentStatus === 'do_not_contact'
            ? 'customer_opted_out'
            : (isEdit ? editLead.consentBasis || 'pending_verification' : 'pending_verification'),
        whatsappConsent: Boolean(form.whatsappConsent)
      };

      if (isEdit) {
        // Keep phone untouched if masked for sales executive
        if (form.phone && !form.phone.includes('*') && phoneCheck.valid) {
          payload.phone = phoneCheck.e164;
        }
        const res = await apiFetch(`/api/leads/${editLead.leadId}`, {
          method: 'PATCH',
          body: JSON.stringify({ ...payload, markVerified: true })
        });
        onSaved?.(res.lead, 'updated');
        onClose?.();
      } else {
        const res = await apiFetch('/api/leads', {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            phone: phoneCheck.e164,
            classification: 'WARM',
            followUpStatus: 'none',
            preventDuplicate: true,
            ...(form.initialNote.trim() ? { initialNote: form.initialNote.trim() } : {})
          })
        });
        onSaved?.(res.lead, 'created');
        onClose?.();
      }
    } catch (err) {
      if (err?.code === 'DUPLICATE_CUSTOMER' || err?.status === 409) {
        setDuplicateInfo(err?.payload?.existingLead || { name: 'Existing customer', phone: phoneCheck.e164 });
      } else {
        setErrorObj(humanizeError(err));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEdit ? `Edit Customer: ${editLead?.name || ''}` : 'Add Customer'}
      subtitle={isEdit ? 'Update verified customer details and requirements.' : 'Save an eligible customer quickly — no immediate phone call is required.'}
      maxWidth="max-w-2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        {errorObj && <FriendlyErrorNotice error={errorObj} onDismiss={() => setErrorObj(null)} />}

        {duplicateInfo && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="text-amber-900 dark:text-amber-200">
              <strong>Customer already exists:</strong> {duplicateInfo.name} ({duplicateInfo.phone}) is already in your directory.
            </div>
            {duplicateInfo.leadId && onOpenExisting && (
              <button
                type="button"
                onClick={() => {
                  onClose?.();
                  onOpenExisting(duplicateInfo.leadId);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white px-3 py-1.5 font-semibold"
              >
                Open Existing Profile
                <ExternalLink className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        {fieldError && <p className="text-rose-600 font-semibold">{fieldError}</p>}

        {/* Basic Fields */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <label className="block space-y-1">
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              Customer Name <span className="text-rose-500">*</span>
            </span>
            <input
              type="text"
              required
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="e.g., Rajesh Sharma"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs focus:border-teal-500 focus:outline-none"
            />
          </label>

          <div className="space-y-1">
            <label htmlFor="lead-modal-phone" className="block font-semibold text-slate-700 dark:text-slate-200">
              Mobile Number <span className="text-rose-500">*</span>
            </label>
            <div className="flex rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 overflow-hidden focus-within:border-teal-500">
              <select
                aria-label="Country code"
                value={form.countryCode}
                disabled={isEdit && form.phone.includes('*')}
                onChange={(e) => setForm((f) => ({ ...f, countryCode: e.target.value }))}
                className="bg-slate-50 dark:bg-slate-900 border-r border-slate-200 dark:border-slate-700 px-2 py-2 text-xs font-semibold"
              >
                {COUNTRY_CODES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
              </select>
              <input
                id="lead-modal-phone"
                type="tel"
                value={form.phone}
                disabled={isEdit && form.phone.includes('*')}
                onChange={(e) => { setForm((f) => ({ ...f, phone: e.target.value })); setDuplicateInfo(null); }}
                placeholder="98XXXXXXXX"
                className="flex-1 min-w-0 px-3 py-2 bg-transparent font-mono text-xs focus:outline-none"
              />
            </div>
            {!isEdit && form.phone.trim() && phoneCheck.valid && (
              <p className="text-[10px] text-emerald-700 dark:text-emerald-400 font-mono">Normalized: {phoneCheck.e164}</p>
            )}
          </div>

          <label className="block space-y-1">
            <span className="font-semibold text-slate-700 dark:text-slate-200">Email Address (Optional)</span>
            <input
              type="email"
              value={form.email}
              onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
              placeholder="name@example.com"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-semibold text-slate-700 dark:text-slate-200">Business Name (Optional)</span>
            <input
              type="text"
              value={form.businessName}
              onChange={(e) => setForm((f) => ({ ...f, businessName: e.target.value }))}
              placeholder="Company or organization"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-semibold text-slate-700 dark:text-slate-200">Business Type (Optional)</span>
            <input
              type="text"
              value={form.businessType}
              onChange={(e) => setForm((f) => ({ ...f, businessType: e.target.value }))}
              placeholder="Industry or business category"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-semibold text-slate-700 dark:text-slate-200">City / Location (Optional)</span>
            <input type="text" value={form.city} onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))} placeholder="City" className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
          </label>

          <label className="block space-y-1">
            <span className="font-semibold text-slate-700 dark:text-slate-200">Website (Optional)</span>
            <input type="url" value={form.website} onChange={(e) => setForm((f) => ({ ...f, website: e.target.value }))} placeholder="https://example.com" className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
          </label>

          <label className="block space-y-1">
            <span className="font-semibold text-slate-700 dark:text-slate-200">Lead Source (Optional)</span>
            <select
              value={form.leadSource}
              onChange={(e) => setForm((f) => ({ ...f, leadSource: e.target.value }))}
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              {LEAD_SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
        </div>

        <div className="space-y-2 rounded-xl border border-slate-200 dark:border-slate-800 p-3">
          <div className="flex items-center justify-between gap-3">
            <span className="font-semibold text-slate-700 dark:text-slate-200">Interested Services</span>
            <span className="text-[10px] text-slate-500">Company approved catalog</span>
          </div>
          <input type="search" value={serviceSearch} onChange={(e) => setServiceSearch(e.target.value)} placeholder="Search services" aria-label="Search approved services" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
          {serviceCatalog.length ? (
            <div className="max-h-36 overflow-y-auto space-y-1">
              {filteredServices.map((service) => {
                const checked = form.serviceInterests.includes(service.name);
                return <label key={service.name} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/70"><input type="checkbox" checked={checked} onChange={(e) => setForm((f) => ({ ...f, serviceInterests: e.target.checked ? [...new Set([...f.serviceInterests, service.name])] : f.serviceInterests.filter((name) => name !== service.name) }))} /><span>{service.name}</span></label>;
              })}
              {!filteredServices.length && <p className="px-2 py-1 text-[11px] text-slate-500">No services match that search.</p>}
            </div>
          ) : <p className="text-[11px] text-slate-500">No approved services are configured for {company?.name || 'this company'} yet.</p>}
          {form.serviceInterests.filter((name) => !serviceCatalog.some((service) => service.name === name)).map((name) => <div key={name} className="flex items-center justify-between gap-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 px-2 py-1 text-[10px] text-amber-800 dark:text-amber-300"><span>Previously saved: {name}</span><button type="button" onClick={() => setForm((f) => ({ ...f, serviceInterests: f.serviceInterests.filter((item) => item !== name) }))} className="font-semibold underline">Remove</button></div>)}
        </div>

        {/* Optional details toggle */}
        <button
          type="button"
          onClick={() => setShowOptional((v) => !v)}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline"
        >
          {showOptional ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          {showOptional ? 'Hide Additional Details' : 'Add Qualification Details, Executive & Notes (Optional)'}
        </button>

        {showOptional && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="sm:col-span-2 space-y-3">
              <QualificationFieldsForm
                company={company}
                values={form.qualification}
                onChange={(q) => setForm((f) => ({ ...f, qualification: q }))}
              />
              {isEdit && <LegacyPropertyDetails record={editLead} />}
            </div>
            <label className="block space-y-1">
              <span className="font-semibold text-slate-700 dark:text-slate-200">Assigned Executive</span>
              <select
                value={form.assignedAgent}
                onChange={(e) => setForm((f) => ({ ...f, assignedAgent: e.target.value }))}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="Unassigned">Unassigned</option>
                {executives.map((ex) => (
                  <option key={ex.userId || ex.name} value={ex.name}>{ex.name}</option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-slate-700 dark:text-slate-200">Contact Eligibility / Call Consent</span>
              <select value={form.consentStatus} disabled={isEdit && Boolean(editLead.doNotCall || editLead.effectiveDoNotCall)} onChange={(e) => setForm((f) => ({ ...f, consentStatus: e.target.value }))} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs">
                <option value="not_recorded">No documented call permission</option>
                <option value="documented">Call permission documented</option>
                <option value="do_not_contact">Do not contact</option>
              </select>
              {form.consentStatus === 'documented' && <input required type="text" value={form.consentBasis === 'pending_verification' ? '' : form.consentBasis} onChange={(e) => setForm((f) => ({ ...f, consentBasis: e.target.value }))} placeholder="Record where and when permission was given" className="mt-1 w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />}
            </label>
            <label className="flex items-start gap-2 sm:col-span-2">
              <input type="checkbox" checked={form.whatsappConsent} onChange={(e) => setForm((f) => ({ ...f, whatsappConsent: e.target.checked }))} />
              <span><strong>WhatsApp permission recorded</strong><span className="block text-[10px] text-slate-500">Leave unchecked unless the customer explicitly granted it.</span></span>
            </label>
            {!isEdit && (
              <label className="block space-y-1 sm:col-span-2">
                <span className="font-semibold text-slate-700 dark:text-slate-200">Initial Notes</span>
                <textarea
                  rows={2}
                  value={form.initialNote}
                  onChange={(e) => setForm((f) => ({ ...f, initialNote: e.target.value }))}
                  placeholder="Any helpful context about this enquiry…"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </label>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white px-5 py-2 font-semibold shadow-xs"
          >
            {isEdit ? <Save className="w-3.5 h-3.5" /> : <UserPlus className="w-3.5 h-3.5" />}
            {saving ? 'Saving…' : isEdit ? 'Save Changes' : 'Add Customer'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
