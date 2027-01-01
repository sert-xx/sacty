import type {
  GitHubSubscription,
  JiraSite,
  JiraSubscription,
  Match,
  Ticket,
} from '@sacty/contracts/automation';
export interface Feed {
  /** Return all pages or fail. A partial read must never advance a cursor. */
  list(github: string, rule: GitHubSubscription, since: number, signal?: AbortSignal): Promise<Match[]>;
}
export interface Jira {
  search(site: JiraSite, rule: JiraSubscription, signal?: AbortSignal): Promise<Match[]>;
  read(site: JiraSite, keyOrId: string, signal?: AbortSignal): Promise<Ticket>;
  actor(site: JiraSite, signal?: AbortSignal): Promise<string>;
  find(
    site: JiraSite,
    id: string,
    message: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<string | undefined>;
  post(site: JiraSite, id: string, message: string, signal?: AbortSignal): Promise<void>;
}
