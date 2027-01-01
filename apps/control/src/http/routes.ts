import { isAuditAction } from '@sacty/domain/audit/input';
import { RequestError } from './reply.js';
import { isReassignment } from '@sacty/domain/staffing';
import { isOperationRequest, isOperationDecision } from '@sacty/domain/operations';
import { bundleRoutes } from './bundles.js';
import { automationRoutes } from './automation.js';
import { reviewRoutes } from './reviews.js';
import type { ConsoleService, Service } from '@sacty/application/service';

import {
  isAction,
  isContextEdit,
  isDevelopmentRequest,
  isFeedback,
  isKnowledgeRequest,
  isLearnRequest,
  isLookup,
  isNewInput,
  isPagePreviewRequest,
  isPagePublishRequest,
  isPageReconcileRequest,
  isPageReleaseRequest,
  isProjectEdit,
  isSharingRequest,
} from './bodies.js';
import { createCatalog } from './catalog.js';
import { trackChecks } from './checks.js';
import { json, plain } from './reply.js';
import { queryGroup, queryPosition, queryValue, readJson, requestKey } from './request.js';
import type { Call, Routes } from './router.js';

/** The number of recent tasks in the list. */
const maxRows = 500;
/** The text of a whole document, which JSON can make longer. */
const maxDocument = 320 * 1024;
/** Both files of a definition, each of which can be as long as a document. */
const maxDefinition = 2 * maxDocument;

/**
 * Every operation of the console. The caller has already been authenticated,
 * and for /api/admin/ also by the additional token.
 */
