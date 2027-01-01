import type { AuditView } from '@sacty/contracts/audit';
import type { Service } from '@sacty/application/service';

import { invalid } from '../extra/arguments.js';
import type { RemoteClient } from './client.js';

/**
 * Lets the same commands work on a service over HTTP. The service identifies
 * whoever creates or changes something by the token, so the person given here
 * is not sent.
 */
export function createRemoteService(client: RemoteClient): Service {
  return {
    audit: async (id, delivery, signal) =>
      (await client.call<AuditView | null>(
        'tasks/' + segment(id) + '/audit' + (delivery === undefined ? '' : '?delivery=' + delivery),
        signal,
      )) ?? undefined,
    assess: async (id, body, _creator, signal) =>
      client.call('tasks/' + segment(id) + '/audit', signal, { body }),
    operations: async (signal) => client.call('operations', signal),
    startOperation: async (body, key, _creator, signal) => client.call('operations', signal, { body, key }),
    decideOperation: async (id, body, _creator, signal) =>
      client.call('tasks/' + segment(id) + '/operation', signal, { body }),
    reassign: async (id, body, _creator, signal) =>
      client.call('tasks/' + segment(id) + '/reassign', signal, { body }),
    startBundle: async (body, key, _creator, signal) => client.call('bundles', signal, { body, key }),
    approveBundle: async (id, body, _creator, signal) =>
      client.call('tasks/' + segment(id) + '/bundle-approve', signal, { body }),
    retryCombination: async (id, revision, name, _creator, signal) =>
      client.call('tasks/' + segment(id) + '/combination-retry', signal, { body: { revision, name } }),
    create: async (input, key, _creator, signal) => client.call('tasks', signal, { body: input, key }),
    learn: async (id, request, key, _creator, signal) =>
      client.call(`tasks/${segment(id)}/learn`, signal, { body: request, key }),
    survey: async (project, signal, target, backend) => {
      const choices = Object.entries({ target, backend }).flatMap(([name, value]) =>
        value === undefined ? [] : [`${name}=${segment(value)}`],
      );
      const query = choices.length === 0 ? '' : `?${choices.join('&')}`;
      return client.call(`projects/${segment(project)}/survey${query}`, signal);
    },

    diagnoseRepository: async (project, target, signal) =>
      client.call(
        'projects/' + segment(project) + '/github' + (target ? '?target=' + segment(target) : ''),
        signal,
      ),
    inbox: async (signal) => client.call('inbox', signal),
    poll: async (signal) => client.call('intake/poll', signal, { body: {} }),
    subscribe: async (body, _by, signal) =>
      client.call(body.subscription.kind === 'schedule' ? 'schedules' : 'admin/intake', signal, { body }),
    previewSubscription: async (body, signal) =>
      client.call(body.kind === 'schedule' ? 'intake/preview' : 'admin/intake/preview', signal, { body }),
    changeRule: async (body, _by, signal) =>
      client.call(client.administrative ? 'admin/intake/action' : 'intake/action', signal, { body }),
    retryIssue: async (id, revision, _by, signal) =>
      client.call('tasks/' + segment(id) + '/issue-retry', signal, { body: { revision } }),
    importTicket: async (body, _by, signal) => client.call('jira', signal, { body }),
    confirmReport: async (id, revision, _by, signal, missing) =>
      client.call('tasks/' + segment(id) + (missing ? '/jira-resend' : '/jira-report'), signal, {
        body: { revision },
      }),
    reviewPull: async (body, _by, signal) => client.call('reviews', signal, { body }),
    refreshReview: async (id, revision, _by, signal) =>
      client.call('tasks/' + segment(id) + '/review-refresh', signal, { body: { revision } }),
    postReview: async (id, body, _by, signal) =>
      client.call('tasks/' + segment(id) + '/review-post', signal, { body }),
    reconcileReview: async (id, revision, _by, signal) =>
      client.call('tasks/' + segment(id) + '/review-reconcile', signal, { body: { revision } }),
    repairPull: async (id, body, _by, signal) =>
      client.call('tasks/' + segment(id) + '/review-repair', signal, { body }),
    stopReviewPost: async (id, revision) =>
      client.call('tasks/' + segment(id) + '/review-stop', undefined, { body: { revision } }),
    collectRepair: async (id, revision, digest) =>
      client.call('tasks/' + segment(id) + '/repair-patch', undefined, { body: { revision, digest } }),
    appendRepair: async (id, revision, digest, _by, signal) =>
      client.call('tasks/' + segment(id) + '/repair-append', signal, { body: { revision, digest } }),
    develop: async (id, request, _by, signal) =>
      client.call(`tasks/${segment(id)}/develop`, signal, { body: request }),
    act: async (id, action, _by, signal) =>
      client.call(`tasks/${segment(id)}/actions`, signal, { body: action }),

    // The service determines the number of rows.
    rows: async (_limit, signal) => client.call('tasks', signal),
    detail: async (id, signal) => client.call(`tasks/${segment(id)}`, signal),
    recall: async (id, lookup, signal) => client.call(`tasks/${segment(id)}/recall`, signal, { body: lookup }),
    annotate: async (id, feedback, _by, signal) =>
      client.call(`tasks/${segment(id)}/feedback`, signal, { body: feedback }),
    sharing: async (ref, revision, mode, _by, signal) =>
      client.call(`artifacts/${segment(ref)}/sharing`, signal, { body: { revision, mode } }),

    previewProject: async (project, signal) => client.call(`projects/${segment(project)}/preview`, signal),
    projectContext: async (project, context, signal) => {
      const query = project === '' ? '' : `?project=${segment(project)}`;
      return client.call(`contexts/${segment(context)}${query}`, signal);
    },
    snapshotContext: async (id, signal) => client.call(`tasks/${segment(id)}/context`, signal),
    decisionChanges: async (id, signal) => client.call(`tasks/${segment(id)}/context/changes`, signal),
    proposeKnowledge: async (id, request, _by, signal) =>
      client.call(`admin/tasks/${segment(id)}/knowledge`, signal, { body: request }),
    editContext: async (edit, signal) => client.call('admin/context-edit', signal, { body: edit }),
    projectSettings: async (project, signal) =>
      client.call(`admin/projects/${segment(project)}/settings`, signal),
    editProject: async (project, edit, _by, signal) =>
      client.call(`admin/projects/${segment(project)}/settings`, signal, { body: edit }),

    get: unavailable,
    list: unavailable,
    comparisons: unavailable,
    patch: unavailable,
    patchAt: unavailable,
    artifact: unavailable,
    current: unavailable,
    contextFiles: unavailable,
    previewPage: unavailable,
    publishPage: unavailable,
    reconcilePage: unavailable,
    releasePage: unavailable,
    step: unavailable,
    work: unavailable,
  };
}

async function unavailable(): Promise<never> {
  throw invalid('この操作は遠隔 CLI では使えません。画面かサービス側の CLI を使ってください');
}

/** Names, IDs and references never need an encoding. Anything else could lead to another route. */
function segment(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.@-]*$/.test(value)) {
    throw invalid('ID または名前を確認してください');
  }
  return value;
}
