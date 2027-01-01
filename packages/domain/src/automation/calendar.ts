import type { Calendar } from '@sacty/contracts/automation';

const minute = 60_000;
const day = 24 * 60 * minute;
type LocalClock = (instant: number) => number;

/** Represent a local reading as a UTC number so calendar arithmetic never uses the server's zone. */
function clock(zone: string): LocalClock {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    calendar: 'iso8601',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  return (instant) => {
    const parts: Record<string, number> = {};
    for (const field of format.formatToParts(instant))
      if (field.type !== 'literal') parts[field.type] = Number(field.value);
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  };
}

export function validCalendar(input: Calendar): boolean {
  if (
    !input ||
    typeof input.zone !== 'string' ||
    !/^[a-zA-Z][\w+./-]{0,95}$/.test(input.zone) ||
    typeof input.time !== 'string' ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)
  )
    return false;
  try {
    clock(input.zone);
  } catch {
    return false;
  }
  const { weekday, day: date } = input;
  switch (input.frequency) {
    case 'daily':
      return weekday === undefined && date === undefined;
    case 'weekly':
      return (
        date === undefined &&
        typeof weekday === 'number' &&
        Number.isInteger(weekday) &&
        weekday >= 1 &&
        weekday <= 7
      );
    case 'monthly':
      return (
        weekday === undefined &&
        (date === 'last' || (typeof date === 'number' && Number.isInteger(date) && date >= 1 && date <= 31))
      );
    default:
      return false;
  }
}

function matches(date: number, rule: Calendar): boolean {
  if (rule.frequency === 'daily') return true;
  const reading = new Date(date);
  if (rule.frequency === 'weekly') return (reading.getUTCDay() || 7) === rule.weekday;
  const last = new Date(Date.UTC(reading.getUTCFullYear(), reading.getUTCMonth() + 1, 0)).getUTCDate();
  return reading.getUTCDate() === Math.min(rule.day === 'last' ? last : Number(rule.day), last);
}

/** The earlier instant wins in a fold. In a gap choose the first real minute after it, not the same minute an hour later. */
function at(wall: number, local: LocalClock): number {
  const early = wall - day * 2,
    late = wall + day * 2;
  const left = wall - (local(early) - early),
    right = wall - (local(late) - late);
  if (local(right) === wall && (right <= left || local(left) !== wall)) return right;
  if (local(left) === wall) return left;
  let lower = Math.min(left, right),
    upper = Math.max(left, right);
  while (upper - lower > minute) {
    const mid = lower + Math.floor((upper - lower) / minute / 2) * minute;
    if (local(mid) < wall) lower = mid;
    else upper = mid;
  }
  return upper;
}

/** No replay loop. Even after years offline, computing the next or latest slot is bounded by a few calendar months. */
function slots(rule: Calendar, now: number, direction: -1 | 1, count: number): number[] {
  if (!validCalendar(rule) || !Number.isFinite(now))
    throw new RangeError('定期予定の時刻またはタイムゾーンが不正です');
  const local = clock(rule.zone);
  const [hours, minutes] = rule.time.split(':').map(Number);
  const today = Math.floor(local(now) / day) * day;
  const result: number[] = [];
  // Include yesterday when a zone skipped an entire calendar day.
  for (let i = direction === -1 ? 0 : -1; result.length < count && i <= (count + 1) * 32; i++) {
    const date = today + i * day * direction;
    if (!matches(date, rule)) continue;
    const slot = at(date + (hours * 60 + minutes) * minute, local);
    if ((direction === 1 ? slot > now : slot <= now) && slot !== result.at(-1)) result.push(slot);
  }
  return result;
}
export function upcoming(rule: Calendar, now: number): number[] {
  return slots(rule, now, 1, 3);
}
export function dueSlot(rule: Calendar, after: number, now: number): number | undefined {
  const latest = slots(rule, now, -1, 1)[0];
  return latest > after ? latest : undefined;
}
