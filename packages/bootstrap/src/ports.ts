import type { Ports, Settings } from '@sacty/application/ports';
import { compareDecisions } from '@sacty/config/context';
import { systemSecret, systemSubscription } from '@sacty/config/secrets';
import type { Config } from '@sacty/contracts/config';
import type { Store } from '@sacty/contracts/store';
import { openBackend, openPublisher } from '@sacty/execution/backend';
import { createContexts } from '@sacty/integrations/contextgit';
import { resolveImage, statedVersions } from '@sacty/integrations/environment';
import { createGitHub } from '@sacty/integrations/github';
import { createPages } from '@sacty/integrations/pages';
import { createProjects } from '@sacty/integrations/projects';
import { diffFor } from '@sacty/system/worktree';

import { gitRules, isShared } from './settings.js';
import { createSources } from './sources.js';

/** Connects the application to this host. Nothing is contacted and no secret is read before its use. */
export function createPorts(config: Config, store: Store): Ports {
  // A change of the file applies from the next start, so there is only one revision.
  const settings: Settings = { config, git: gitRules(config), revision: 0 };
  const github = createGitHub();
  return {
    store,
    settings: async () => settings,
    secrets: { resolve: systemSecret, subscription: systemSubscription },
    sources: createSources(github),
    statedVersions,
    diff: (base, delta, signal) => diffFor(base, delta, { signal }),
    contexts: createContexts(),
    // What may be read now and what is confirmed later depend on the same answer.
    projects: createProjects({ shared: isShared(config), secrets: systemSecret }),
    compareDecisions,
    images: { resolve: resolveImage },
    execution: {
      open: async (backend) => openBackend(backend, systemSecret),
      publisher: (backend) => openPublisher(backend, systemSecret),
    },
    github,
    pages: createPages(systemSecret),
    now: () => Date.now(),
  };
}
