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
