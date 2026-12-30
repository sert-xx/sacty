import type { Stage } from './policy.js';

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
  defaults: Defaults;
  projects: Record<string, Project>;
  contexts?: Record<string, Context>;
  environments?: Record<string, Environment>;
  providers: Record<string, Provider>;
  /** Follows from the providers. The settings cannot define an agent. */
  agents: Record<string, Agent>;
  backends?: Record<string, Backend>;
}

export interface Database {
  /** Empty selects sqlite. */
  driver: '' | 'sqlite' | 'postgres' | 'mysql';
  /** A reference to the connection string. Empty for sqlite. */
  dsn: string;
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
  mode: 'subscription' | 'api-key' | 'bedrock' | 'openai-compatible';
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
  /** The repository as owner/name. */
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

/** Tools and checks that are independent of the backend. */
export interface Environment {
  description?: string;
  image: string;
  context?: string;
  /** Files that identify a matching project. Never commands. */
  requires?: string[];
  checks?: string[][];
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
  ref: string;
  directory?: string;
  commit: string;
  digest: string;
  stage?: Stage;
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
  text: string;
  locked: boolean;
}

/** The composed rules and documents for one stage. */
export interface Material {
  profiles?: Record<string, EnvironmentRule>;
  knowledge?: Record<string, Skill>;
  references?: References;
  rules: Rule[];
  skills: Record<string, Skill>;
}

export type Bundle = Partial<Record<Stage, Material>>;
