import { cn } from 'cn';
import { Languages } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { language, say, setLanguage, type LanguageChoice, type Locale } from '@/lib/locale';

// 今の言語が読めなくても選べるよう、言語の名前は訳さない。
const names: Readonly<Record<Locale, string>> = { ja: '日本語', en: 'English' };
const choices: readonly LanguageChoice[] = ['browser', 'ja', 'en'];

// 選択肢を閉じる Esc がページにも届くブラウザーで、ダイアログまで閉じて入力を失わないようにする。
function keepDialogOpen(event: KeyboardEvent<HTMLSelectElement>) {
  if (event.key === 'Escape') event.stopPropagation();
}

type Props = {
  /** 今の言語の名前を、広い画面でだけ添える。 */
  compact?: boolean;
  /** 閉じると入力が消えるダイアログの右上に、アイコンだけで置く。form の外で、本文より後ろに書く。 */
  inDialog?: boolean;
};

/**
 * 画面の言語の選択。接続の前後とも上部に出し、閉じると入力が消えるダイアログにも置く。
 * 見た目はアイコンにし、その上に透明な選択欄を重ねて、端末の標準の操作と読み上げを使う。
 */
export function LanguageSelect({ compact = false, inDialog = false }: Props) {
  const { choice, locale } = language();
  const label = say('表示言語', 'Display language');
  // ダイアログの後ろには上部の選択欄が残るため、id を分ける。
  const id = inDialog ? 'dialog-language' : 'language';
  return (
    <div
      title={label}
      className={cn(
        'flex h-8 shrink-0 items-center rounded-md text-[0.8125rem] font-medium hover:bg-foreground/6 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring',
        // 押し間違えて閉じないよう、閉じるボタンとの間を空ける。
        inDialog ? 'absolute top-2 right-12 w-8 justify-center' : 'relative gap-1 px-2.5',
      )}
    >
      <Languages aria-hidden="true" className={cn('shrink-0', inDialog ? 'size-4' : 'size-3.5')} />
      {!inDialog && (
        <span aria-hidden="true" className={cn('whitespace-nowrap', compact && 'max-xl:hidden')}>
          {names[locale]}
        </span>
      )}
      <select
        id={id}
        name={id}
        aria-label={label}
        // 再読み込みのときに、ブラウザーが前の値を復元して実際の言語と食い違うのを防ぐ。
        autoComplete="off"
        value={choice}
        onChange={(event) => {
          const next = choices.find((value) => value === event.target.value);
          if (next) setLanguage(next);
        }}
        onKeyDown={inDialog ? keepDialogOpen : undefined}
        className="absolute inset-0 size-full bg-background text-foreground opacity-0"
      >
        <option value="browser">{say('ブラウザに合わせる', 'Use browser language')}</option>
        <option value="ja" lang="ja">
          {names.ja}
        </option>
        <option value="en" lang="en">
          {names.en}
        </option>
      </select>
    </div>
  );
}
