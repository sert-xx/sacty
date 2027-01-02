import type { ServiceWork } from '@sacty/contracts/services';
import { say } from '@/lib/locale';
export function ServiceActivity({ work }: { work: ServiceWork }) {
  const changes = work.calls?.filter((c) => c.method !== 'GET');
  return (
    <section className="mb-4 space-y-2 rounded-xl border bg-card p-4 text-sm wrap-anywhere">
      <h2 className="font-semibold">{say('外部サービス', 'External services')}</h2>
      {work.grants.map((g) => (
        <p key={g.name}>
          {g.name} · {g.write ? say('更新を許可', 'Writes permitted') : say('参照のみ', 'Read only')}
        </p>
      ))}
      {work.attempt && !work.calls ? (
        <p>
          {say(
            '更新の有無は未確認です。再送する前に連携先を確認してください。',
            'Changes have not been confirmed. Check the service before resubmitting.',
          )}
        </p>
      ) : null}
      {changes?.map((call, i) => (
        <p key={i}>
          {call.name} · {call.method} ·{' '}
          {call.status
            ? 'HTTP ' + call.status
            : say('結果不明。連携先を確認してください。', 'Unknown outcome. Check the service.')}
        </p>
      ))}
      {work.calls && !changes?.length ? (
        <p>{say('外部への書き込みはありません。', 'No external changes were made.')}</p>
      ) : null}
    </section>
  );
}
