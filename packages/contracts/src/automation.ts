import type { Creator, Task, State } from './task.js';

export interface Calendar {
  frequency: 'daily' | 'weekly' | 'monthly';
  /** IANA time zone. Monday is 1, Sunday is 7. */
  zone: string;
  time: string;
  weekday?: number;
  day?: number | 'last';
}
export interface Destination {
  project: string;
  target?: string;
  backend?: string;
}
export interface Schedule extends Destination {
  kind: 'schedule';
  calendar: Calendar;
  title: string;
  request: string;
  mode: 'plan' | 'research' | 'ask' | 'epic' | 'inspect';
}
export interface GitHubSubscription extends Destination {
  kind: 'github';
  event: 'issue-label' | 'review-request' | 'pr-label';
  /** The label or requested user. */
  match: string;
  /** GitHub logins of the people who may apply the label or request the review. */
  actors: string[];
  post?: boolean;
}
export interface JiraSubscription extends Destination {
  kind: 'jira';
  site: string;
  /** Jira project key. */
  space: string;
  label?: string;
  query?: string;
  actors: string[];
  report?: boolean;
}
export type Subscription = Schedule | GitHubSubscription | JiraSubscription;
export interface TicketRequest extends Destination {
  site: string;
  ticket: string;
  report?: boolean;
  /** Confirmation after choosing a repository or starting a replacement for a canceled task. */
  receipt?: string;
  retry?: string;
}
export interface Match {
  /** Immutable identity inside the source. */
  id: string;
  key: string;
  url: string;
  title: string;
  actor: string;
  at: number;
  updated: number;
  eligible: boolean;
  reason?: string;
  fingerprint: string;
}
export interface Preview {
  source: string;
  digest: string;
  matches: Match[];
  upcoming: number[];
}
export interface Registration {
  subscription: Subscription;
  /** Confirms both the source and the rule, including its publication setting. */
  preview: string;
  past?: string[];
}
export interface Activity {
  at: number;
  key: string;
  status:
    | 'accepted'
    | 'skipped'
    | 'changed'
    | 'failed'
    | 'paused'
    | 'resumed'
    | 'checked'
    | 'posted'
    | 'reconciled'
    | 'waiting';
  detail: string;
  task?: string;
  actor?: Creator;
}
export interface Followed {
  id: string;
  key: string;
  task: string;
  /** Only the rule responsible for a new review may automatically send it. */
  own?: boolean;
  observed?: string;
  requested?: boolean;
  check_after?: number;
  checked_round?: number;
  quiet?: number;
  change?: TextChange;
}
export interface Rule {
  id: string;
  subscription: Subscription;
  source: string;
  registered: Creator;
  since: number;
  paused?: number;
  cursor: number;
  checked?: number;
  next_check?: number;
  /** A process that stops while claiming a slot leaves this exact occurrence recoverable. */
  claim?: { nonce: string; until: number; slot?: number; manual?: boolean; by?: Creator };
  latest?: string;
  last_slot?: number;
  /** Existing Jira tickets excluded during activation remain excluded after an unrelated edit. */
  excluded?: string[];
  changed_by_user?: number;
  delayed_slot?: number;
  interrupted?: string;
  pending: string[];
  seen: Record<string, string>;
  following: Followed[];
  history: Activity[];
  problem?: string;
}
export interface RuleView extends Rule {
  revision: number;
  upcoming: number[];
  state?: State;
}
export interface RuleAction {
  id: string;
  revision: number;
  action: 'pause' | 'resume' | 'run' | 'scan';
}
export interface TextChange {
  at: number;
  title: string;
  request: string;
}
export interface JiraSource {
  site: string;
  endpoint: string;
  id: string;
  key: string;
  url: string;
  author: string;
  updated: number;
  report?: boolean;
}
export interface Origin {
  kind: 'jira' | 'schedule' | 'github';
  rule?: string;
  slot?: number;
  actor?: string;
  ticket?: JiraSource;
  shortened?: boolean;
  change?: TextChange;
}
export interface Report {
  status: 'sending' | 'sent' | 'unknown' | 'refused' | 'deferred';
  checked?: number;
  problem?: string;
  at: number;
  key: string;
  message: string;
  actor: string;
  id?: string;
}
export interface TicketChoice {
  receipt: string;
  key: string;
  url: string;
  title: string;
  targets: string[];
}
export type TicketResult = { task: Task } | { choice: TicketChoice };
export interface Inbox {
  rules: RuleView[];
  errors?: string[];
  sites: { name: string; projects: string[]; report: boolean }[];
  choices: (TicketChoice & { project: string; site: string })[];
}
export interface Automation {
  inbox(signal?: AbortSignal): Promise<Inbox>;
  previewSubscription(input: Subscription, signal?: AbortSignal): Promise<Preview>;
  subscribe(input: Registration, by: Creator, signal?: AbortSignal): Promise<RuleView>;
  changeRule(input: RuleAction, by: Creator, signal?: AbortSignal, scope?: 'schedule'): Promise<RuleView>;
  poll(signal?: AbortSignal): Promise<Inbox>;
  importTicket(input: TicketRequest, by: Creator, signal?: AbortSignal): Promise<TicketResult>;
  confirmReport(
    id: string,
    revision: number,
    by: Creator,
    signal?: AbortSignal,
    missing?: boolean,
  ): Promise<Task>;
  retryIssue(id: string, revision: number, by: Creator, signal?: AbortSignal): Promise<Task>;
}
export interface JiraSite {
  link_write?: boolean;
  edition: 'cloud' | 'data-center';
  url: string;
  projects: string[];
  /** Credentials belong to control or its dedicated loopback intermediary. */
  token?: string;
  proxy?: string;
  email?: string;
  acceptance?: string;
  spaces?: string[];
  report?: boolean;
}
export interface Ticket {
  id: string;
  key: string;
  url: string;
  title: string;
  request: string;
  author: string;
  updated: number;
  criteria: string[];
}
export interface PendingChoice {
  input: TicketRequest;
  ticket: Ticket;
  endpoint: string;
  by: Creator;
  targets: string[];
  rule?: string;
  actor?: string;
}
