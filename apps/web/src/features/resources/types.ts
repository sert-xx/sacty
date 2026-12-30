import type { ContextVersion } from '@/lib/types';

/** 提案の出典。開いた時点の版を固定し、画面の再取得では差し替えない。 */
export interface ProposalSource {
  task: string;
  revision: number;
  project: string;
  context: string;
  versions: ContextVersion[];
  /** 人の決定を提案するときだけ持つ。なければ、調査で得た知識案を提案する。 */
  decision?: { ref: string; original: string };
}

/** 閉じても残す入力。管理用の認証は含めない。 */
export interface ProposalDraft {
  layer: string;
  name: string;
  when: string;
  rule: string;
}