export function createRoutes(service: ConsoleService, manage: boolean): Routes {
  const checks = trackChecks(service);
  return {
    ...reviewRoutes(service),
    ...automationRoutes(service),
    ...bundleRoutes(service),
    'GET /api/tasks/{}/audit': async ({ name, query, signal }) => {
      const value = queryValue(query, 'delivery');
      if (query.has('delivery') && !/^[1-9][0-9]{0,14}$/.test(value))
        throw new RequestError(400, '確認する納品版を指定してください');
      return json(200, (await service.audit(name, value ? Number(value) : undefined, signal)) ?? null);
    },
    'POST /api/tasks/{}/audit': async ({ name, request, creator, signal }) =>
      json(200, await service.assess(name, await readJson(request, isAuditAction), creator, signal)),
    'GET /api/operations': async ({ signal }) => json(200, await service.operations(signal)),
    'POST /api/operations': async ({ request, creator, signal }) => {
      const key = requestKey(request, true);
      return json(
        201,
        await service.startOperation(await readJson(request, isOperationRequest), key, creator, signal),
      );
    },
    'POST /api/tasks/{}/operation': async ({ name, request, creator, signal }) =>
      json(
        200,
        await service.decideOperation(name, await readJson(request, isOperationDecision), creator, signal),
      ),
    'POST /api/tasks/{}/reassign': async ({ request, creator, signal, name }) =>
      json(200, await service.reassign(name, await readJson(request, isReassignment), creator, signal)),
    'GET /api/me': async ({ creator }) => json(200, creator),
    'GET /api/catalog': async ({ signal }) => {
      const { config, git } = await service.current(signal);
      return json(200, createCatalog(config, manage, { git, checks: checks.latest }));
    },
    // Reads Git with the access of the operator, but only for a registered name.
    'GET /api/projects/{}/preview': async ({ name, signal }) =>
      json(200, await checks.preview(name, within(signal, 90_000))),
    'GET /api/projects/{}/survey': async ({ name, query, signal }) => {
      const target = queryValue(query, 'target') || undefined;
      const backend = queryValue(query, 'backend') || undefined;
      return json(200, await service.survey(name, within(signal, 90_000), target, backend));
    },
    'GET /api/contexts/{}': async ({ name, query, signal }) =>
      json(200, await service.projectContext(queryValue(query, 'project'), name, signal)),

    'GET /api/tasks': async ({ signal }) => json(200, await service.rows(maxRows, signal)),
    // Beside the tasks and not below them, where a name stands for one task.
    'GET /api/older-tasks': async ({ query, signal }) =>
      json(200, await service.olderRows(queryPosition(query), queryGroup(query), signal)),
    'POST /api/tasks': async ({ request, creator, signal }) => {
      const key = requestKey(request);
      const input = await readJson(request, isNewInput);
      return json(201, await service.create(input, key, creator, within(signal, 120_000)));
    },
    'GET /api/tasks/{}': async ({ name, signal }) => json(200, await service.detail(name, signal)),
    'POST /api/tasks/{}/actions': async ({ name, request, creator, signal }) => {
      const action = await readJson(request, isAction);
      return json(
        200,
        await service.act(name, action, creator, action.kind === 'approve' ? within(signal, 120_000) : signal),
      );
    },
    'GET /api/tasks/{}/diff': async (call) => plain(await readPatch(service, call, false)),
    'GET /api/tasks/{}/patch': async (call) => {
      const file = `sacty-v2-${call.name.slice(0, 12)}.patch`;
      const patch = await readPatch(service, call, true);
      return plain(patch, { 'Content-Disposition': `attachment; filename="${file}"` });
    },
    'GET /api/tasks/{}/context': async ({ name, signal }) =>
      json(200, await service.snapshotContext(name, signal)),
    'GET /api/tasks/{}/context/changes': async ({ name, signal }) =>
      json(200, await service.decisionChanges(name, signal)),
    // The search terms can come from a log. In a body, they stay out of the logs of a proxy.
    'POST /api/tasks/{}/recall': async ({ name, request, signal }) => {
      const lookup = await readJson(request, isLookup);
      return json(200, await service.recall(name, lookup, signal));
    },
    'POST /api/tasks/{}/feedback': async ({ name, request, creator, signal }) => {
      const feedback = await readJson(request, isFeedback);
      return json(200, await service.annotate(name, feedback, creator, signal));
    },
    'POST /api/tasks/{}/develop': async ({ name, request, creator, signal }) => {
      const conditions = await readJson(request, isDevelopmentRequest);
      return json(200, await service.develop(name, conditions, creator, within(signal, 120_000)));
    },
    'POST /api/tasks/{}/learn': async ({ name, request, creator, signal }) => {
      const key = requestKey(request);
      const learn = await readJson(request, isLearnRequest);
      return json(201, await service.learn(name, learn, key, creator, signal));
    },

    'POST /api/tasks/{}/pages/preview': async ({ name, request, signal }) => {
      const { target } = await readJson(request, isPagePreviewRequest);
      return json(200, await service.previewPage(name, target, signal));
    },
    'POST /api/tasks/{}/pages/publish': async ({ name, request, creator, signal }) => {
      const { revision, target, preview } = await readJson(request, isPagePublishRequest);
      return json(200, await service.publishPage(name, revision, target, preview, creator, signal));
    },
    'POST /api/tasks/{}/pages/reconcile': async ({ name, request, creator, signal }) => {
      const { revision, page_id } = await readJson(request, isPageReconcileRequest);
      return json(200, await service.reconcilePage(name, revision, page_id, creator, signal));
    },
    'POST /api/tasks/{}/pages/release': async ({ name, request, creator, signal }) => {
      const release = await readJson(request, isPageReleaseRequest);
      return json(200, await service.releasePage(name, release, creator, signal));
    },

    'GET /api/artifacts/{}': async ({ name, signal }) => json(200, await service.artifact('', name, signal)),
    'POST /api/artifacts/{}/sharing': async ({ name, request, creator, signal }) => {
      const { revision, mode } = await readJson(request, isSharingRequest);
      return json(200, await service.sharing(name, revision, mode, creator, signal));
    },

    'GET /api/admin/contexts/{}': async ({ name, signal }) =>
      json(200, await service.contextFiles(name, signal)),
    'POST /api/admin/context-edit': async ({ request, signal }) => {
      const edit = await readJson(request, isContextEdit, maxDocument);
      return json(200, await service.editContext(edit, signal));
    },
    'GET /api/admin/projects/{}/settings': async ({ name, signal }) =>
      json(200, await service.projectSettings(name, within(signal, 90_000))),
    // Needs no key. A confirmed change that is sent again finds its pull request by the preview.
    'POST /api/admin/projects/{}/settings': async ({ name, request, creator, signal }) => {
      const edit = await readJson(request, isProjectEdit, maxDefinition);
      return json(200, await service.editProject(name, edit, creator, within(signal, 120_000)));
    },
    'POST /api/admin/tasks/{}/knowledge': async ({ name, request, creator, signal }) => {
      const knowledge = await readJson(request, isKnowledgeRequest);
      return json(200, await service.proposeKnowledge(name, knowledge, creator, signal));
    },
  };
}

/** With the digest of the displayed version, a newer version is a conflict. */
function readPatch(service: Service, { name, query, signal }: Call, deliver: boolean): Promise<string> {
  const digest = queryValue(query, 'digest');
  return digest === '' ? service.patch(name, deliver, signal) : service.patchAt(name, deliver, digest, signal);
}

function within(signal: AbortSignal, timeoutMs: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}
