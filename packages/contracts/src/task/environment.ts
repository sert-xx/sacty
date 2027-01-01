import type { Check, Formatting, PlaceNote, ToolNeed } from '../job.js';

/** What the files of a project say about the environment it needs. */
export interface Survey {
  commit: string;
  backend?: string;
  files: number;
  bytes: number;
  languages?: string[];
  manifests?: string[];
  tests: number;
  ci?: string[];
  guides?: string[];
  scripts?: string[];
  workspaces?: string[];
  /** The tools that the files near the target and the required checks state. */
  needs?: ToolNeed[];
  /** By path. Only read for an agent that has to tell several places apart. */
  place_notes?: Record<string, PlaceNote[]>;
  /** The registered environments that fit. */
  candidates?: string[];
  /** The unmet requirements of the other environments, by name. */
  missing?: Record<string, string[]>;
  /** What the settings do not tell about an environment, by name. It excludes none of them. */
  unknown?: Record<string, string[]>;
}

export interface EnvironmentImage {
  reference: string;
  /** Identifies the content, unlike the reference. */
  id: string;
  platform?: string;
}

/** The checks on the unchanged base. A later task can reuse them. */
export interface Baseline {
  /** The task that ran the checks. */
  owner: string;
  key: string;
  checks: Check[];
  passed: boolean;
}

export const SelectionMethod = {
  /** A person named the environment. */
  requested: 'requested',
  /** Only one environment fits. */
  single: 'single',
  /** The registered facts or the order of preference decide. */
  rule: 'rule',
  agent: 'agent',
} as const;
export type SelectionMethod = (typeof SelectionMethod)[keyof typeof SelectionMethod];

/** Public evidence. It contains no authentication or connection details of the backend. */
export interface Preparation {
  method?: SelectionMethod;
  /** Without a method, the only sign that an agent chose the environment. */
  chosen_by_orchestrator?: boolean;
  name: string;
  image: string;
  reason: string;
  survey: Survey;
  resolved?: EnvironmentImage;
  baseline?: Baseline;
  checking?: boolean;
  /** The image of the baseline. */
  initial?: EnvironmentImage;
  formatting?: Formatting[];
}
