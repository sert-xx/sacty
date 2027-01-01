/** The part of the list that a task belongs to. */
export const StandingGroup = {
  /** A person has to decide, to answer or to repair something. */
  attention: 'attention',
  /** Sacty goes on by itself. */
  active: 'active',
  /** Something has arrived. Only `delivered` and `merged` tell of a success. */
  result: 'result',
  /** Ended without a result: canceled here, or its pull request was closed without a merge. */
  closed: 'closed',
} as const;
export type StandingGroup = (typeof StandingGroup)[keyof typeof StandingGroup];

/** Why a task without a pull request under review waits for a person. */
type WaitCode =
  | 'question'
  /** A worker could not do a part of the work. */
  | 'unmet'
  | 'proposal'
  /** Conditions can be set or corrected on this same task before approval. */
  | 'work_conditions'
  /** The proposal can only lead to a change as the source of a new request. */
  | 'proposal_only'
  /** The change is approved here, not on GitHub. */
  | 'change_ready'
  /** Only the operator can add the missing check. */
  | 'needs_check'
  /** The same attempt would end the same way, so a person has to say what to change. */
  | 'direction'
  | 'failed'
  /** The settings in force no longer permit the task. */
  | 'permission'
  /** The environment of an attempt is still there. */
  | 'cleanup'
  | 'paused'
  /** A person has stopped the version. Nothing may suggest its approval or its merge. */
  | 'held'
  | 'publish_failed'
  /** Nobody knows whether GitHub has the version. */
  | 'publish_unconfirmed'
  | 'page_unconfirmed'
  /**
   * People merged the version before this revision, so the pull request cannot take it.
   * `active` while the work on the revision still goes on.
   */
  | 'previous_merged'
  /** Stored by a later version of Sacty. */
  | 'unknown';

/** What the last look at the pull request of the published version leaves to a person. */
type PullCode =
  /** The last look has failed, or it has shown something unknown. */
  | 'pull_unconfirmed'
  | 'pull_changed'
  /** Closed without a merge. Nothing waits for a person, so the group is `closed` as well. */
  | 'pull_closed'
  /** A repair is proposed, and the pull request does not have it. `active` if it starts by itself. */
  | 'pull_fix'
  /** The review leaves something to a person, or people have written what it does not cover. */
  | 'pull_attention'
  | 'review_incomplete'
  /** No draft any more, so Sacty neither reviews nor repairs it. */
  | 'pull_undrafted'
  /** Without a review of this version, and it is not certain that one begins by itself. */
  | 'pull_unreviewed'
  | 'ci_failed'
  // The review has found nothing in all of the following.
  /** Some posts could not be read or confirmed. */
  | 'posts_unconfirmed'
  | 'ci_pending'
  | 'ci_unknown'
  | 'ci_none'
  /** The checks have passed as well. It is no approval. */
  | 'pull_ready';

type ActiveCode =
  | 'working'
  /** Published. The first look, or the review that it begins by itself, is still to come. */
  | 'pull_created'
  /** Neither the version nor the pull request changes meanwhile. */
  | 'pull_reviewing'
  /** The pull request still has the version before. */
  | 'revising'
  | 'publishing';

type EndCode =
  | 'delivered'
  /** GitHub has shown the merge of exactly the published version. */
  | 'merged'
  /** Approved here. Whether it is published or taken as a patch is up to a person. */
  | 'approved'
  /** Approved here before the publication. Nobody follows the pull request, so a merge stays unknown. */
  | 'published'
  | 'canceled';

export type StandingCode = WaitCode | PullCode | ActiveCode | EndCode;

/**
 * What a task waits for now, in the list and in the detail alike. It comes from the
 * stored facts of the task alone and quotes none of its content. It permits nothing:
 * only the `actions` of the detail tell what a person can do.
 */
export interface Standing {
  /** Enough to place a task whose code the client does not know. */
  group: StandingGroup;
  code: StandingCode;
}
