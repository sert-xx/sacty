/**
 * Decides which choices apply to a request and which stage handles it first. The
 * caller loads the settings, the sources and the issue, and checks permissions.
 */
import type { Lens, Stage } from '@sacty/contracts/policy';
import type { TaskMode } from '@sacty/contracts/task';

import { first, observerLenses, questionMode } from './policy.js';

/** The facts about a request that determine its first stage. */
export interface RequestFacts {
  mode: TaskMode;
  criteria: readonly string[];
  /** An orchestrator is configured. */
  orchestrated: boolean;
  /** The project holds documents instead of source code. */
  notes: boolean;
  /** The files that may change are limited, by the request or by the project. */
  scoped: boolean;
  /** A work environment is selected. */
  environment: boolean;
  /** An issue or a request text is given. A title alone does not count. */
  described: boolean;
  /** Results of earlier tasks are attached. */
  referenced: boolean;
}

/**
 * Settles how to proceed if the person did not choose. The checklist of an issue
 * can state requirements, but it cannot give the permission to implement them.
 */
export function chooseMode(requested: TaskMode | undefined, orchestrated: boolean): TaskMode {
  return requested ?? (orchestrated ? 'ask' : 'auto');
}

/** An orchestrator always receives every perspective, whatever the request states. */
export function chooseLenses(requested: readonly Lens[] | undefined, orchestrated: boolean): Lens[] {
  return orchestrated ? observerLenses() : [...(requested ?? ['acceptance' as const])];
}

/** Returns the first stage and the mode in which the task proceeds. */
export function startRequest(request: RequestFacts): { stage: Stage; mode: TaskMode } {
  const { mode, criteria, orchestrated, notes, referenced } = request;
  if (referenced && !orchestrated) {
    throw new Error(
      '成果を参照する依頼には統括が必要です。設定から defaults.orchestration: false を外してください',
    );
  }
  if (mode === 'prepare') {
    if (!request.environment || request.described || referenced || criteria.length > 0) {
      throw new Error(
        '作業環境の確認では、登録済みの作業環境だけを選び、本文、Issue、条件、参照する成果を外してください',
      );
    }
    return { stage: 'verify', mode };
  }
  if (questionMode(mode)) {
    if (!orchestrated) {
      throw new Error(
        '自然文の相談には統括が必要です。設定から defaults.orchestration: false を外してください',
      );
    }
    if (notes && request.scoped) throw new Error('資料のみのプロジェクトでは変更範囲を指定できません');
    return { stage: 'respond', mode };
  }
  if (notes) throw new Error('資料のみのプロジェクトでは開発を依頼できません');
  const stage = first(mode, criteria);
  // A proposal from earlier results needs the orchestrator, which checks its quotes.
  return stage === 'plan' && referenced ? { stage: 'respond', mode: 'plan' } : { stage, mode };
}
