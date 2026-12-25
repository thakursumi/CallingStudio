import { Router } from 'express';
import { requireAuth, validateZod } from '../middleware/auth.js';
import { createAppointmentSchema, updateAppointmentSchema } from '../validation/schemas.js';
import { assessAppointmentDate } from '../utils/dateResolution.js';
import { maskPhoneForRole } from '../utils/phone.js';

export function createAppointmentsRouter({ config, store, registry }) {
  const router = Router();
  const auth = requireAuth(config, store);
  const isExactDate = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  const isExactLocalTime = (value) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value || ''));
  const isValidTimezone = (value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value }).format();
      return true;
    } catch {
      return false;
    }
  };

  router.get('/', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const settings = await store.getSettings().catch(() => null);
    const defaultTimezone = registry?.getRecord(req.companyId)?.profile?.timezone || settings?.callingHours?.timezone || 'Asia/Kolkata';
    const filters = {};
    if (req.query.customerId) filters.customerId = String(req.query.customerId).trim();
    if (req.query.leadId) filters.leadId = String(req.query.leadId).trim();
    if (req.query.status) filters.status = String(req.query.status).trim();
    if (req.query.sourceCallId) filters.sourceCallId = String(req.query.sourceCallId).trim();
    const raw = await store.listAppointments(filters);
    const appointments = raw.map((appt) => {
      const assessment = assessAppointmentDate({
        requestedTime: appt.requestedTime,
        referenceDateIso: appt.createdAt || '',
        confirmedDateIso: appt.confirmedDateIso || '',
        confirmedTimeSlot: appt.confirmedTimeSlot || appt.confirmedTime || '',
        timezone: appt.timezone || defaultTimezone
      });
      return {
        ...appt,
        timezone: appt.timezone || defaultTimezone,
        leadPhone: maskPhoneForRole(appt.leadPhone, role),
        resolvedDateIso: appt.resolvedDateIso || assessment.resolvedDateIso,
        dateNeedsConfirmation: appt.status === 'confirmed' ? false : (appt.dateNeedsConfirmation ?? assessment.dateNeedsConfirmation),
        ambiguityReason: appt.status === 'confirmed' ? '' : assessment.ambiguityReason,
        displaySummary: appt.status === 'confirmed'
          ? (appt.confirmedTime || `${appt.confirmedDateIso || appt.resolvedDateIso} · ${appt.confirmedTimeSlot || ''}`.trim())
          : assessment.displaySummary,
        notificationSent: Boolean(appt.notificationSent)
      };
    });
    res.json({ appointments });
  });

  router.post('/', auth, validateZod(createAppointmentSchema), async (req, res) => {
    const payload = { ...req.validated, isSample: false };
    if (!String(req.body?.timezone || '').trim()) {
      const settings = await store.getSettings().catch(() => null);
      payload.timezone = registry?.getRecord(req.companyId)?.profile?.timezone || settings?.callingHours?.timezone || 'Asia/Kolkata';
    }
    if (!isValidTimezone(payload.timezone)) return res.status(400).json({ error: 'Enter a valid IANA timezone such as Asia/Kolkata.' });
    if (payload.status === 'confirmed') {
      const hasDate = isExactDate(payload.confirmedDateIso);
      const hasSlot = isExactLocalTime(payload.confirmedTimeSlot);
      if (!hasDate || !hasSlot) {
        return res.status(400).json({ error: 'Choose an exact calendar date and local time before confirming this appointment.' });
      }
      payload.confirmedTime = `${payload.confirmedDateIso}T${payload.confirmedTimeSlot}`;
      payload.confirmedBy = req.user?.name || req.user?.email || 'Manager';
      payload.confirmedAt = new Date().toISOString();
    }
    const appt = await store.createAppointment(payload);
    res.status(201).json({ appointment: appt });
  });

  router.patch('/:id', auth, validateZod(updateAppointmentSchema), async (req, res) => {
    const existing = await store.getAppointment(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Appointment not found.' });

    const patch = { ...req.validated };
    if (patch.timezone && !isValidTimezone(patch.timezone)) return res.status(400).json({ error: 'Enter a valid IANA timezone such as Asia/Kolkata.' });
    if (patch.status === 'confirmed') {
      const exactDate = patch.confirmedDateIso || existing.confirmedDateIso || '';
      const exactTime = patch.confirmedTimeSlot || existing.confirmedTimeSlot || '';
      if (!isExactDate(exactDate) || !isExactLocalTime(exactTime)) {
        return res.status(400).json({
          error: 'Confirming an appointment requires an exact calendar date and local time. Relative phrases such as "Sunday" or "tomorrow" need confirmation first.'
        });
      }
      patch.confirmedDateIso = exactDate;
      patch.confirmedTimeSlot = exactTime;
      patch.confirmedTime = `${exactDate}T${exactTime}`;
      patch.confirmedBy = req.user?.name || req.user?.email || 'Coordinator';
      patch.confirmedAt = new Date().toISOString();
      patch.notificationSent = false;
    }

    const appt = await store.updateAppointment(req.params.id, patch);
    return res.json({ appointment: appt });
  });

  return router;
}

