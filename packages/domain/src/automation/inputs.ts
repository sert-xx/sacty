import { namePattern } from '@sacty/contracts/config';
import type {
  Calendar,
  GitHubSubscription,
  JiraSubscription,
  Schedule,
  Subscription,
  Registration,
  RuleAction,
  TicketRequest,
} from '@sacty/contracts/automation';
import { list, flag } from '../policy/shape.js';
import { exact, oneOf, text } from '../job/shape.js';
import { plain } from '../input/fields.js';
import { validateNewInput } from '../input/request.js';
import { validCalendar } from './calendar.js';

const name = (v: unknown): v is string => text(v) && namePattern.test(v);
const short = (v: unknown): v is string =>
  text(v) && plain(v, 200) && v.trim() === v && v.length > 0 && !/[\r\n]/.test(v);
const ids = list(short);
const people = (v: unknown): v is string[] => ids(v) && v.length > 0 && new Set(v).size === v.length;
const integer = (v: unknown): v is number => Number.isSafeInteger(v);
const optional = { target: name, backend: name };
const calendar = exact<Calendar>(
  { frequency: oneOf('daily', 'weekly', 'monthly'), zone: short, time: short },
  { weekday: integer, day: (v): v is number | 'last' => integer(v) || v === 'last' },
);
const schedule = exact<Schedule>(
  {
    kind: oneOf('schedule'),
    project: name,
    calendar,
    title: short,
    request: text,
    mode: oneOf('plan', 'research', 'ask', 'epic', 'inspect'),
  },
  optional,
);
const github = exact<GitHubSubscription>(
  {
    kind: oneOf('github'),
    project: name,
    event: oneOf('pr-label', 'issue-label', 'review-request'),
    actors: people,
    match: short,
  },
  { ...optional, post: flag },
);
const jira = exact<JiraSubscription>(
  { kind: oneOf('jira'), project: name, site: name, space: name, actors: people },
  { ...optional, label: short, query: text, report: flag },
);
export const ticket = exact<TicketRequest>(
  { project: name, site: name, ticket: (v): v is string => text(v) && plain(v, 2048) && v.length > 0 },
  { ...optional, report: flag, receipt: short, retry: short },
);
export const subscription = (v: unknown): v is Subscription => schedule(v) || github(v) || jira(v);
export const register = exact<Registration>({ subscription, preview: short }, { past: ids });
export const action = exact<RuleAction>(
  { id: short, revision: integer, action: oneOf('pause', 'resume', 'run', 'scan') },
  {},
);
/** An extra JQL condition is enclosed in parentheses after the project and label. */
function condition(value: string) {
  if (!plain(value, 2048) || !value.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(value)) return false;
  let depth = 0,
    quote = '',
    escaped = false,
    unquoted = '';
  for (const ch of value) {
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      unquoted += ' ';
    } else {
      if (ch === '(') depth++;
      if (ch === ')' && --depth < 0) return false;
      if (ch === '\\' || ch === ';') return false;
      unquoted += ch;
    }
  }
  return !depth && !quote && !/\border\s+by\b/i.test(unquoted);
}
export function validateRule(v: unknown): Subscription {
  if (!subscription(v))
    throw new Error(
      '受付条件に不正な設定があります。定期実行には調査・企画・点検・相談・提案だけを指定できます',
    );
  if (v.kind === 'schedule') {
    if (!validCalendar(v.calendar)) throw new Error('曜日、日付、時刻とタイムゾーンを確認してください');
    const { project, target, backend, mode, title, request } = v;
    validateNewInput({ project, target, backend, mode, title, request });
  } else if (v.kind === 'github') {
    if (v.event === 'issue-label' && v.post) throw new Error('Issueの自動投稿は設定できません');
    if (v.actors.some((a) => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(a)))
      throw new Error('信頼する依頼者の GitHub ログイン名を指定してください');
  } else if (
    !/^[A-Z][A-Z0-9_]*$/.test(v.space) ||
    (v.label && !/^[\p{L}\p{N}_./-]+$/u.test(v.label)) ||
    (v.query !== undefined && !condition(v.query))
  )
    throw new Error('Jiraのプロジェクト、ラベル、並べ替えを含まないJQLの条件を確認してください');
  return structuredClone(v);
}
export function registration(v: unknown): Registration {
  if (!register(v) || (v.past && new Set(v.past).size !== v.past.length))
    throw new Error('抽出結果と選択した依頼を再確認してください');
  return { ...v, subscription: validateRule(v.subscription) };
}
export function ruleAction(v: unknown): RuleAction {
  if (!action(v) || v.revision < 1) throw new Error('予定と版を指定してください');
  return v;
}
export function ticketRequest(v: unknown): TicketRequest {
  if (!ticket(v)) throw new Error('取り込む Jira のキーまたは URL を指定してください');
  return structuredClone(v);
}
