import type { Check, Formatting } from '../job.js';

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
  /** The registered environments that fit. */
  candidates?: string[];
  /** The unmet requirements of the other environments, by name. */
  missing?: Record<string, string[]>;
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

/** Public evidence. It contains no authentication or connection details of the backend. */
export interface Preparation {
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
