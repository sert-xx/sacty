import type { Stage } from './policy.js';
import type { Pricing } from './pricing.js';
import type { ProjectFault } from './project.js';

/** The format of every name that settings can register. */
export const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;

/** The number of verification commands that can run for one change. */
export const maxChecks = 8;

/** A size worth a notice. A hard limit only without an orchestrator. */
export const referenceFiles = 12;
export const referenceLines = 400;

/** The memory limit of a container if the backend does not specify one. */
export const defaultMemoryMiB = 2048;

/**
 * The resolved settings of an operator. A request can select an entry by its
 * name. It never supplies a command, a connection or a secret.
 */
export interface Config {
  version: 1;
  /** Only for the control process. Never return it from an API. */
  database?: Database;
  operations?: Record<string, import('./operations.js').Registration>;
  confluence?: Record<string, import('./services.js').ConfluenceSite>;
  jira?: Record<string, import('./automation.js').JiraSite>;
  defaults: Defaults;
  projects: Record<string, Project>;
  /** Git URLs by name. Each repository defines its own project, unlike those above. */
  registrations?: Record<string, string>;
  /** Names that cannot be used, such as one that is registered twice. They are in neither list. */
  registration_faults?: Record<string, ProjectFault>;
  git_access?: GitAccess;
  contexts?: Record<string, Context>;
  environments?: Record<string, Environment>;
  providers: Record<string, Provider>;
  /** Follows from the providers. The settings cannot define an agent. */
  agents: Record<string, Agent>;
  /** The same roles for the other provider. Only if the operator has connected both. */
  alternates?: Record<string, Agent>;
  backends?: Record<string, Backend>;
  /**
   * Only for the control process, and not from the settings file. Never return it
   * from an API or send it to a backend. It neither selects nor permits anything.
   */
  pricing?: Pricing;
}

export interface Database {
  /** Empty selects sqlite. */
  driver: '' | 'sqlite' | 'postgres' | 'mysql';
  /** A reference to the connection string. Empty for sqlite. */
  dsn: string;
}

/**
 * What registered projects may use from Git and from this host. The same rule
 * holds for definitions, guidance, its submodules and targets, and it is checked
 * before any connection. Never return it from an API.
 */
export interface GitAccess {
  /** DNS names of GitHub Enterprise Server installations. Permissions still come from repositories. */
  github_hosts?: string[];
  /**
   * URLs of repositories. One that ends with a slash permits everything below it.
   * If omitted, a registration only permits its own repository, and guidance on
   * the same host that can be read without a login. A service that several people
   * share has to state the list.
   */
  repositories?: string[];
  /**
   * URLs of registered repositories whose definition may be changed by a pull
   * request. None if omitted. Each entry is one repository, never everything below
   * an address, and it permits neither to read it nor any other change. A name that
   * is registered with another URL later does not take the permission along.
   */
  proposals?: string[];
  /** Directories on this host whose current content may serve as guidance. None if omitted. */
  directories?: string[];
  /** References to secrets by host, never the values. Each one is only sent to its own host. */
  credentials?: Record<string, string>;
  /** The local copy to work on, by the URL of its repository. */
  checkouts?: Record<string, string>;
  /**
   * Guidance on this host, by the name of a registration. It takes the place of
   * the guidance that the definition selects, and of nothing else. This is no
   * permission: the directories above have to cover it as well.
   */
  guidance?: Record<string, LocalGuidance>;
  /**
   * Checks for accepted tasks that lack one, by the name of a registration and
   * then of its target. Only an explicit recheck takes them over. A check that
   * every task needs belongs in the definition instead.
   */
  added_checks?: Record<string, Record<string, AddedChecks>>;
  /** Only the project registered at this URL may select these names. */
  features?: Record<string, GitFeatures>;
}

export interface GitFeatures {
  url: string;
  profiles?: Record<string, TargetFeatures>;
  pages?: Record<string, PageTarget>;
}

export interface TargetFeatures {
  repository: string;
  comparison?: Comparison;
  inspections?: NamedInspection[];
}

/** The position of a Git check may change. Only an exact argument list identifies the check. */
export interface NamedInspection extends Omit<Inspection, 'check'> {
  command: string[];
}

/**
 * A name can come to stand for another project or another repository. The checks
 * only hold while both URLs are those of the task. Neither one permits any access.
 */
export interface AddedChecks {
  /** The URL that is registered for the project. */
  url: string;
  /** The repository of the target. */
  repository: string;
  /** The latest ones last, because the checks of a task keep their positions. */
  checks: string[][];
}

/** Always in the format sacty-v1. The fields have the names that a definition uses for a repository. */
export interface LocalGuidance {
  /** An absolute path, or one that starts with "~/". Never return it from an API. */
  repo: string;
  /** A branch or a tag of the repository at this path. If omitted, the content as it is, committed or not. */
  ref?: string;
  /** Relative to the path above, which is used itself if omitted. */
  path?: string;
}

