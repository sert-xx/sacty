import { LogOut } from 'lucide-react';
import { LanguageSelect } from '@/components/language-select';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { read, say, text } from '@/lib/locale';
import type { Creator } from '@/lib/types';
import { ConnectForm } from './connect-form';
import { connectionSummary } from './model';

const steps = [
  {
    title: text('依頼を登録する', 'Submit a task'),
    body: text(
      '「新しい依頼」に、調べたいことや実現したいことを書きます。調査や企画は、この画面で結果を受け取れます。開発では、先に届く提案を承認すると実装に進みます。受け入れ条件があれば、直接実装も選べます。書きかけの内容は、一覧に戻っても残ります。ページを再読み込みすると消えます。',
      'In “New task”, describe what you want to find out or achieve. For research and planning, you get the result here. For development, a plan arrives first, and implementation starts once you approve it. If you have acceptance criteria, you can also go straight to implementation. An unfinished task is kept when you go back to the task list, but is lost if you reload the page.',
    ),
  },
  {
    title: text('必要な判断だけを行う', 'Make only the decisions that need you'),
    body: text(
      '一覧の「確認待ち」には、回答や判断を待つ依頼と、次にすることが並びます。開くだけでは、承認も送信もしません。「次の確認へ」で、続けて確認できます。仕様を変えるときは「条件を変更」を使ってください。処理中なら先に一時停止します。',
      '“Needs attention” lists the tasks waiting for an answer or a decision, with the next step for each. Opening a task never approves or sends anything. “Next to check” takes you to the next one. To change the specification, use “Change criteria”. If the task is still being processed, pause it first.',
    ),
  },
  {
    title: text('成果を受け取る', 'Receive the result'),
    body: text(
      '検証とレビューが終わると、パッチを保存できます。GitHub のリポジトリを対象にした開発では、ドラフト PR を自動で作成します。差分はこの画面ではなく GitHub で確認し、マージすると完了です。GitHub の宛先がない開発では、この画面で差分を承認し、パッチで受け取ります。どちらになるかは受付時に決まり、後から変わりません。取り消した依頼と、マージせずに閉じた PR は、一覧の「終了」に移ります。',
      'Once checks and review finish, you can save a patch. For development on a GitHub repository, Sacty creates a draft PR automatically. Review the diff on GitHub instead of here. The task is complete when you merge the PR. If there is no GitHub destination, approve the diff here and receive it as a patch. Which one applies is decided when the task is accepted and does not change later. Canceled tasks and PRs closed without merging move to “Closed” in the task list.',
    ),
  },
];

const keys = [
  { key: '/', action: text('一覧で依頼を検索', 'Search the task list') },
  { key: 'Tab', action: text('次の項目へ移動', 'Move to the next item') },
  { key: 'Enter', action: text('選んだ依頼を開く', 'Open the selected task') },
  { key: 'Esc', action: text('ダイアログを閉じる', 'Close the dialog') },
];

export function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{say('Sacty の使い方', 'How to use Sacty')}</DialogTitle>
          <DialogDescription>
            {say(
              '依頼から受け取りまでの流れと、キーボードの操作です。',
              'The steps from submitting a task to receiving the result, and the keyboard shortcuts.',
            )}
          </DialogDescription>
        </DialogHeader>
        <ol className="grid gap-4">
          {steps.map(({ title, body }, index) => (
            <li key={index}>
              <h3>{say(`${index + 1}　${title.ja}`, `${index + 1}. ${title.en}`)}</h3>
              <p className="mt-1 text-muted-foreground">{read(body)}</p>
            </li>
          ))}
        </ol>
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 border-t pt-4">
          {keys.map(({ key, action }) => (
            <div key={key} className="contents">
              <dt>
                <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{key}</kbd>
              </dt>
              <dd>{read(action)}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

type AccountProps = {
  open: boolean;
  login: boolean;
  me: Creator | null;
  onClose: () => void;
  onSwitch: (token: string) => void;
  onLogout: () => void;
};

export function AccountDialog({ open, login, me, onClose, onSwitch, onLogout }: AccountProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {login ? say('ログイン中の利用者', 'Signed-in user') : say('接続', 'Connection')}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">{connectionSummary(me)}</DialogDescription>
        </DialogHeader>
        {login ? (
          // ログインの状態は認証の入口が持つ。この画面だけを閉じて、ログアウトしたように見せない。
          <p className="text-muted-foreground">
            {say(
              'ログアウトや利用者の切り替えは、組織のログイン画面で行ってください。利用者が替わると、この画面の内容と書きかけの入力は消えます。実行中の処理は続きます。',
              'To sign out or switch users, use your organization’s sign-in page. When the user changes, this screen and any unfinished input are cleared. Tasks already running continue.',
            )}
          </p>
        ) : (
          <>
            <section className="grid gap-3">
              <h3>{say('別のトークンで接続', 'Connect with another token')}</h3>
              <p className="text-muted-foreground">
                {say(
                  '接続を確認できたら切り替えます。今の画面と入力中の内容は消えます。',
                  'Sacty switches once the new connection is confirmed. This screen and any unfinished input are then cleared.',
                )}
              </p>
              <ConnectForm onConnect={onSwitch} />
            </section>
            <section className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <p className="text-muted-foreground">
                {say(
                  '実行中の処理は、ログアウト後も続きます。',
                  'Tasks already running continue after you sign out.',
                )}
              </p>
              <Button id="logout" variant="outline" onClick={onLogout}>
                <LogOut aria-hidden="true" />
                {say('ログアウト', 'Sign out')}
              </Button>
            </section>
            <LanguageSelect inDialog />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
