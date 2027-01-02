import type {
  AddedChecks,
  ChangeCheck,
  Comparison,
  Context,
  Database,
  DefaultsInput,
  Environment,
  GitAccess,
  GitFeatures,
  NamedInspection,
  TargetFeatures,
  GitLayer,
  Inspection,
  LocalGuidance,
  PageTarget,
  Project,
  References,
} from '@sacty/contracts/config';

import type { AuthFields } from '../secrets.js';
import type { BackendFields } from './backend.js';
import type { contextStages } from './context.js';
import { complete, entries, explicit, fields, flag, integer, list, named, oneOf, text } from './decode.js';
import type { Decoder } from './decode.js';

export type DatabaseFields = { [Field in keyof Database]: string };
export interface ProviderFields {
  auth: AuthFields;
}

/** The settings as they were written, before any default or rule applies. */
import { registration } from './operation.js';
import type { Registration } from '@sacty/contracts/operations';
import type { ApiSite } from '@sacty/contracts/services';
import type { JiraSite } from '@sacty/contracts/automation';
export interface Settings {
  services: Record<string, ApiSite>;
  operations: Record<string, Registration>;
  jira: Record<string, JiraSite>;
  version: number;
  database: DatabaseFields;
  defaults: DefaultsInput;
  projects: Record<string, Partial<Project>>;
  git_access: GitAccess;
  contexts: Record<string, Context>;
  environments: Record<string, Environment>;
  providers: Record<string, ProviderFields>;
  backends: Record<string, BackendFields>;
}

const texts = list(text);
const commands = list(texts);

const database = complete(fields<DatabaseFields>({ driver: text, dsn: text }), { driver: '', dsn: '' });

// A blank switch must not be read as its default.
const defaults = explicit(
  fields<DefaultsInput>({
    context: text,
    backend: text,
    timeout_seconds: integer,
    concurrency: integer,
    max_reworks: integer,
    orchestration: flag,
  }),
  'orchestration',
);

const comparison = complete(fields<Comparison>({ command: texts, input: text }), { command: [], input: '' });

const inspection = complete(fields<Inspection>({ check: integer, title: text, scope: text, impact: text }), {
  check: 0,
  title: '',
  scope: '',
  impact: '',
});

const pageFields = fields<PageTarget>({
  provider: oneOf('confluence', 'notion'),
  title: text,
  parent: text,
  site: text,
  space: text,
  email: text,
  secret: text,
  mock_url: text,
});

const page: Decoder<PageTarget> = (node, path) => {
  const { provider, ...found } = pageFields(node, path);
  if (provider === undefined) throw new Error(`${path}.provider に公開先の種類を指定してください`);
  return {
    provider,
    title: '',
    parent: '',
    site: '',
    space: '',
    email: '',
    secret: '',
    mock_url: '',
    ...found,
  };
};

// An omitted range selects everything, so a blank one must not count as omitted.
const project = explicit(
  fields<Project>({
    source: oneOf('local', 'github', 'notes'),
    path: text,
    branch: text,
    github: text,
    checks: commands,
    source_paths: texts,
    allowed_paths: texts,
    max_files: integer,
    max_lines: integer,
    contexts: texts,
    backends: texts,
    environments: texts,
    comparison,
    inspections: list(inspection),
    pages: named(page),
    discovery: flag,
    collect_failures: flag,
    overlap_observations: flag,
    carry_corrections: flag,
  }),
  'source_paths',
  'allowed_paths',
);

/** Texts by a host or a URL. An error gives the position, because a URL can hold a token. */
const addressed: Decoder<Record<string, string>> = (node, path) =>
  Object.fromEntries(
    entries(node, path).map(([key, value], index) => [key, text(value, `${path} の ${index + 1} 件目`)]),
  );

// Without a reference, the current content is used instead of a commit, so a blank one is an error.
const localGuidance = explicit(
  complete(fields<LocalGuidance>({ repo: text, ref: text, path: text }), { repo: '' }),
  'repo',
  'ref',
  'path',
);