export interface Defaults {
  context: string;
  backend: string;
  agent: string;
  plan_agent: string;
  review_agent: string;
  /** Absent if fixed rules decide instead of an orchestrator. */
  orchestrator?: string;
  timeout_seconds: number;
  /** The number of attempts that run at the same time, over all tasks. */
  concurrency: number;
  max_reworks: number;
}

export type AgentDefaults = Pick<Defaults, 'agent' | 'plan_agent' | 'review_agent' | 'orchestrator'>;

/** What an operator can write as defaults. Agents are not part of it. */
export interface DefaultsInput extends Partial<Omit<Defaults, keyof AgentDefaults>> {
  /** Enabled if omitted. */
  orchestration?: boolean;
}

/** Gather only selects material while a task is prepared. It is never a default. */
export const AgentRole = {
  lead: 'lead',
  author: 'author',
  reviewer: 'reviewer',
  gather: 'gather',
} as const;
export type AgentRole = (typeof AgentRole)[keyof typeof AgentRole];

export type ProviderName = 'claude' | 'codex';

export interface Agent {
  provider: ProviderName;
  model?: string;
  reasoning_effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** Only for Claude Code. */
  max_turns?: number;
}

export interface Provider {
  auth: Auth;
}

export interface Auth {
  mode: 'subscription' | 'api-key' | 'bedrock' | 'openai-compatible' | 'runtime';
  /** A reference, never the value. Absent for a Codex subscription. */
  secret?: string;
  /** Only for a Codex subscription. */
  auth_file?: string;
  /** Only for an OpenAI compatible connection. */
  base_url?: string;
  /** Only for Bedrock, like the two fields below. */
  region?: string;
  endpoint?: 'runtime' | 'mantle';
  mantle_path?: '/v1' | '/openai/v1';
}

export interface Backend {
  kind: 'docker' | 'kubernetes' | 'manager' | 'http';
  image: string;
  /** Only for Docker and Kubernetes. */
  memory_mib?: number;
  /** All attempts of a task share one environment. */
  workspace?: 'task';
  /** Only for a manager on the same host. */
  socket?: string;
  /** Only for Kubernetes, like the context below. */
  namespace?: string;
  kube_context?: string;
  /** Only for a manager or HTTP. */
  base_url?: string;
  /** A reference, never the value. Only for HTTP. */
  secret?: string;
  /** Only for Docker. */
  network?: string;
}

export interface Project {
  /** Local if omitted. Notes have no repository, checks or changes. */
  source?: 'local' | 'github' | 'notes';
  /** Empty unless the source is local. */
  path: string;
  /** Empty for notes. */
  branch: string;
  /**
   * The repository as owner/name. New development for it leads to a draft pull
   * request, whose merge is the approval. Without it, the result is a patch.
   */
  github?: string;
  /** The arguments of each command. They are never passed to a shell. */
  checks: string[][];
  /** Paths that may be read. The whole project if omitted. */
  source_paths?: string[];
  /** Paths that may be edited. All readable paths if omitted. */
  allowed_paths?: string[];
  /** Zero if the operator did not set a limit, like the one below. */
  max_files: number;
  max_lines: number;
  /** Names that a request may select. Only the default if omitted. */
  contexts?: string[];
  backends?: string[];
  environments?: string[];
  comparison?: Comparison;
  inspections?: Inspection[];
  /** Only for the control process. Remove it before storing or sending a project. */
  pages?: Record<string, PageTarget>;
  discovery?: boolean;
  collect_failures?: boolean;
  overlap_observations?: boolean;
  /** Ask later decisions about every problem that this task adopted. */
  carry_corrections?: boolean;
}

/**
 * A trusted, read-only command in the project image. Nothing from an issue, a
 * review or a candidate becomes part of it.
 */
export interface Comparison {
  command: string[];
  /** Describes the accepted input. */
  input: string;
}

/** Marks a check as suitable for an inspection without changes. */
export interface Inspection {
  /** The one-based position in the checks of the project. */
  check: number;
  title: string;
  scope: string;
  impact: string;
}

/** Clients select it by its name. They never see the account or the secret. */
export interface PageTarget {
  provider: 'confluence' | 'notion';
  title: string;
  /** The ID of the parent page. */
  parent: string;
  /** Empty for Notion, like the space and the email. */
  site: string;
  space: string;
  email: string;
  /** A reference, never the value. Empty for a mock. */
  secret: string;
  /** A loopback address that replaces the real service. */
  mock_url: string;
}

