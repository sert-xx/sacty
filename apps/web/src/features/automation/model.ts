import type {
  Calendar,
  Destination,
  Schedule,
  GitHubSubscription,
  Subscription,
  Inbox,
} from '@sacty/contracts/automation';

export type Kind = Subscription['kind'];
export interface Where extends Destination {
  sites: Inbox['sites'];
}
export function formValue(data: FormData, name: string) {
  return String(data.get(name) ?? '').trim();
}
export function subscription(kind: Kind, where: Destination, data: FormData): Subscription {
  const v = (key: string) => formValue(data, key);
  const actors = () =>
    v('actors')
      .split(/[,、\s]+/)
      .filter(Boolean);
  if (kind === 'jira')
    return {
      kind,
      ...where,
      site: v('site'),
      space: v('space'),
      label: v('label') || undefined,
      query: v('query') || undefined,
      actors: actors(),
      report: data.has('report') || undefined,
    };
  if (kind === 'github')
    return {
      kind,
      ...where,
      event: v('event') as GitHubSubscription['event'],
      match: v('match'),
      actors: actors(),
      post: data.has('post') || undefined,
    };
  const frequency = v('frequency') as Calendar['frequency'];
  const calendar: Calendar = { frequency, zone: v('zone'), time: v('time') };
  if (frequency === 'monthly') calendar.day = v('day') === 'last' ? 'last' : Number(v('day'));
  if (frequency === 'weekly') calendar.weekday = Number(v('weekday'));
  return {
    kind,
    ...where,
    title: v('title'),
    request: v('request'),
    mode: v('mode') as Schedule['mode'],
    calendar,
  };
}