const namedInspection = complete(
  fields<NamedInspection>({ command: texts, title: text, scope: text, impact: text }),
  { command: [], title: '', scope: '', impact: '' },
);
const targetFeatures = complete(
  fields<TargetFeatures>({ repository: text, comparison, inspections: list(namedInspection) }),
  { repository: '' },
);
const gitFeatures = complete(
  fields<GitFeatures>({ url: text, profiles: named(targetFeatures), pages: named(page) }),
  { url: '' },
);

const addedChecks = complete(fields<AddedChecks>({ url: text, repository: text, checks: commands }), {
  url: '',
  repository: '',
  checks: [],
});

// An omitted list permits more than any written one, and omitted guidance leaves
// it to Git, so a blank one must not count as omitted.
const gitAccess = explicit(
  fields<GitAccess>({
    repositories: texts,
    github_hosts: texts,
    proposals: texts,
    directories: texts,
    credentials: addressed,
    checkouts: addressed,
    guidance: named(localGuidance),
    added_checks: named(named(addedChecks)),
    features: named(gitFeatures),
  }),
  'repositories',
  'guidance',
);

const references = fields<References>({ mcp: texts, services: texts, environments: texts });

const layer = complete(
  fields<GitLayer>({
    name: text,
    path: text,
    github: text,
    ref: text,
    directory: text,
    stage: oneOf('respond', 'plan', 'implement', 'review', 'decide'),
    decisions: flag,
    write: oneOf('direct', 'pull_request'),
  }),
  { name: '', ref: '' },
);

const context = fields<Context>({
  extends: texts,
  git: list(layer),
  allow: references,
  layers: texts,
  stages: fields<Record<(typeof contextStages)[number], string[]>>({
    respond: texts,
    plan: texts,
    implement: texts,
    review: texts,
    decide: texts,
  }),
});

const changeCheck = complete(fields<ChangeCheck>({ paths: texts, command: texts }), {
  paths: [],
  command: [],
});

const environment = complete(
  fields<Environment>({
    description: text,
    image: text,
    images: named(text),
    tools: named(text),
    context: text,
    requires: texts,
    checks: commands,
    selectable_checks: commands,
    checks_on_change: list(changeCheck),
    format: oneOf('biome'),
  }),
  { image: '' },
);

const auth = complete(
  fields<AuthFields>({
    mode: text,
    secret: text,
    auth_file: text,
    base_url: text,
    region: text,
    endpoint: text,
    mantle_path: text,
  }),
  { mode: '' },
);

const provider = complete(fields<ProviderFields>({ auth }), { auth: { mode: '' } });

const backend = complete(
  fields<BackendFields>({
    kind: text,
    image: text,
    memory_mib: integer,
    workspace: text,
    socket: text,
    namespace: text,
    kube_context: text,
    base_url: text,
    secret: text,
    network: text,
  }),
  { kind: '', image: '' },
);

/** Reads every setting by its name and type. Unknown names are errors. */
export const settings = explicit(
  fields<Settings>({
    version: integer,
    database,
    defaults,
    projects: named(project),
    git_access: gitAccess,
    operations: named(registration),
    services: named((node, path) => {
      const data = fields<ApiSite>({
        url: text,
        projects: texts,
        route: oneOf('standard', 'external', 'disabled'),
        proxy: text,
        token: text,
        email: text,
      })(node, path);
      if (!data.route)
        throw new Error(path + '.route に standard、external、disabled のいずれかを指定してください');
      return { url: '', projects: [], ...data, route: data.route };
    }),
    jira: named((node, path) => {
      const data = fields<JiraSite>({
        edition: oneOf('cloud', 'data-center'),
        url: text,
        token: text,
        projects: texts,
        spaces: texts,
        email: text,
        acceptance: text,
        report: flag,
      })(node, path);
      if (!data.edition) throw new Error(path + '.edition に cloud または data-center を指定してください');
      return { url: '', token: '', projects: [], ...data, edition: data.edition };
    }),
    contexts: named(context),
    environments: named(environment),
    providers: named(provider),
    backends: named(backend),
  }),
  'git_access',
);
