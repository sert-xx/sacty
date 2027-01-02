import { isGrant } from '@sacty/domain/services';
import { Lens } from '@sacty/contracts/policy';
import type { Brief } from '@sacty/contracts/policy';
import type { DefinitionTexts, ProjectEdit } from '@sacty/contracts/project-edit';
import { ActionKind, FeedbackMode, TaskMode } from '@sacty/contracts/task';
import type {
  Action,
  ContextEdit,
  DevelopmentRequest,
  Feedback,
  KnowledgeRequest,
  LearnRequest,
  Lookup,
  NewInput,
  PagePreviewRequest,
  PagePublishRequest,
  PageReconcileRequest,
  PageReleaseRequest,
  SharingRequest,
} from '@sacty/contracts/task';
import { isRecipients } from '@sacty/domain/input/fields';
import { exact, oneOf, text } from '@sacty/domain/job/shape';
import { flag, integer, list } from '@sacty/domain/policy/shape';

// The fields that a client can send. Any other field is refused, so that nobody
// believes that a creator, a state or a command from a body has an effect.

const texts = list(text);
const isMode = oneOf(...Object.values(TaskMode));

export const isNewInput = exact<NewInput>(
  { project: text },
  {
    services: list(isGrant),
    title: text,
    request: text,
    criteria: texts,
    mode: isMode,
    context: text,
    backend: text,
    environment: text,
    lenses: list(oneOf(...Object.values(Lens))),
    from: texts,
    issue: integer,
    allowed_paths: texts,
    target: text,
    issue_url: text,
    preview: text,
    run: text,
    recipients: isRecipients,
  },
);

const isBrief = exact<Brief>(
  { goal: text, criteria: texts, approach: texts, excludes: texts, question: text },
  { parallel: flag },
);

export const isAction = exact<Action>(
  { kind: oneOf(...Object.values(ActionKind)), revision: integer },
  {
    note: text,
    mode: isMode,
    brief: isBrief,
    revision_paths: texts,
    criterion: text,
    replace: integer,
    implement_if_needed: flag,
    implement_now: flag,
  },
);

export const isLookup = exact<Lookup>({}, { ref: text, query: text, offset: integer, diff: flag });

export const isFeedback = exact<Feedback>(
  { revision: integer, ref: text, mode: oneOf(...Object.values(FeedbackMode)), reason: text },
  {},
);

export const isDevelopmentRequest = exact<DevelopmentRequest>(
  { revision: integer },
  { target: text, backend: text, environment: text, preview: text },
);

export const isLearnRequest = exact<LearnRequest>(
  { revision: integer, ref: text },
  { note: text, recipients: isRecipients },
);

export const isSharingRequest = exact<SharingRequest>({ revision: integer, mode: oneOf('stop', 'resume') }, {});

export const isPagePreviewRequest = exact<PagePreviewRequest>({ target: text }, {});

export const isPagePublishRequest = exact<PagePublishRequest>(
  { revision: integer, target: text, preview: text },
  {},
);

export const isPageReconcileRequest = exact<PageReconcileRequest>({ revision: integer, page_id: text }, {});

export const isPageReleaseRequest = exact<PageReleaseRequest>(
  { revision: integer, edition: text, stopped: flag, absent: flag },
  {},
);

export const isKnowledgeRequest = exact<KnowledgeRequest>(
  { revision: integer, layer: text, name: text },
  { ref: text, when: text, rule: text, preview: text },
);

export const isContextEdit = exact<ContextEdit>(
  { profile: text, layer: text, commit: text, file: text, text },
  { issue: integer, preview: text },
);

/** Neither the destination nor the person is a field, because a client decides about neither. */
export const isProjectEdit = exact<ProjectEdit>(
  { base: text, reason: text },
  {
    files: exact<DefinitionTexts>({}, { project: text, repositories: text }),
    restore: text,
    preview: text,
  },
);
