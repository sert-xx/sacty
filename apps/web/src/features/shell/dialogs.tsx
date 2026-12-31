import { LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Creator } from '@/lib/types';
import { ConnectForm } from './connect-form';
import { connectionSummary } from './model';

const steps = [
  {
    title: '依頼を登録する',
    body: '「新しい依頼」に、調べたいことや実現したいことを書きます。調査や企画は、この画面で結果を受け取れます。開発では、先に届く提案を承認すると実装に進みます。受け入れ条件があれば、直接実装も選べます。書きかけの内容は、一覧に戻っても残ります。ページを再読み込みすると消えます。',
  },
  {
    title: '必要な判断だけを行う',
    body: '一覧の「確認待ち」には、回答や判断を待つ依頼と、次にすることが並びます。開くだけでは、承認も送信もしません。「次の確認へ」で、続けて確認できます。仕様を変えるときは「条件を変更」を使ってください。処理中なら先に一時停止します。',
  },
  {
    title: '成果を受け取る',
    body: '検証とレビューが終わると、パッチを保存できます。GitHub のリポジトリを対象にした開発では、ドラフト PR を自動で作成します。差分はこの画面ではなく GitHub で確認し、マージすると完了です。GitHub の宛先がない開発では、この画面で差分を承認し、パッチで受け取ります。どちらになるかは受付時に決まり、後から変わりません。取り消した依頼と、マージせずに閉じた PR は、一覧の「終了」に移ります。',
  },
];

const keys = [
  { key: '/', action: '一覧で依頼を検索' },
  { key: 'Tab', action: '次の項目へ移動' },
  { key: 'Enter', action: '選んだ依頼を開く' },
  { key: 'Esc', action: 'ダイアログを閉じる' },
];

export function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Sacty v2 の使い方</DialogTitle>
          <DialogDescription>依頼から受け取りまでの流れと、キーボードの操作です。</DialogDescription>
        </DialogHeader>
        <ol className="grid gap-4">
          {steps.map((step, index) => (
            <li key={step.title}>
              <h3>
                {index + 1}　{step.title}
              </h3>
              <p className="mt-1 text-muted-foreground">{step.body}</p>
            </li>
          ))}
        </ol>
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 border-t pt-4">
          {keys.map(({ key, action }) => (
            <div key={key} className="contents">
              <dt>
                <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{key}</kbd>
              </dt>
              <dd>{action}</dd>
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
          <DialogTitle>{login ? 'ログイン中の利用者' : '接続'}</DialogTitle>
          <DialogDescription className="wrap-anywhere">{connectionSummary(me)}</DialogDescription>
        </DialogHeader>
        {login ? (
          // ログインの状態は認証の入口が持つ。この画面だけを閉じて、ログアウトしたように見せない。
          <p className="text-muted-foreground">
            ログアウトや利用者の切り替えは、組織のログイン画面で行ってください。利用者が替わると、この画面の内容と書きかけの入力は消えます。実行中の処理は続きます。
          </p>
        ) : (
          <>
            <section className="grid gap-3">
              <h3>別のトークンで接続</h3>
              <p className="text-muted-foreground">
                接続を確認できたら切り替えます。今の画面と入力中の内容は消えます。
              </p>
              <ConnectForm onConnect={onSwitch} />
            </section>
            <section className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <p className="text-muted-foreground">実行中の処理は、ログアウト後も続きます。</p>
              <Button id="logout" variant="outline" onClick={onLogout}>
                <LogOut aria-hidden="true" />
                ログアウト
              </Button>
            </section>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
