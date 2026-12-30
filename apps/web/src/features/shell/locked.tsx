import { Button } from '@/components/ui/button';
import { ConnectForm } from './connect-form';

type Props = { login: boolean; message: string; onConnect: (token: string) => void };

// login なら、直前までログインした利用者の接続だった。トークンは使えないので入力欄を出さない。
export function LockedScreen({ login, message, onConnect }: Props) {
  // ログインが要る接続先では、画面を読み込み直すと認証の入口がログインを求める。
  const reload = () => window.location.reload();
  return (
    <>
      <h1 className="text-xl">{login ? 'ログインを確認してください' : 'Sacty v2 に接続'}</h1>
      {message && (
        <p role="status" className="mt-3 border-l-2 border-amber-500 pl-3">
          {message}
        </p>
      )}
      {login ? (
        <Button id="reload" size="lg" autoFocus className="mt-6" onClick={reload}>
          再読み込みして続ける
        </Button>
      ) : (
        <>
          <p className="mt-3 mb-6 text-muted-foreground">
            起動時に表示された URL を開くか、設定した接続トークンを入力してください。
          </p>
          <ConnectForm autoFocus onConnect={onConnect} />
          {window.location.protocol === 'https:' && (
            <div className="mt-8 grid justify-items-start gap-3 border-t pt-4">
              <p className="text-muted-foreground">
                ログインして使う接続先では、トークンは不要です。画面を再読み込みしてください。
              </p>
              <Button id="reload" variant="outline" onClick={reload}>
                再読み込み
              </Button>
            </div>
          )}
        </>
      )}
    </>
  );
}
