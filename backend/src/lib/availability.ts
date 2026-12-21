import type { BusinessHours, BusyInterval } from '../types/domain';

export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  timeZone: 'America/New_York',
  daysOpen: [1, 2, 3, 4, 5], // Mon-Fri
  openHour: 9,
  closeHour: 17,
  // Blocks same-day scheduling — gives the shop time to plan/order parts instead of a customer
  // booking a slot that starts an hour from now.
  minLeadHours: 24,
};

/**
 * Pure instant-overlap check (no timezone math needed) — used to guard against
 * double-booking when a new appointment is created. Slot *generation* against
 * business hours happens client-side, in the visitor's local time.
 */
export function hasConflict(startIso: string, durationHours: number, busyIntervals: BusyInterval[]): boolean {
  const start = new Date(startIso).getTime();
  const end = start + durationHours * 3600 * 1000;

  return busyIntervals.some((interval) => {
    const busyStart = new Date(interval.start).getTime();
    const busyEnd = new Date(interval.end).getTime();
    return start < busyEnd && end > busyStart;
  });
}

/** True when a job starting at `startIso` and lasting `durationHours` falls on an open day and fits inside
 * opening hours, in the shop's own time zone. The site offers only such slots; this re-checks them on the
 * server so a hand-made request can't book 3am on a Sunday. */
export function isWithinBusinessHours(startIso: string, durationHours: number, hours: BusinessHours): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: hours.timeZone,
    weekday: 'short',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(new Date(startIso));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(part('weekday'));
  const startMinutes = Number(part('hour')) * 60 + Number(part('minute'));
  return (
    hours.daysOpen.includes(weekday) &&
    startMinutes >= hours.openHour * 60 &&
    startMinutes + durationHours * 60 <= hours.closeHour * 60
  );
}
