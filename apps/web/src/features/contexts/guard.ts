import { say } from '@/lib/locale';

/** 閉じる前に確かめること。unsettled は、送った提案の結果をまだ確認できていない状態。 */
export type Guard = 'idle' | 'dirty' | 'unsettled' | 'saving';

/** 規約と設定の編集は同時に開いておけるので、別々に覚える。 */
export interface Guards {
  rules: Guard;
  settings: Guard;
}

export const isSaving = ({ rules, settings }: Guards): boolean => rules === 'saving' || settings === 'saving';

/** 閉じると失うものの説明。何も失わなければ空文字列。 */
export function closeWarning({ rules, settings }: Guards): string {
  if (settings === 'unsettled') {
    const unsaved = rules === 'dirty';
    return say(
      `設定変更の提案の結果を確認できていません。閉じると、設定を開き直して提案の一覧で確かめる必要があります。${unsaved ? '保存していない規約の変更もあります。' : ''}`,
      `The result of your settings proposal has not been confirmed. If you close this, you will need to reopen the settings and check the list of proposals.${unsaved ? ' You also have unsaved rule changes.' : ''}`,
    );
  }
  if (rules === 'dirty' && settings === 'dirty')
    return say(
      '保存していない規約の変更と、提案していない設定の変更があります。',
      'You have unsaved rule changes and settings changes you have not proposed.',
    );
  if (rules === 'dirty') return say('保存していない規約の変更があります。', 'You have unsaved rule changes.');
  return settings === 'dirty'
    ? say('提案していない設定の変更があります。', 'You have settings changes you have not proposed.')
    : '';
}
