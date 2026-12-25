import { randomUUID } from 'node:crypto';
import { formatIstDateTime, normalizeUtcIsoTimestamp, toIstDateKey } from '../utils/dateResolution.js';
import { normalizePhoneNumber } from '../utils/phone.js';
import { sanitizeSpreadsheetCell } from './callExport.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export const FOLLOWUP_STATUS_META = {
  pending: { id: 'pending', label: 'Pending' },
  scheduled: { id: 'scheduled', label: 'Scheduled' },
  in_progress: { id: 'in_progress', label: 'In Progress' },
  completed: { id: 'completed', label: 'Completed' },
  cancelled: { id: 'cancelled', label: 'Cancelled' }
};

export const FOLLOWUP_TYPE_META = {
  customer_callback: { id: 'customer_callback', label: 'Customer Callback' },
  senior_executive_callback: { id: 'senior_executive_callback', label: 'Senior Executive Callback' },
  pricing_discussion: { id: 'pricing_discussion', label: 'Pricing Discussion' },
  property_information: { id: 'property_information', label: 'Information Request' },
  site_visit_confirmation: { id: 'site_visit_confirmation', label: 'Appointment Confirmation' },
  site_visit_followup: { id: 'site_visit_followup', label: 'Appointment Follow-up' },
  customer_objection: { id: 'customer_objection', label: 'Customer Objection' },
  missed_call_followup: { id: 'missed_call_followup', label: 'Missed Call Follow-up' },
  general_followup: { id: 'general_followup', label: 'General Follow-up' }
};

export const FOLLOWUP_PRIORITY_META = {
  high: { id: 'high', label: 'High' },
  normal: { id: 'normal', label: 'Normal' },
  low: { id: 'low', label: 'Low' }
};

export const FOLLOWUP_SOURCE_META = {
  ai_generated: { id: 'ai_generated', label: 'AI-generated' },
  manual: { id: 'manual', label: 'Manually Scheduled' },
  human_transfer: { id: 'human_transfer', label: 'Human Transfer' },
  imported: { id: 'imported', label: 'Imported Task' },
  campaign: { id: 'campaign', label: 'Campaign' }
};

export const FOLLOWUP_METHOD_META = {
  human_executive_callback: { id: 'human_executive_callback', label: 'Human Executive Callback' },
  ai_callback: { id: 'ai_callback', label: 'AI Callback' }
};

export const COMPLETION_OUTCOME_META = {
  customer_contacted: 'Customer contacted',
  information_provided: 'Information provided',
  senior_executive_connected: 'Senior executive connected',
  site_visit_scheduled: 'Appointment scheduled',
  customer_declined: 'Customer declined',
  no_longer_required: 'Follow-up no longer required'
};

export const REMINDER_OFFSET_MS = {
  none: null,
  at_time: 0,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '1d': 24 * 60 * 60_000
};

const WEEKDAY_INDEX = {
  sunday: 0, sun: 0, ravivar: 0, itwaar: 0,
  monday: 1, mon: 1, somvar: 1, somwaar: 1,
  tuesday: 2, tue: 2, tues: 2, mangalvar: 2, mangalwaar: 2,
  wednesday: 3, wed: 3, budhvar: 3, budhwaar: 3,
  thursday: 4, thu: 4, thurs: 4, guruvar: 4, brihaspativar: 4,
  friday: 5, fri: 5, shukravar: 5, shukrawaar: 5,
  saturday: 6, sat: 6, shanivar: 6, shaniwaar: 6
};

const MONTH_NAMES_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function canonicalPhoneKey(phone = '') {
  const norm = normalizePhoneNumber(phone);
  if (norm) return norm;
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  return digits.length >= 10 ? `+${digits}` : '';
}

/**
 * Converts an IST YYYY-MM-DD + HH:mm pair into canonical UTC ISO string.
 */
