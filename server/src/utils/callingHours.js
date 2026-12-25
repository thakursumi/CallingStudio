const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function isWithinCallingHours(startHHMM = '09:30', endHHMM = '19:00', timeZone = 'Asia/Kolkata', now = new Date(), workingDays = null, policy = null) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour12: false,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).formatToParts(now);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const current = `${values.hour}:${values.minute}`;
    const day = values.weekday;
    const date = `${values.year}-${values.month}-${values.day}`;
    if ((policy?.holidays || []).includes(date)) return false;
    const inBreak = (policy?.breaks || []).some((breakWindow) => {
      if (!breakWindow?.start || !breakWindow?.end) return false;
      return breakWindow.start <= breakWindow.end
        ? current >= breakWindow.start && current <= breakWindow.end
        : current >= breakWindow.start || current <= breakWindow.end;
    });
    if (inBreak) return false;
    const days = Array.isArray(workingDays) && workingDays.length
      ? new Set(workingDays.map((value) => String(value || '').slice(0, 3)))
      : null;
    const withinTime = startHHMM <= endHHMM
      ? current >= startHHMM && current <= endHHMM
      : current >= startHHMM || current <= endHHMM;
    if (!withinTime) return false;
    if (!days) return true;
    if (startHHMM <= endHHMM || current >= startHHMM) return days.has(day);
    const currentIndex = WEEKDAYS.indexOf(day);
    const previousDay = WEEKDAYS[(currentIndex + WEEKDAYS.length - 1) % WEEKDAYS.length];
    return days.has(previousDay);
  } catch {
    // An invalid timezone or time value fails closed; callers cannot use it to bypass hours.
    return false;
  }
}