/** Tools and checks under a name that means the same on every backend. */
export interface Environment {
  description?: string;
  /** For every backend that is not listed below. Empty if there is no such image. */
  image: string;
  /**
   * The image by the name of the backend. The settings of a task never have it,
   * because they already hold the image of their own backend.
   */
  images?: Record<string, string>;
  /**
   * The installed tools with their version, which is empty if it is not known.
   * Without this statement, it is unknown whether a tool is available.
   */
  tools?: Record<string, string>;
  context?: string;
  /** Files that identify a matching project. Never commands. */
  requires?: string[];
  /** They always run. */
  checks?: string[][];
  /** They only run if the definition of a project selects them. */
  selectable_checks?: string[][];
  checks_on_change?: ChangeCheck[];
  format?: 'biome';
}

/** Paths select a fixed command. They never supply a value for it. */
export interface ChangeCheck {
  /** Files or directories. A directory includes its descendants. */
  paths: string[];
  command: string[];
}

/** Rules from Git can narrow or explain an environment, but not define one. */
export interface EnvironmentRule {
  description?: string;
  requires?: string[];
  recipe?: 'prebuilt';
}

export interface Context {
  /** The names of the contexts to inherit, in order. */
  extends?: string[];
  git?: GitLayer[];
  /** The references that documents may use. */
  allow?: References;
  /** Directories that apply to every stage. */
  layers?: string[];
  /** Directories that are added for one stage. */
  stages?: Partial<Record<Stage, string[]>>;
}

/**
 * Belongs to the operator. A document inside the repository cannot change the
 * repository, the write policy or the allowed references.
 */
export interface GitLayer {
  name: string;
  /** A local repository, instead of GitHub. Never return it from an API. */
  path?: string;
  github?: string;
  /** A full reference or a commit. */
  ref: string;
  directory?: string;
  /** Every stage if omitted. */
  stage?: Stage;
  /** Whether the layer contains the decisions of projects. */
  decisions?: boolean;
  /** Read-only if omitted. */
  write?: 'direct' | 'pull_request';
}

export interface ContextVersion {
  name: string;
  decisions?: boolean;
  github?: string;
  /** Where the layer comes from. Absent if the settings define it. */
  origin?: 'git' | 'local' | 'builtin';
  /** The repository of such a layer, without credentials. Never a path on this host. */
  url?: string;
  ref: string;
  directory?: string;
  /** Empty for a directory as it was at that time and for a built-in layer. The digest identifies them. */
  commit: string;
  digest: string;
  stage?: Stage;
  /** Only those that the layer needed, including nested ones. */
  submodules?: SubmoduleVersion[];
}

export interface SubmoduleVersion {
  /** Relative to the root of the repository of the layer, also if it is nested. */
  path: string;
  /** Without credentials. */
  url: string;
  commit: string;
}

/** The files of one layer at a fixed commit. */
export interface GitDocument {
  version: ContextVersion;
  /** Text by path, relative to the directory of the layer. */
  files: Record<string, string>;
}

/** Names of external tools and services. A name does not grant access. */
export interface References {
  mcp?: string[];
  services?: string[];
  environments?: string[];
}

export interface Rule {
  /** Only a named rule can be replaced by a later layer. */
  name?: string;
  locked?: boolean;
  source: string;
  text: string;
}

export interface Skill {
  source: string;
  /** Empty if the skill is packed. */
  text: string;
  locked: boolean;
  /** What the skill says about its own use. Absent if that cannot be read. */
  description?: string;
  /** The pack has the directory of the skill, unchanged. A warning names every file that had to be left out. */
  packed?: true;
}

/** A permission rule that Claude Code has to deny, such as "Read(./private/**)". */
export interface ClaudeDenial {
  provider: 'claude';
  source: string;
  rule: string;
}

/** The first arguments of a command that Codex must not run. */
export interface CodexDenial {
  provider: 'codex';
  source: string;
  command: string[];
}

/** A prohibition that cannot be reproduced. No stage may start with this provider. */
export interface UnenforceableDenial {
  provider: ProviderName;
  source: string;
  /** Explains it to a person without quoting the setting. */
  unenforceable: string;
}

/** It only binds the provider that it names. */
export type Denial = ClaudeDenial | CodexDenial | UnenforceableDenial;

/**
 * A feature that a layer describes and that does not exist here. It is only
 * named: nothing connects to it, builds it or keeps its settings.
 */
export interface UnavailableFeature {
  kind: 'mcp' | 'platform' | 'image';
  /** Absent if the file cannot be read. */
  name?: string;
  source: string;
}

/** The composed rules and documents for one stage. */
export interface Material {
  profiles?: Record<string, EnvironmentRule>;
  knowledge?: Record<string, Skill>;
  references?: References;
  rules: Rule[];
  skills: Record<string, Skill>;
  /**
   * Identifies the files of the packed skills, which are loaded once and never
   * part of a request. Present if and only if the skills are packed. Either all
   * of them are or none, because they can refer to each other.
   */
  pack?: string;
  denials?: Denial[];
  unavailable?: UnavailableFeature[];
}

export type Bundle = Partial<Record<Stage, Material>>;
