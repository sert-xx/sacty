import type { ServiceWork } from '@sacty/contracts/services';
import { say } from '@/lib/locale';
export function ServiceActivity({ work }: { work: ServiceWork }) {
  const status = {
    ready: say('送信待ち', 'Waiting to send'),
    sending: say('反映を確認中', 'Checking result'),
    applied: say('反映済み', 'Applied'),
    refused: say('変更を停止', 'Stopped'),
    unknown: say(
      '反映不明。再送せずに連携先を確認してください。',
      'Outcome unknown. Check the service before trying again.',
    ),
  };
  const names = {
    create_child: say('子ページ作成', 'Create child page'),
    comment: say('コメント', 'Comment'),
    append_page: say('追記', 'Append'),
    replace_text: say('段落の変更', 'Replace paragraph'),
  };
  return (
    <section className="mb-4 space-y-2 rounded-xl border bg-card p-4 text-sm wrap-anywhere">
      <h2 className="font-semibold">{say('外部サービス', 'External services')}</h2>
      {work.sources.map((s) => (
        <div key={s.name}>
          {s.name} · {s.write ? say('作成・変更を許可', 'Writes permitted') : say('参照のみ', 'Read only')}
        </div>
      ))}
      {work.effects?.map(({ command: c, status: step, url }, i) => (
        <details key={i} className="border-t pt-2">
          <summary>
            {c.service} · {names[c.action]} · {c.target} · {status[step]}
          </summary>
          {url && (
            <a className="text-primary underline" href={url} target="_blank" rel="noreferrer">
              {say('反映先を開く', 'Open result')}
            </a>
          )}
          {c.title && <p className="font-medium">{c.title}</p>}
          <p className="whitespace-pre-wrap">{c.text}</p>
        </details>
      ))}
      {work.closed && !work.effects?.length && (
        <p>{say('外部への書き込みはありません。', 'No external changes were made.')}</p>
      )}
    </section>
  );
}
