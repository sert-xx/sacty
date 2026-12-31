import { Button } from '@/components/ui/button';
import { read, say, type Text } from '@/lib/locale';
import { ConnectForm } from './connect-form';

type Props = { login: boolean; message: Text | string; onConnect: (token: string) => void };

// login なら、直前までログインした利用者の接続だった。トークンは使えないので入力欄を出さない。
export function LockedScreen({ login, message, onConnect }: Props) {
  // ログインが要る接続先では、画面を読み込み直すと認証の入口がログインを求める。
  const reload = () => window.location.reload();
  return (
    <>
      <h1 className="text-xl">
        {login
          ? say('ログインを確認してください', 'Check your sign-in')
          : say('Sacty に接続', 'Connect to Sacty')}
      </h1>
      {message && (
        <p role="status" className="mt-3 border-l-2 border-warning pl-3">
          {read(message)}
        </p>
      )}
      {login ? (
        <Button id="reload" size="lg" autoFocus className="mt-6" onClick={reload}>
          {say('再読み込みして続ける', 'Reload to continue')}
        </Button>
      ) : (
        <>
          <p className="mt-3 mb-6 text-muted-foreground">
            {say(
              '起動時に表示された URL を開くか、設定した接続トークンを入力してください。',
              'Open the URL shown at startup, or enter the connection token you configured.',
            )}
          </p>
          <ConnectForm autoFocus onConnect={onConnect} />
          {window.location.protocol === 'https:' && (
            <div className="mt-8 grid justify-items-start gap-3 border-t pt-4">
              <p className="text-muted-foreground">
                {say(
                  'ログインして使う接続先では、トークンは不要です。画面を再読み込みしてください。',
                  'If you sign in to use this server, you do not need a token. Reload the page instead.',
                )}
              </p>
              <Button id="reload" variant="outline" onClick={reload}>
                {say('再読み込み', 'Reload')}
              </Button>
            </div>
          )}
        </>
      )}
    </>
  );
}
