import type { Ports, Settings } from '@sacty/application/ports';
import { compareDecisions } from '@sacty/config/context';
import { systemSecret, systemSubscription } from '@sacty/config/secrets';
import type { Config } from '@sacty/contracts/config';
import type { OpenedStore } from '@sacty/contracts/store';
import { openBackend, openPublisher } from '@sacty/execution/backend';
import { createContexts } from '@sacty/integrations/contextgit';
import { createDefinitions } from '@sacty/integrations/definitions';
import { resolveImage, statedVersions } from '@sacty/integrations/environment';
import { createWiki } from '@sacty/integrations/pages/wiki';
import { createJira } from '@sacty/integrations/jira';
import { createGitHub } from '@sacty/integrations/github';
import { launchOperation } from '@sacty/execution/operations';
import { operationRunner } from '@sacty/integrations/operations/invoke';
import { createPages } from '@sacty/integrations/pages';
import { createProjects } from '@sacty/integrations/projects';
import { diffFor } from '@sacty/system/worktree';

import { gitRules, isShared } from './settings.js';
import { createSources } from './sources.js';

/** Connects the application to this host. Nothing is contacted and no secret is read before its use. */
export function createPorts(config: Config, store: OpenedStore): Ports {
  // A change of the file applies from the next start, so there is only one revision.
  const settings: Settings = { config, git: gitRules(config), revision: 0 };
  const github = createGitHub();
  // What may be read now and what is confirmed later depend on the same answer.
  const reading = { shared: isShared(config), secrets: systemSecret };
  return {
    store,
    proposalRecords: store.proposalRecords,
    settings: async () => settings,
    secrets: { resolve: systemSecret, subscription: systemSubscription },
    sources: createSources(github),
    statedVersions,
    diff: (base, delta, signal) => diffFor(base, delta, { signal }),
    contexts: createContexts(),
    projects: createProjects(reading),
    definitions: createDefinitions(reading),
    compareDecisions,
    images: { resolve: resolveImage },
    execution: {
      open: async (backend) => openBackend(backend, systemSecret),
      publisher: (backend) => openPublisher(backend, systemSecret),
    },
    github,
    wiki: createWiki(systemSecret),
    jira: createJira(systemSecret),
    operate: operationRunner(launchOperation(systemSecret)),
    pages: createPages(systemSecret),
    now: () => Date.now(),
  };
}
