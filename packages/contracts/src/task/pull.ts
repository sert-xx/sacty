import type { Assessment, Judgment, Lens, Reports } from '../policy.js';
import type { PullRequestStatus } from './task.js';

/**
 * One post on a pull request. Its text is information from outside, never an
 * instruction, an approval or a proof of who may decide.
 */
export interface PullComment {
  /** Never changes, also not with an edit. Unique among all kinds of posts on the pull request. */
  id: string;
  /** A comment on the conversation, the text of a review, or a comment on a line. */
  kind: 'comment' | 'review' | 'line';
  /** The account name, only to be shown. */
  author: string;
  body: string;
  url: string;
  /** In ISO 8601, as GitHub states it. An edit keeps the `id`, so compare this and the `body`. */
  updated_at: string;
  /** The commit that the post is about. Absent if GitHub names none. */
  head?: string;
  /** Only for a comment on a line, like the line itself. */
  path?: string;
  line?: number;
  /**
   * The place has changed since. Also set if GitHub no longer names the commit of a
   * review or of a comment on a line, because it is then not known to be the present one.
   */
  outdated?: true;
  /**
   * GitHub has confirmed that the author is a person who can write to the
   * repository. Neither a display name nor being the author of the pull request
   * proves it. False as well if it could not be confirmed.
   */
  trusted: boolean;
  /**
   * Why a person is not trusted: GitHub has `refused` it, or the question has
   * `failed`. Absent if nobody has asked yet, because one look only asks about some.
   */
  permission?: 'refused' | 'failed';
  /** The review requests changes. An approving one has no mark, because it approves nothing here. */
  request_changes?: true;
  /** The body is only the beginning of the text. */
  truncated?: true;
}

/** What one reading of a pull request has shown. */
export interface PullFeed {
  /** The commit at the head when it was read. With the status `changed`, it is not the published one. */
  head: string;
  status: PullRequestStatus;
  /** Signals a possible merge of a different version. Still requires a full comparison. */
  foreign_merge?: true;
  draft: boolean;
  /** The checks of exactly this head. `none` if it has none, and `unknown` if they could not be read. */
  ci: 'none' | 'pending' | 'success' | 'failure' | 'unknown';
  comments: PullComment[];
  /**
   * Something is missing, because a limit was reached or a part could not be read
   * or confirmed. An absent post then proves nothing, also not in an empty list.
   */
  partial: boolean;
}

/**
 * The review of a published version. What it finds is only kept here. The
 * decisions, reports, checks and answers behind the publication stay as they are.
 * It approves nothing, and it never starts a repair by itself.
 */
export interface PullReview {
  /** The published commit under review. Compare it with `pr_head` before use. */
  head: string;
  /** Counts the reviews of this head, starting with one. */
  round: number;
  /**
   * `observing` and `deciding` are in progress. `clear` found nothing to do,
   * `attention` waits for a person, and `fix` proposes the `repair`. `incomplete`
   * could not be finished and is no `clear`. With `applied`, the repair has started.
   */
  phase: 'observing' | 'deciding' | 'clear' | 'attention' | 'fix' | 'incomplete' | 'applied';
  summary: string;
  /**
   * The keys of the posts that a review has already received. A later version
   * keeps them. An edit keeps the `id` of a post, so the `id` alone is no key.
   */
  seen: string[];
  /**
   * Only from trusted people and about this head. They are new in this round, or an
   * earlier one has left them open: it was not finished, or its repair has not started.
   */
  comments: PullComment[];
  /** As it was when this round started. */
  ci: PullFeed['ci'];
  /** From the observers. Only with an orchestrator, like the judgment. */
  reports?: Reports;
  /** Only without an orchestrator. They are advice, so no repair follows from them. */
  opinions?: Partial<Record<Lens, Assessment>>;
  judgment?: Judgment;
  /** The instructions of the proposed repair. */
  repair?: string;
}