export function istDateTimeToUtcIso(dateIso = '', timeHHmm = '') {
  const dMatch = String(dateIso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tMatch = String(timeHHmm || '').trim().match(/^(\d{2}):(\d{2})$/);
  if (!dMatch || !tMatch) return '';
  const [, y, m, d] = dMatch;
  const [, hh, mm] = tMatch;
  const dt = new Date(`${y}-${m}-${d}T${hh}:${mm}:00+05:30`);
  return Number.isNaN(dt.getTime()) ? '' : dt.toISOString();
}

export function formatTime12h(timeHHmm = '') {
  const m = String(timeHHmm || '').trim().match(/^(\d{2}):(\d{2})$/);
  if (!m) return '';
  const h24 = Number(m[1]);
  const mins = m[2];
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${mins} ${period}`;
}

export function formatShortIstDate(dateIso = '') {
  const m = String(dateIso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const day = Number(m[3]);
  const mon = MONTH_NAMES_SHORT[Number(m[2]) - 1] || m[2];
  return `${day} ${mon}`;
}

function addDaysToDateKey(dateKey, days) {
  const dt = new Date(`${dateKey}T12:00:00+05:30`);
  if (Number.isNaN(dt.getTime())) return '';
  const shifted = new Date(dt.getTime() + days * 86_400_000);
  return toIstDateKey(shifted);
}

function daysDiffDateKeys(fromKey, toKey) {
  if (!fromKey || !toKey) return 0;
  const a = Date.parse(`${fromKey}T00:00:00+05:30`);
  const b = Date.parse(`${toKey}T00:00:00+05:30`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/**
 * Resolves natural Hindi/Hinglish/English callback timing relative to the original conversation timestamp
 * in Asia/Kolkata timezone WITHOUT fabricating unconfirmed exact times.
 */
export function parseRelativeCallbackRequest({ statement = '', referenceDateIso = '' } = {}) {
  const raw = String(statement || '').trim();
  if (!raw) {
    return {
      scheduledDateIso: '',
      scheduledTime: '',
      preferredTimeWindow: '',
      scheduledAtIso: '',
      timeConfirmed: false,
      dateNeedsReview: false,
      dateReviewReason: '',
      originalCustomerStatement: ''
    };
  }

  const refNorm = referenceDateIso ? normalizeUtcIsoTimestamp(referenceDateIso, '') : new Date().toISOString();
  const refDate = new Date(refNorm || Date.now());
  const refIstKey = toIstDateKey(Number.isNaN(refDate.getTime()) ? new Date() : refDate);
  const istWall = new Date((Number.isNaN(refDate.getTime()) ? Date.now() : refDate.getTime()) + IST_OFFSET_MS);
  const refDow = istWall.getUTCDay(); // 0=Sun..6=Sat

  const lower = raw.toLowerCase();

  // 1. Detect preferred window (morning / afternoon / evening)
  let preferredTimeWindow = '';
  if (/\b(?:morning|subah|savere|subah\s+mein|am\b)/i.test(lower)) preferredTimeWindow = 'morning';
  else if (/\b(?:afternoon|dopahar|dopehar|lunch)/i.test(lower)) preferredTimeWindow = 'afternoon';
  else if (/\b(?:evening|sham|shaam|raat|night|pm\b)/i.test(lower)) preferredTimeWindow = 'evening';

  // 2. Resolve date
  let scheduledDateIso = '';
  let dateNeedsReview = false;
  let dateReviewReason = '';

  const isoMatch = raw.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    scheduledDateIso = isoMatch[1];
  } else if (/\b(?:today|aaj|abhi\s+baad\s+mein|later\s+today)\b/i.test(lower)) {
    scheduledDateIso = refIstKey;
  } else if (/\b(?:tomorrow|kal)\b/i.test(lower)) {
    scheduledDateIso = addDaysToDateKey(refIstKey, 1);
  } else if (/\b(?:day\s+after\s+tomorrow|parso|parson)\b/i.test(lower)) {
    scheduledDateIso = addDaysToDateKey(refIstKey, 2);
  } else {
    const inDaysMatch = lower.match(/\b(?:in|after)\s+(\d{1,2})\s+days?\b/) || lower.match(/\b(\d{1,2})\s+din\s+baad\b/);
    if (inDaysMatch) {
      const n = Math.min(60, Math.max(1, Number(inDaysMatch[1])));
      scheduledDateIso = addDaysToDateKey(refIstKey, n);
    } else {
      // Weekday match (e.g., "Sunday ko 11 baje baat karna", "next Monday")
      const weekdayPattern = new RegExp(`\\b(?:next\\s+|agle\\s+)?(${Object.keys(WEEKDAY_INDEX).join('|')})\\b`, 'i');
      const wdMatch = lower.match(weekdayPattern);
      if (wdMatch) {
        const targetDow = WEEKDAY_INDEX[wdMatch[1].toLowerCase()];
        let delta = (targetDow - refDow + 7) % 7;
        if (delta === 0) delta = 7; // Upcoming occurrence relative to conversation day
        scheduledDateIso = addDaysToDateKey(refIstKey, delta);
      } else if (/\b(?:next\s+week|agle\s+hafte)\b/i.test(lower)) {
        scheduledDateIso = addDaysToDateKey(refIstKey, 7);
        dateNeedsReview = true;
        dateReviewReason = `Customer said "${raw}" — exact day of next week should be confirmed.`;
      }
    }
  }

  // 3. Resolve exact time ONLY when unambiguous
  let scheduledTime = '';
  let timeConfirmed = false;

  const hhmm24Match = raw.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b(?!\s*(?:am|pm))/i);
  const ampmMatch = raw.match(/\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)\b/i);
  const bajeMatch = raw.match(/\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(?:baje|o['’]?clock)\b/i);

  if (ampmMatch) {
    let h = Number(ampmMatch[1]);
    const mins = ampmMatch[2] || '00';
    const mer = ampmMatch[3].toLowerCase();
    if (mer === 'pm' && h < 12) h += 12;
    if (mer === 'am' && h === 12) h = 0;
    scheduledTime = `${String(h).padStart(2, '0')}:${mins}`;
    timeConfirmed = true;
  } else if (hhmm24Match && /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(raw)) {
    scheduledTime = `${String(Number(hhmm24Match[1])).padStart(2, '0')}:${hhmm24Match[2]}`;
    timeConfirmed = true;
  } else if (bajeMatch) {
    const rawHour = Number(bajeMatch[1]);
    const mins = bajeMatch[2] || '00';
    // Only confirm AM/PM when explicit window context exists!
    const hasMorningCtx = /\b(?:morning|subah|savere|am)\b/i.test(lower);
    const hasAfternoonCtx = /\b(?:afternoon|dopahar|dopehar)\b/i.test(lower);
    const hasEveningCtx = /\b(?:evening|sham|shaam|night|raat|pm)\b/i.test(lower);
    if (hasMorningCtx && rawHour >= 6 && rawHour <= 11) {
      scheduledTime = `${String(rawHour).padStart(2, '0')}:${mins}`;
      timeConfirmed = true;
    } else if (hasAfternoonCtx && rawHour >= 1 && rawHour <= 5) {
      scheduledTime = `${String(rawHour + 12).padStart(2, '0')}:${mins}`;
      timeConfirmed = true;
    } else if (hasAfternoonCtx && rawHour === 12) {
      scheduledTime = `12:${mins}`;
      timeConfirmed = true;
    } else if (hasEveningCtx && rawHour >= 4 && rawHour <= 11) {
      scheduledTime = `${String(rawHour + 12).padStart(2, '0')}:${mins}`;
      timeConfirmed = true;
    } else {
      // Ambiguous (e.g. "Sunday ko 11 baje baat karna" without morning/night context)
      dateNeedsReview = true;
      dateReviewReason = `Customer said "${raw}" — confirm whether ${rawHour}:${mins} is AM or PM.`;
    }
  } else if (hhmm24Match) {
    const h = Number(hhmm24Match[1]);
    if (h >= 8 && h <= 21) {
      scheduledTime = `${String(h).padStart(2, '0')}:${hhmm24Match[2]}`;
      timeConfirmed = true;
    }
  }

  if (scheduledDateIso && !timeConfirmed && !dateReviewReason) {
    if (preferredTimeWindow) {
      dateNeedsReview = true;
      dateReviewReason = `Customer requested "${raw}" (${preferredTimeWindow}) — exact callback time not confirmed.`;
    }
  }
  if (!scheduledDateIso) {
    dateNeedsReview = true;
    dateReviewReason = `Customer said "${raw}" — exact callback date and time need confirmation.`;
  }

  const scheduledAtIso = scheduledDateIso && timeConfirmed && scheduledTime
    ? istDateTimeToUtcIso(scheduledDateIso, scheduledTime)
    : '';

  return {
    scheduledDateIso,
    scheduledTime,
    preferredTimeWindow,
    scheduledAtIso,
    timeConfirmed,
    dateNeedsReview,
    dateReviewReason,
    originalCustomerStatement: raw
  };
}

/**
 * Computes the UTC ISO trigger time for a reminder based on preference & schedule.
 * If only a date (no confirmed time) is scheduled, reminds at 09:30 AM IST on that day
 * (or 1 day prior at 09:30 AM IST for '1d').
 */
export function computeReminderTriggerIso({
  scheduledDateIso = '',
  scheduledTime = '',
  scheduledAtIso = '',
  reminderPreference = '15m',
  status = 'pending'
} = {}) {
  if (['completed', 'cancelled'].includes(status)) return '';
  if (!reminderPreference || reminderPreference === 'none') return '';
  const offset = REMINDER_OFFSET_MS[reminderPreference];
  if (offset === null || offset === undefined) return '';

  const baseIso = scheduledAtIso || (scheduledDateIso ? istDateTimeToUtcIso(scheduledDateIso, scheduledTime || '09:30') : '');
  if (!baseIso) return '';
  const baseMs = Date.parse(baseIso);
  if (!Number.isFinite(baseMs)) return '';
  return new Date(baseMs - offset).toISOString();
}

export function deriveFollowUpPriority(task = {}, { lead = null, schedulingState = 'unscheduled' } = {}) {
  if (task.priorityManualOverride && ['high', 'normal', 'low'].includes(task.priority)) {
    return {
      priority: task.priority,
      priorityReason: task.priorityReason || 'Priority set manually by team member'
    };
  }
  const reasons = [];
  let level = 'normal';

  if (task.followUpType === 'senior_executive_callback' || task.source === 'human_transfer') {
    level = 'high';
    reasons.push('Senior executive callback requested');
  }
  if (schedulingState === 'overdue' && task.scheduledDateIso) {
    level = 'high';
    reasons.push('Missed agreed callback deadline');
  }
  if (lead?.classification === 'HOT' || lead?.interestLevel === 'HOT') {
    level = 'high';
    reasons.push('High-intent customer waiting for callback');
  }
  if (task.followUpType === 'site_visit_confirmation') {
    level = 'high';
    reasons.push('Upcoming appointment requires confirmation');
  }
  if (/\b(?:urgent|asap|immediately|turant|jaldi|today\s+only)\b/i.test(`${task.reason || ''} ${task.originalCustomerStatement || ''}`)) {
    level = 'high';
    reasons.push('Customer requested an urgent callback');
  }
  if (level === 'normal' && task.priority === 'low') {
    level = 'low';
  }
  return {
    priority: level,
    priorityReason: reasons[0] || task.priorityReason || (level === 'high' ? 'High-priority customer follow-up' : '')
  };
}

function formatTransferStatusLabel(status = '') {
  const map = {
    requested: 'Transfer Requested',
    transfer_attempted: 'Transfer Outcome Not Confirmed',
    connected_to_executive: 'Transfer Connected',
    no_answer: 'Transfer Failed (No Answer)',
    failed: 'Transfer Failed',
    callback_required: 'Callback Pending',
    status_not_confirmed: 'Transfer Outcome Not Confirmed'
  };
  return map[String(status || '').toLowerCase()] || '';
}

/**
 * Enriches a persisted FollowUp record with truthful IST scheduling state, human-friendly due copy,
 * separated attributes, live customer/transfer metadata, and Needs Attention flag.
 */
export function enrichFollowUpTask(task = {}, { lead = null, customer = null, transfer = null, now = new Date() } = {}) {
  const todayIst = toIstDateKey(now);
  const nowMs = now.getTime();
  const status = FOLLOWUP_STATUS_META[task.status] ? task.status : 'pending';
  const isOpen = ['pending', 'scheduled', 'in_progress'].includes(status);

  const scheduledDateIso = String(task.scheduledDateIso || '').trim();
  const scheduledTime = String(task.scheduledTime || '').trim();
  const timeConfirmed = Boolean(task.timeConfirmed && scheduledTime);
  const scheduledAtIso = task.scheduledAtIso || (scheduledDateIso && timeConfirmed ? istDateTimeToUtcIso(scheduledDateIso, scheduledTime) : '');
  const preferredWindow = String(task.preferredTimeWindow || '').trim();
  const windowLabel = preferredWindow ? `${preferredWindow[0].toUpperCase()}${preferredWindow.slice(1)}` : '';

  // 1. Scheduling State
  let schedulingState = 'unscheduled';
  let schedulingStateLabel = 'Unscheduled';
  let overdueDays = 0;

  if (scheduledDateIso) {
    const diffDays = daysDiffDateKeys(todayIst, scheduledDateIso);
    if (diffDays < 0) {
      schedulingState = 'overdue';
      schedulingStateLabel = 'Overdue';
      overdueDays = Math.abs(diffDays);
    } else if (diffDays === 0) {
      if (isOpen && scheduledAtIso && Date.parse(scheduledAtIso) < nowMs - 15 * 60_000) {
        schedulingState = 'overdue';
        schedulingStateLabel = 'Overdue';
        overdueDays = 0;
      } else {
        schedulingState = 'due_today';
        schedulingStateLabel = 'Due Today';
      }
    } else {
      schedulingState = 'upcoming';
      schedulingStateLabel = 'Upcoming';
    }
  }

  // 2. Human-friendly due display
  let dueDisplay = 'Time not confirmed';
  if (status === 'completed') {
    dueDisplay = task.completedAt ? `Completed ${formatIstDateTime(task.completedAt)}` : 'Completed';
  } else if (status === 'cancelled') {
    dueDisplay = 'Cancelled';
  } else if (!scheduledDateIso) {
    dueDisplay = windowLabel ? `Time not confirmed (${windowLabel})` : 'Time not confirmed';
  } else {
    const diffDays = daysDiffDateKeys(todayIst, scheduledDateIso);
    const timePart = timeConfirmed ? formatTime12h(scheduledTime) : (windowLabel ? `${windowLabel} · Time not confirmed` : 'Time not confirmed');
    if (diffDays < 0) {
      const absDays = Math.abs(diffDays);
      dueDisplay = absDays === 1 ? 'Overdue by 1 day' : `Overdue by ${absDays} days`;
    } else if (diffDays === 0) {
      if (schedulingState === 'overdue' && timeConfirmed) {
        dueDisplay = `Overdue · Today at ${formatTime12h(scheduledTime)}`;
      } else {
        dueDisplay = timeConfirmed ? `Due today at ${formatTime12h(scheduledTime)}` : `Due today · ${timePart}`;
      }
    } else if (diffDays === 1) {
      dueDisplay = timeConfirmed ? `Tomorrow at ${formatTime12h(scheduledTime)}` : `Tomorrow · ${timePart}`;
    } else {
      dueDisplay = timeConfirmed
        ? `${formatShortIstDate(scheduledDateIso)} at ${formatTime12h(scheduledTime)}`
        : `${formatShortIstDate(scheduledDateIso)} · ${timePart}`;
    }
  }

  // 3. Priority
  const { priority, priorityReason } = deriveFollowUpPriority(task, { lead, schedulingState });

  // 4. Customer & Transfer live projection
  const effectiveDoNotCall = Boolean(
    lead?.effectiveDoNotCall || lead?.doNotCall || lead?.classification === 'DO_NOT_CALL' || customer?.doNotCall
  );
  const customerName = lead?.name || customer?.name || task.customerName || 'Customer';
  const phone = lead?.phone || customer?.phone || task.phone || '';
  const project = task.project || lead?.project || customer?.project || '';
  const serviceInterest = task.serviceInterest || (Array.isArray(lead?.serviceInterests) ? lead.serviceInterests.join(', ') : '');
  const interestLevel = effectiveDoNotCall
    ? 'DO_NOT_CALL'
    : (lead?.interestLevel || (lead?.classification === 'HOT' ? 'HOT' : lead?.classification === 'WARM' ? 'WARM' : lead?.classification === 'NOT_INTERESTED' ? 'NOT_INTERESTED' : 'UNKNOWN'));
  const interestLabelMap = {
    HOT: 'Highly Interested',
    WARM: 'Interested',
    NOT_INTERESTED: 'Not Interested',
    DO_NOT_CALL: 'Do Not Call',
    UNKNOWN: 'Unknown'
  };
  const interestLabel = lead?.interestLabel || interestLabelMap[interestLevel] || 'Unknown';

  const isSeniorExecutive = task.followUpType === 'senior_executive_callback' || task.source === 'human_transfer' || Boolean(task.transferId);
  const transferStatus = transfer?.transferStatus || '';
  const transferStatusLabel = formatTransferStatusLabel(transferStatus);

  // Needs Attention: overdue tasks, today's pending tasks, and unresolved senior executive callbacks
  const needsAttention = Boolean(
    isOpen && (
      schedulingState === 'overdue' ||
      schedulingState === 'due_today' ||
      isSeniorExecutive
    )
  );

  // Sort weight (lower = higher urgency)
  const overdueRank = schedulingState === 'overdue' ? 0 : (schedulingState === 'due_today' ? 1 : (isSeniorExecutive ? 2 : (schedulingState === 'unscheduled' ? 3 : 4)));
  const dueEpoch = scheduledAtIso
    ? Date.parse(scheduledAtIso)
    : (scheduledDateIso ? Date.parse(`${scheduledDateIso}T23:59:00+05:30`) : Number.MAX_SAFE_INTEGER);
  const priorityRank = priority === 'high' ? 0 : (priority === 'normal' ? 1 : 2);
  const createdEpoch = Date.parse(task.createdAt || '') || 0;

  return {
    ...task,
    customerName,
    phone,
    project,
    serviceInterest,
    interestLevel,
    interestLabel,
    effectiveDoNotCall,
    doNotCall: effectiveDoNotCall,
    status,
    statusLabel: FOLLOWUP_STATUS_META[status]?.label || 'Pending',
    schedulingState,
    schedulingStateLabel,
    overdueDays,
    dueDisplay,
    scheduledDateIso,
    scheduledTime,
    scheduledTimeDisplay: timeConfirmed ? formatTime12h(scheduledTime) : 'Time not confirmed',
    timeConfirmed,
    scheduledAtIso,
    followUpTypeLabel: FOLLOWUP_TYPE_META[task.followUpType]?.label || 'Customer Callback',
    priority,
    priorityLabel: FOLLOWUP_PRIORITY_META[priority]?.label || 'Normal',
    priorityReason,
    sourceLabel: FOLLOWUP_SOURCE_META[task.source]?.label || 'Manually Scheduled',
    methodLabel: FOLLOWUP_METHOD_META[task.method]?.label || 'Human Executive Callback',
    assignedExecutive: task.assignedExecutive || (lead?.assignedAgent && lead.assignedAgent !== 'Unassigned' ? lead.assignedAgent : 'Unassigned'),
    isSeniorExecutive,
    transferStatus,
    transferStatusLabel,
    transferAttemptedAt: transfer?.transferAttemptedAt || '',
    transferCallbackStatus: transfer?.callbackStatus || (status === 'completed' ? 'completed' : 'pending'),
    needsAttention,
    attemptsCount: Array.isArray(task.attempts) ? task.attempts.length : 0,
    notesCount: Array.isArray(task.notes) ? task.notes.length : 0,
    _sort: { overdueRank, dueEpoch, priorityRank, createdEpoch }
  };
}

export function compareActionableFollowUps(a, b) {
  const aOpen = ['pending', 'scheduled', 'in_progress'].includes(a.status);
  const bOpen = ['pending', 'scheduled', 'in_progress'].includes(b.status);
  if (aOpen !== bOpen) return aOpen ? -1 : 1;
  if (!aOpen && !bOpen) {
    return (Date.parse(b.completedAt || b.cancelledAt || b.updatedAt || 0) || 0)
      - (Date.parse(a.completedAt || a.cancelledAt || a.updatedAt || 0) || 0);
  }
  const sa = a._sort || {};
  const sb = b._sort || {};
  if (sa.overdueRank !== sb.overdueRank) return sa.overdueRank - sb.overdueRank;
  if (sa.dueEpoch !== sb.dueEpoch) return sa.dueEpoch - sb.dueEpoch;
  if (sa.priorityRank !== sb.priorityRank) return sa.priorityRank - sb.priorityRank;
  return sa.createdEpoch - sb.createdEpoch;
}

/**
 * Computes accurate non-double-counted summary counts for the 6 Overview Cards & 7 Tabs.
 */
export function computeFollowUpCounts(enrichedList = []) {
  const open = enrichedList.filter((t) => ['pending', 'scheduled', 'in_progress'].includes(t.status));
  const completed = enrichedList.filter((t) => t.status === 'completed');
  const cancelled = enrichedList.filter((t) => t.status === 'cancelled');

  const dueToday = open.filter((t) => t.schedulingState === 'due_today').length;
  const overdue = open.filter((t) => t.schedulingState === 'overdue').length;
  const upcoming = open.filter((t) => t.schedulingState === 'upcoming').length;
  const unscheduled = open.filter((t) => t.schedulingState === 'unscheduled').length;
  const seniorExecutive = open.filter((t) => t.isSeniorExecutive).length;
  const needsAttention = open.filter((t) => t.needsAttention).length;

  const uniqueCustomerKeys = new Set(
    open.map((t) => t.leadId || canonicalPhoneKey(t.normalizedPhone || t.phone) || t.followUpId)
  );

  return {
    dueToday,
    overdue,
    upcoming,
    completed: completed.length,
    cancelled: cancelled.length,
    seniorExecutive,
    unscheduled,
    needsAttention,
    openTotal: open.length,
    all: enrichedList.length,
    customersRequiringFollowup: uniqueCustomerKeys.size
  };
}

/**
 * Non-destructively and idempotently hydrates genuine legacy follow-up obligations
 * (explicit callbacks, unresolved senior executive transfers, missed inbound calls, and
 * completed follow-up history) into the persistent FollowUp collection.
 * NEVER creates fake follow-ups for uncontacted imports or unanswered outbound attempts.
 */
export async function syncLegacyFollowUpsFromRecords({ store }) {
  if (!store?.listFollowUps || !store?.createFollowUp) return { created: 0 };

  const [existingTasks, leads, transfers, calls] = await Promise.all([
    store.listFollowUps(),
    store.listLeads({ includeArchived: true }),
    store.listTransfers ? store.listTransfers() : Promise.resolve([]),
    store.listCalls ? store.listCalls({ channel: 'telecom' }) : Promise.resolve([])
  ]);

  const byIdemKey = new Map();
  const openByLeadAndType = new Map();
  for (const t of existingTasks) {
    if (t.idempotencyKey) byIdemKey.set(t.idempotencyKey, t);
    if (['pending', 'scheduled', 'in_progress'].includes(t.status)) {
      const k = `${t.leadId || canonicalPhoneKey(t.normalizedPhone || t.phone)}::${t.followUpType}`;
      openByLeadAndType.set(k, t);
    }
  }

  const leadById = new Map(leads.map((l) => [l.leadId, l]));
  const leadByPhone = new Map();
  for (const l of leads) {
    const pk = canonicalPhoneKey(l.normalizedPhone || l.phone);
    if (pk && !leadByPhone.has(pk)) leadByPhone.set(pk, l);
  }

  let created = 0;

  // 1. Human transfer callbacks (grouped per customer for pending; preserve completed history)
  const pendingTransferGroups = new Map();
  const completedTransferGroups = new Map();
  for (const tr of transfers) {
    if (tr.transferStatus === 'connected_to_executive' && !tr.callbackRequired) continue;
    const pk = canonicalPhoneKey(tr.customerPhone);
    const key = pk || tr.leadId || String(tr.customerName || tr.transferId).toLowerCase();
    const isDone = tr.callbackStatus === 'completed';
    if (!isDone && !tr.callbackRequired) continue;
    const map = isDone ? completedTransferGroups : pendingTransferGroups;
    const grp = map.get(key);
    if (!grp) {
      map.set(key, { latest: tr, transferIds: [tr.transferId] });
    } else {
      grp.transferIds.push(tr.transferId);
      if (Date.parse(tr.transferAttemptedAt || tr.createdAt || 0) > Date.parse(grp.latest.transferAttemptedAt || grp.latest.createdAt || 0)) {
        grp.latest = tr;
      }
    }
  }

  for (const [custKey, grp] of pendingTransferGroups.entries()) {
    const tr = grp.latest;
    const idem = `legacy-transfer-open:${custKey}`;
    if (byIdemKey.has(idem)) continue;
    const pk = canonicalPhoneKey(tr.customerPhone);
    const matchedLead = (tr.leadId && leadById.get(tr.leadId)) || (pk ? leadByPhone.get(pk) : null);
    if (matchedLead?.doNotCall || matchedLead?.classification === 'DO_NOT_CALL') continue;
    const dedupKey = `${matchedLead?.leadId || pk}::senior_executive_callback`;
    if (openByLeadAndType.has(dedupKey)) continue;

    const doc = await store.createFollowUp({
      idempotencyKey: idem,
      leadId: matchedLead?.leadId || tr.leadId || '',
      customerId: matchedLead?.customerId || tr.customerId || '',
      callId: tr.callId || '',
      interactionId: tr.interactionId || '',
      transferId: tr.transferId,
      transferIds: grp.transferIds,
      customerName: tr.customerName || matchedLead?.name || 'Customer',
      phone: tr.customerPhone || matchedLead?.phone || '',
      normalizedPhone: pk,
      project: matchedLead?.project || '',
      reason: tr.transferTriggerReason || 'Customer requested a senior sales executive callback.',
      status: 'pending',
      followUpType: 'senior_executive_callback',
      priority: 'high',
      priorityReason: 'Senior executive callback requested',
      source: 'human_transfer',
      method: 'human_executive_callback',
      assignedExecutive: matchedLead?.assignedAgent && matchedLead.assignedAgent !== 'Unassigned' ? matchedLead.assignedAgent : 'Unassigned',
      requestedExecutive: tr.executiveName || 'Senior Sales Executive',
      reminderPreference: '15m',
      createdAt: tr.transferAttemptedAt || tr.createdAt || new Date().toISOString(),
      createdBy: 'System Sync',
      isSample: Boolean(tr.isSample)
    });
    if (doc) {
      byIdemKey.set(idem, doc);
      openByLeadAndType.set(dedupKey, doc);
      created += 1;
    }
  }

  for (const [custKey, grp] of completedTransferGroups.entries()) {
    const tr = grp.latest;
    const idem = `legacy-transfer-done:${custKey}`;
    if (byIdemKey.has(idem)) continue;
    const pk = canonicalPhoneKey(tr.customerPhone);
    const matchedLead = (tr.leadId && leadById.get(tr.leadId)) || (pk ? leadByPhone.get(pk) : null);
    const doc = await store.createFollowUp({
      idempotencyKey: idem,
      leadId: matchedLead?.leadId || tr.leadId || '',
      customerId: matchedLead?.customerId || tr.customerId || '',
      callId: tr.callId || '',
      transferId: tr.transferId,
      transferIds: grp.transferIds,
      customerName: tr.customerName || matchedLead?.name || 'Customer',
      phone: tr.customerPhone || matchedLead?.phone || '',
      normalizedPhone: pk,
      project: matchedLead?.project || '',
      reason: tr.transferTriggerReason || 'Senior sales executive callback.',
      status: 'completed',
      followUpType: 'senior_executive_callback',
      priority: 'normal',
      source: 'human_transfer',
      method: 'human_executive_callback',
      requestedExecutive: tr.executiveName || 'Senior Sales Executive',
      completedAt: tr.updatedAt || tr.transferAttemptedAt || new Date().toISOString(),
      completedBy: 'Team',
      completionOutcome: 'senior_executive_connected',
      completionNotes: tr.notes || 'Historical transfer callback completed.',
      createdAt: tr.transferAttemptedAt || tr.createdAt || new Date().toISOString(),
      createdBy: 'System Sync',
      isSample: Boolean(tr.isSample)
    });
    if (doc) {
      byIdemKey.set(idem, doc);
      created += 1;
    }
  }

  // 2. Genuine lead follow-ups (explicit callbackTime, scheduled status, NEEDS_HUMAN, humanExecutiveRequested, HOT pending, or completed history)
  for (const lead of leads) {
    if (lead.archived) continue;
    const isDnc = Boolean(lead.doNotCall || lead.classification === 'DO_NOT_CALL');
    const isCompleted = lead.followUpStatus === 'completed';
    const hasCallbackTime = Boolean(String(lead.callbackTime || '').trim());
    const needsHuman = lead.classification === 'NEEDS_HUMAN' || Boolean(lead.humanExecutiveRequested);
    const isHotOpen = lead.classification === 'HOT' && !isCompleted && lead.followUpStatus !== 'cancelled' && lead.followUpStatus !== 'none';
    const isExplicitScheduled = lead.followUpStatus === 'scheduled';

    if (!isCompleted && (isDnc || (!hasCallbackTime && !needsHuman && !isHotOpen && !isExplicitScheduled))) {
      continue;
    }

    const idem = `legacy-lead:${lead.leadId}`;
    if (byIdemKey.has(idem)) continue;

    const pk = canonicalPhoneKey(lead.normalizedPhone || lead.phone);
    const type = needsHuman ? 'senior_executive_callback' : 'customer_callback';
    if (!isCompleted && openByLeadAndType.has(`${lead.leadId}::${type}`)) continue;
    if (!isCompleted && needsHuman && openByLeadAndType.has(`${pk}::senior_executive_callback`)) continue;

    const parsedTiming = hasCallbackTime
      ? parseRelativeCallbackRequest({ statement: lead.callbackTime, referenceDateIso: lead.updatedAt || lead.createdAt })
      : { scheduledDateIso: '', scheduledTime: '', preferredTimeWindow: '', scheduledAtIso: '', timeConfirmed: false, dateNeedsReview: false, dateReviewReason: '', originalCustomerStatement: '' };

    const status = isCompleted
      ? 'completed'
      : (parsedTiming.scheduledDateIso ? 'scheduled' : 'pending');
    const reminderTriggerAtIso = computeReminderTriggerIso({
      scheduledDateIso: parsedTiming.scheduledDateIso,
      scheduledTime: parsedTiming.scheduledTime,
      scheduledAtIso: parsedTiming.scheduledAtIso,
      reminderPreference: '15m',
      status
    });

    const doc = await store.createFollowUp({
      idempotencyKey: idem,
      leadId: lead.leadId,
      customerId: lead.customerId || '',
      interactionId: lead.lastInteractionId || '',
      customerName: lead.name || 'Customer',
      phone: lead.phone || '',
      normalizedPhone: pk,
      project: lead.project || '',
      reason: needsHuman
        ? 'Customer requested senior sales executive follow-up.'
        : (lead.requirementSummary || (lead.classification === 'HOT' ? 'High-interest customer waiting for follow-up.' : 'Scheduled customer callback.')).slice(0, 260),
      originalCustomerStatement: parsedTiming.originalCustomerStatement,
      status,
      followUpType: type,
      priority: (needsHuman || lead.classification === 'HOT') ? 'high' : 'normal',
      priorityReason: needsHuman ? 'Senior executive requested' : (lead.classification === 'HOT' ? 'High-intent customer waiting for callback' : ''),
      source: lead.leadSource === 'manual' ? 'manual' : 'ai_generated',
      method: needsHuman ? 'human_executive_callback' : 'human_executive_callback',
      scheduledDateIso: parsedTiming.scheduledDateIso,
      scheduledTime: parsedTiming.scheduledTime,
      preferredTimeWindow: parsedTiming.preferredTimeWindow,
      scheduledAtIso: parsedTiming.scheduledAtIso,
      timeConfirmed: parsedTiming.timeConfirmed,
      dateNeedsReview: parsedTiming.dateNeedsReview,
      dateReviewReason: parsedTiming.dateReviewReason,
      assignedExecutive: lead.assignedAgent || 'Unassigned',
      reminderPreference: '15m',
      reminderTriggerAtIso,
      reminderStatus: reminderTriggerAtIso ? 'scheduled' : 'none',
      ...(isCompleted ? {
        completedAt: lead.updatedAt || new Date().toISOString(),
        completedBy: 'Team',
        completionOutcome: 'customer_contacted'
      } : {}),
      createdAt: lead.createdAt || new Date().toISOString(),
      createdBy: 'System Sync',
      isSample: Boolean(lead.isSample)
    });
    if (doc) {
      byIdemKey.set(idem, doc);
      if (!isCompleted) openByLeadAndType.set(`${lead.leadId}::${type}`, doc);
      created += 1;
    }
  }

  // 3. Recent unanswered inbound missed calls not later answered (last 14 days)
  const cutoffMs = Date.now() - 14 * 86_400_000;
  const latestCompletedByPhone = new Map();
  for (const c of calls) {
    if (c.status === 'completed') {
      const pk = canonicalPhoneKey(c.normalizedPhone || c.userPhoneNumber);
      const ts = Date.parse(c.startedAt || c.createdAt || 0) || 0;
      if (pk && ts > (latestCompletedByPhone.get(pk) || 0)) latestCompletedByPhone.set(pk, ts);
    }
  }
  const latestMissedByPhone = new Map();
  for (const c of calls) {
    if (c.direction !== 'inbound') continue;
    if (!['missed', 'no_answer', 'unanswered', 'failed', 'busy', 'dropped'].includes(String(c.status || '').toLowerCase())) continue;
    const ts = Date.parse(c.startedAt || c.createdAt || 0) || 0;
    if (ts < cutoffMs) continue;
    const pk = canonicalPhoneKey(c.normalizedPhone || c.userPhoneNumber);
    if (!pk) continue;
    if ((latestCompletedByPhone.get(pk) || 0) > ts) continue;
    const prev = latestMissedByPhone.get(pk);
    if (!prev || ts > (Date.parse(prev.startedAt || prev.createdAt || 0) || 0)) {
      latestMissedByPhone.set(pk, c);
    }
  }
  for (const [pk, c] of latestMissedByPhone.entries()) {
    const idem = `missed-call:${c.callId}`;
    if (byIdemKey.has(idem)) continue;
    const matchedLead = (c.leadId && leadById.get(c.leadId)) || leadByPhone.get(pk);
    if (matchedLead?.doNotCall || matchedLead?.classification === 'DO_NOT_CALL') continue;
    const dedupKey = `${matchedLead?.leadId || pk}::missed_call_followup`;
    if (openByLeadAndType.has(dedupKey)) continue;

    const callIstDay = toIstDateKey(c.startedAt || c.createdAt);
    const doc = await store.createFollowUp({
      idempotencyKey: idem,
      leadId: matchedLead?.leadId || c.leadId || '',
      customerId: matchedLead?.customerId || c.customerId || '',
      callId: c.callId,
      interactionId: c.interactionId || '',
      customerName: matchedLead?.name || c.customerName || 'Incoming Caller',
      phone: c.userPhoneNumber || matchedLead?.phone || '',
      normalizedPhone: pk,
      project: matchedLead?.project || '',
      reason: 'Customer called your line and the call did not connect.',
      status: 'pending',
      followUpType: 'missed_call_followup',
      priority: 'normal',
      source: 'ai_generated',
      method: 'human_executive_callback',
      scheduledDateIso: callIstDay,
      scheduledTime: '',
      timeConfirmed: false,
      assignedExecutive: matchedLead?.assignedAgent || 'Unassigned',
      reminderPreference: 'none',
      createdAt: c.startedAt || c.createdAt || new Date().toISOString(),
      createdBy: 'System Sync',
      isSample: Boolean(c.isSample)
    });
    if (doc) {
      byIdemKey.set(idem, doc);
      openByLeadAndType.set(dedupKey, doc);
      created += 1;
    }
  }

  return { created };
}

/**
 * Creates or updates an idempotent AI-generated Follow-up task when a customer genuinely
 * requests a callback or senior executive during a conversation.
 * Strictly respects DNC, refusals, wrong numbers, and incomplete transcripts.
 */
export async function createOrUpdateFollowUpFromCallSummary({
  store,
  call = null,
  summaryDoc = null,
  structuredLeadData = null,
  customer = null,
  lead = null
} = {}) {
  if (!store?.listFollowUps || !store?.createFollowUp || !structuredLeadData) return null;
  const sData = structuredLeadData.sales || {};
  const pData = structuredLeadData.property || {}; // legacy commercial fields (old records only)
  const cData = structuredLeadData.customer || {};

  // Cancel any scheduled auto-callbacks if customer opted out (Do Not Call)
  if (sData.doNotCall || sData.interestLevel === 'DO_NOT_CALL') {
    const pk = canonicalPhoneKey(lead?.normalizedPhone || customer?.normalizedPhone || call?.userPhoneNumber);
    const existing = await store.listFollowUps();
    for (const fu of existing) {
      if (!['pending', 'scheduled', 'in_progress'].includes(fu.status)) continue;
      const same = (lead?.leadId && fu.leadId === lead.leadId) || (pk && canonicalPhoneKey(fu.normalizedPhone || fu.phone) === pk);
      if (same) {
        await store.updateFollowUp(fu.followUpId, {
          status: 'cancelled',
          cancelledAt: new Date().toISOString(),
          cancelledBy: 'Do Not Call Safeguard',
          cancellationReason: 'Customer requested Do Not Call.',
          reminderStatus: 'cancelled',
          autoCallbackEnabled: false,
          autoCallbackStatus: 'cancelled'
        });
      }
    }
    return null;
  }

  // Never create follow-ups for incomplete/unavailable transcripts, refusals, or NOT_INTERESTED calls
  if (summaryDoc && ['Transcript Unavailable', 'Pending Transcript', 'Analysis Failed'].includes(summaryDoc.analysisStatus)) {
    return null;
  }
  if (sData.interestLevel === 'NOT_INTERESTED') return null;

  const callbackRequested = Boolean(sData.callbackRequested);
  const humanRequested = Boolean(sData.humanExecutiveRequested || sData.interestLevel === 'NEEDS_HUMAN');
  if (!callbackRequested && !humanRequested) return null;

  const followUpType = humanRequested
    ? 'senior_executive_callback'
    : (pData.rateQuoted || /pric|rate|cost|discount/i.test(String(summaryDoc?.summaryText || ''))
        ? 'pricing_discussion'
        : (sData.objections?.length ? 'customer_objection' : 'customer_callback'));

  const callId = call?.callId || summaryDoc?.callId || '';
  const idemKey = callId ? `call:${callId}:${followUpType}` : '';
  if (idemKey) {
    const already = await store.getFollowUpByIdempotencyKey(idemKey);
    if (already) return already;
  }

  const pk = canonicalPhoneKey(lead?.normalizedPhone || customer?.normalizedPhone || call?.userPhoneNumber || cData.phone);
  const project = lead?.project || customer?.project || '';

  const parsedTiming = parseRelativeCallbackRequest({
    statement: sData.preferredCallbackDateTime || '',
    referenceDateIso: call?.startedAt || call?.createdAt || new Date().toISOString()
  });

  const reason = humanRequested
    ? 'Customer requested to speak with a senior executive.'
    : (sData.preferredCallbackDateTime
        ? `Customer requested callback (${sData.preferredCallbackDateTime}).`
        : 'Customer requested a callback with more information.');

  // Check if an identical open follow-up already exists for same customer + project + purpose
  const allTasks = await store.listFollowUps();
  const matchingOpen = allTasks.find((t) => {
    if (!['pending', 'scheduled', 'in_progress'].includes(t.status)) return false;
    const sameCust = (lead?.leadId && t.leadId === lead.leadId) || (pk && canonicalPhoneKey(t.normalizedPhone || t.phone) === pk);
    const sameProj = String(t.project || '').toLowerCase() === String(project || '').toLowerCase();
    return sameCust && sameProj && t.followUpType === followUpType;
  });

  const status = parsedTiming.scheduledDateIso ? 'scheduled' : 'pending';
  const reminderTriggerAtIso = computeReminderTriggerIso({
    scheduledDateIso: parsedTiming.scheduledDateIso,
    scheduledTime: parsedTiming.scheduledTime,
    scheduledAtIso: parsedTiming.scheduledAtIso,
    reminderPreference: '15m',
    status
  });

  if (matchingOpen) {
    // Update existing unresolved task cleanly instead of duplicating
    return store.updateFollowUp(matchingOpen.followUpId, {
      callId: callId || matchingOpen.callId,
      reason: reason || matchingOpen.reason,
      originalCustomerStatement: parsedTiming.originalCustomerStatement || matchingOpen.originalCustomerStatement,
      ...(parsedTiming.scheduledDateIso ? {
        scheduledDateIso: parsedTiming.scheduledDateIso,
        scheduledTime: parsedTiming.scheduledTime,
        preferredTimeWindow: parsedTiming.preferredTimeWindow,
        scheduledAtIso: parsedTiming.scheduledAtIso,
        timeConfirmed: parsedTiming.timeConfirmed,
        dateNeedsReview: parsedTiming.dateNeedsReview,
        dateReviewReason: parsedTiming.dateReviewReason,
        status: 'scheduled',
        reminderTriggerAtIso,
        reminderStatus: reminderTriggerAtIso ? 'scheduled' : matchingOpen.reminderStatus
      } : {})
    });
  }

  return store.createFollowUp({
    idempotencyKey: idemKey || undefined,
    leadId: lead?.leadId || call?.leadId || '',
    customerId: customer?.customerId || call?.customerId || '',
    callId,
    interactionId: call?.interactionId || '',
    customerName: lead?.name || customer?.name || cData.customerName || 'Customer',
    phone: lead?.phone || customer?.phone || call?.userPhoneNumber || cData.phone || '',
    normalizedPhone: pk,
    project,
    reason,
    originalCustomerStatement: parsedTiming.originalCustomerStatement,
    status,
    followUpType,
    priority: (humanRequested || sData.interestLevel === 'HOT') ? 'high' : 'normal',
    priorityReason: humanRequested ? 'Senior executive callback requested' : (sData.interestLevel === 'HOT' ? 'High-intent buyer requested callback' : ''),
    source: 'ai_generated',
    method: humanRequested ? 'human_executive_callback' : 'ai_callback',
    scheduledDateIso: parsedTiming.scheduledDateIso,
    scheduledTime: parsedTiming.scheduledTime,
    preferredTimeWindow: parsedTiming.preferredTimeWindow,
    scheduledAtIso: parsedTiming.scheduledAtIso,
    timeConfirmed: parsedTiming.timeConfirmed,
    dateNeedsReview: parsedTiming.dateNeedsReview,
    dateReviewReason: parsedTiming.dateReviewReason,
    assignedExecutive: lead?.assignedAgent && lead.assignedAgent !== 'Unassigned' ? lead.assignedAgent : 'Unassigned',
    requestedExecutive: humanRequested ? 'Senior Sales Executive' : '',
    reminderPreference: '15m',
    reminderTriggerAtIso,
    reminderStatus: reminderTriggerAtIso ? 'scheduled' : 'none',
    autoCallbackEnabled: false,
    autoCallbackStatus: 'disabled',
    createdBy: 'AI Analysis',
    isSample: Boolean(call?.isSample)
  });
}

/**
 * Syncs a human transfer event into Follow-ups cleanly.
 * Only creates a pending callback task when transfer failed/unanswered/not confirmed or callback is required.
 */
export async function createOrUpdateFollowUpFromTransfer({ store, transfer, lead = null, customer = null } = {}) {
  if (!store?.createFollowUp || !transfer) return null;
  if (transfer.transferStatus === 'connected_to_executive' && !transfer.callbackRequired) {
    // If a previously open transfer callback existed for THIS exact transfer, resolve it cleanly
    const idem = `transfer:${transfer.transferId}`;
    const existing = await store.getFollowUpByIdempotencyKey(idem);
    if (existing && ['pending', 'scheduled', 'in_progress'].includes(existing.status)) {
      return store.updateFollowUp(existing.followUpId, {
        status: 'completed',
        completedAt: transfer.transferConnectedAt || new Date().toISOString(),
        completedBy: 'Live Executive Transfer',
        completionOutcome: 'senior_executive_connected',
        completionNotes: 'Customer connected live to senior executive.',
        reminderStatus: 'cancelled',
        autoCallbackEnabled: false,
        autoCallbackStatus: 'cancelled'
      });
    }
    return null;
  }

  if (!transfer.callbackRequired) return null;
  if (lead?.doNotCall || lead?.classification === 'DO_NOT_CALL') return null;

  const idem = `transfer:${transfer.transferId}`;
  const existing = await store.getFollowUpByIdempotencyKey(idem);
  if (existing) return existing;

  const pk = canonicalPhoneKey(transfer.customerPhone || lead?.normalizedPhone || lead?.phone);
  return store.createFollowUp({
    idempotencyKey: idem,
    leadId: lead?.leadId || transfer.leadId || '',
    customerId: customer?.customerId || transfer.customerId || '',
    callId: transfer.callId || '',
    interactionId: transfer.interactionId || '',
    transferId: transfer.transferId,
    transferIds: [transfer.transferId],
    customerName: transfer.customerName || lead?.name || 'Customer',
    phone: transfer.customerPhone || lead?.phone || '',
    normalizedPhone: pk,
    project: lead?.project || '',
    reason: transfer.transferTriggerReason || 'Customer requested a senior sales executive callback.',
    status: transfer.callbackStatus === 'completed' ? 'completed' : 'pending',
    followUpType: 'senior_executive_callback',
    priority: 'high',
    priorityReason: 'Senior executive transfer did not connect — callback required',
    source: 'human_transfer',
    method: 'human_executive_callback',
    assignedExecutive: lead?.assignedAgent && lead.assignedAgent !== 'Unassigned' ? lead.assignedAgent : 'Unassigned',
    requestedExecutive: transfer.executiveName || 'Senior Sales Executive',
    reminderPreference: '15m',
    autoCallbackEnabled: false,
    autoCallbackStatus: 'disabled',
    createdBy: 'Human Transfer System',
    isSample: Boolean(transfer.isSample)
  });
}

/**
 * Reconciles a linked Follow-up after a call finishes (or fails / goes unanswered).
 * NEVER marks a follow-up completed merely because a call was initiated or went unanswered!
 */
export async function reconcileFollowUpAfterCall({ store, call, summaryDoc = null, structuredLeadData = null } = {}) {
  if (!store?.getFollowUp || !call?.followUpId) return null;
  const fu = await store.getFollowUp(call.followUpId);
  if (!fu) return null;

  const statusLower = String(call.status || '').toLowerCase();
  const isTerminal = ['completed', 'no_answer', 'busy', 'failed', 'missed', 'dropped'].includes(statusLower);
  if (!isTerminal) return fu;

  const attempts = Array.isArray(fu.attempts) ? [...fu.attempts] : [];
  const idx = attempts.findIndex((a) => a.callId === call.callId);
  const outcomeLabel = statusLower === 'completed'
    ? (structuredLeadData?.sales?.callOutcome || summaryDoc?.callOutcome || 'Customer contacted')
    : statusLower === 'no_answer' ? 'No answer'
      : statusLower === 'busy' ? 'Line busy'
        : 'Call failed / unanswered';

  const attemptEntry = {
    callId: call.callId,
    attemptedAt: call.startedAt || new Date().toISOString(),
    endedAt: call.endedAt || new Date().toISOString(),
    status: statusLower,
    durationSeconds: Number(call.durationSeconds || 0),
    outcome: outcomeLabel,
    method: fu.method || 'ai_callback',
    summary: summaryDoc?.summaryText || call.aiSummary || ''
  };
  if (idx >= 0) attempts[idx] = { ...attempts[idx], ...attemptEntry };
  else attempts.unshift(attemptEntry);

  const patch = { attempts };

  if (statusLower === 'completed' && Number(call.durationSeconds || 0) >= 8) {
    // Keep follow-up ready for review or mark in_progress — never falsely claim objective done if customer asked for another callback
    if (fu.autoCallbackEnabled) {
      patch.autoCallbackStatus = 'completed';
    }
    if (fu.status === 'pending' || fu.status === 'scheduled') {
      patch.status = 'in_progress';
    }
  } else {
    // Unanswered / busy / failed -> NEVER mark completed!
    if (fu.status === 'in_progress') {
      patch.status = fu.scheduledDateIso ? 'scheduled' : 'pending';
    }
    if (fu.autoCallbackEnabled) {
      const nextAttempts = Number(fu.autoCallbackAttempts || 0);
      const maxRetries = Math.min(5, Math.max(0, Number(fu.autoCallbackMaxRetries ?? 2)));
      if (nextAttempts < maxRetries) {
        const retryAt = new Date(Date.now() + 30 * 60_000).toISOString();
        patch.autoCallbackStatus = 'retry_scheduled';
        patch.autoCallbackNextRunAtIso = retryAt;
        patch.autoCallbackLastError = `Previous attempt ended with "${outcomeLabel}" — retry ${nextAttempts + 1}/${maxRetries} scheduled.`;
      } else {
        patch.autoCallbackStatus = 'failed';
        patch.autoCallbackLastError = `Reached maximum retry limit (${maxRetries}) after "${outcomeLabel}". Manual follow-up required.`;
      }
    }
  }

  return store.updateFollowUp(fu.followUpId, patch);
}

/**
 * Builds authorized, customer-verified per-call context & opening greeting for Sarvam Outbound
 * WITHOUT modifying the global live script or leaking another customer's data.
 */
export function buildFollowUpOutboundContext({
  followUp = null,
  lead = null,
  customer = null,
  memory = null,
  latestSummary = null,
  agent = null,
  companyName = 'the company'
} = {}) {
  if (!followUp) return null;

  // Strict customer match check — NEVER send another customer's info!
  const fuPhone = canonicalPhoneKey(followUp.normalizedPhone || followUp.phone);
  const targetPhone = canonicalPhoneKey(lead?.normalizedPhone || lead?.phone || customer?.normalizedPhone || customer?.phone);
  const leadMatches = Boolean(followUp.leadId && lead?.leadId && followUp.leadId === lead.leadId);
  const phoneMatches = Boolean(fuPhone && targetPhone && fuPhone === targetPhone);
  if (!leadMatches && !phoneMatches) return null;

  const firstName = String(lead?.name || customer?.name || followUp.customerName || '')
    .trim()
    .split(/\s+/)[0] || '';
  const safeFirstName = /^(customer|caller|unknown|user)$/i.test(firstName) ? '' : firstName;
  const assistantName = String(agent?.assistantName || 'Priya').trim();
  const project = String(followUp.project || lead?.project || '').trim();

  const previousSummary = String(
    latestSummary?.summaryText || memory?.previousSummary || lead?.requirementSummary || ''
  ).trim().slice(0, 400);

  // Requirements come from the company's qualification answers; legacy columns are passthrough for old records only.
  const qualAnswers = lead?.qualification && typeof lead.qualification === 'object' ? lead.qualification : {};
  const reqParts = [
    ...Object.entries(qualAnswers).filter(([, v]) => String(v || '').trim()).map(([k, v]) => `${k}: ${String(v).trim()}`),
    lead?.propertyType || memory?.propertyPreference || '',
    lead?.requiredPlotSize ? `Size: ${lead.requiredPlotSize}` : '',
    lead?.purchaseTimeline ? `Timeline: ${lead.purchaseTimeline}` : ''
  ].filter(Boolean);

  const confirmedBudget = String(lead?.budget || customer?.budget || memory?.budget || '').trim();
  const preferredLocation = String(
    lead?.preferredPropertyLocation || lead?.preferredLocation || memory?.preferredLocation || ''
  ).trim();
  const objections = (Array.isArray(lead?.objections) && lead.objections.length
    ? lead.objections
    : (Array.isArray(memory?.objections) ? memory.objections : [])
  ).slice(0, 4).join('; ');
  const nextActions = (Array.isArray(lead?.nextActions) ? lead.nextActions : []).slice(0, 3).join('; ');

  const hasGenuineCallbackRequest =
    followUp.source === 'ai_generated' ||
    followUp.source === 'human_transfer' ||
    followUp.followUpType === 'customer_callback' ||
    followUp.followUpType === 'senior_executive_callback' ||
    Boolean(followUp.originalCustomerStatement);

  const greetingNamePart = safeFirstName ? `${safeFirstName} ji, ` : '';
  const contextualGreeting = hasGenuineCallbackRequest
    ? `Namaste ${greetingNamePart}main ${assistantName}, ${companyName} ki AI assistant hoon. Aapne ${project ? `${project} ke regarding ` : ''}callback request ki thi. Kya abhi baat karna convenient rahega?`
    : `Namaste ${greetingNamePart}main ${assistantName}, ${companyName} se baat kar rahi hoon. ${project ? `${project} ke regarding ` : ''}follow-up ke liye call kiya hai. Kya abhi do minute baat karna convenient rahega?`;

  return {
    followUpId: followUp.followUpId,
    contextualGreeting,
    agentVariables: {
      followup_context: 'true',
      followup_id: followUp.followUpId,
      followup_reason: String(followUp.reason || '').slice(0, 240),
      followup_project: project,
      previous_summary: previousSummary,
      requirements: reqParts.join(', ').slice(0, 240),
      confirmed_budget: confirmedBudget,
      preferred_location: preferredLocation,
      previous_objections: objections.slice(0, 240),
      requested_next_action: nextActions.slice(0, 240)
    }
  };
}

/**
 * Formula-injection-safe CSV export for Follow-ups (supports Bulk Export Selected).
 */
export function buildFollowUpsCsv(rows = []) {
  const headers = [
    'Customer Name',
    'Phone Number',
    'Project',
    'Customer Interest',
    'Follow-up Type',
    'Follow-up Reason',
    'Scheduled Date',
    'Scheduled Time',
    'Due Status',
    'Status',
    'Priority',
    'Method',
    'Source',
    'Assigned Executive',
    'Completed At (IST)',
    'Completion Outcome'
  ];
  const escape = (val) => {
    const safe = sanitizeSpreadsheetCell(val);
    if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
    return safe;
  };
  const lines = [
    headers.map(escape).join(','),
    ...rows.map((r) => [
      r.customerName || 'Customer',
      r.phone || '',
      r.project || '',
      r.interestLabel || 'Unknown',
      r.followUpTypeLabel || r.followUpType || '',
      r.reason || '',
      r.scheduledDateIso || 'Unscheduled',
      r.timeConfirmed ? (r.scheduledTimeDisplay || r.scheduledTime) : 'Time not confirmed',
      r.dueDisplay || '',
      r.statusLabel || r.status || '',
      r.priorityLabel || r.priority || '',
      r.methodLabel || r.method || '',
      r.sourceLabel || r.source || '',
      r.assignedExecutive || 'Unassigned',
      r.completedAt ? formatIstDateTime(r.completedAt) : '',
      r.completionOutcome ? (COMPLETION_OUTCOME_META[r.completionOutcome] || r.completionOutcome) : ''
    ].map(escape).join(','))
  ];
  return `\uFEFF${lines.join('\r\n')}`;
}
