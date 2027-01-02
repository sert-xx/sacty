// 送った依頼の記録。今の設定が替わっていても、送った内容だけを示す。設定は受け取らず、記録にないことは補わない。
import { Textarea } from '@/components/ui/textarea';
import { read, say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { recipientNames } from '@/lib/recipients';
import type { NewTaskInput, TaskRow } from '@/lib/types';
import { describeRef, modeLabels, optionalLenses } from './draft';
import { Row } from './start-summary';

interface SentRecordProps {
  /** 見出しの id。 */
  id: string;
  input: NewTaskInput;
  /** 参照する成果の題名を引くための一覧。まだなければ空。 */
  rows: TaskRow[];
}

export function SentRecord({ id, input, rows }: SentRecordProps) {
  const { allowed_paths: paths = [], context, criteria = [], from = [], lenses = [], request } = input;
  const unset = say('指定していません', 'Not specified');
  const requestLabel = say('依頼の内容', 'Request');
  const added = optionalLenses.filter(([lens]) => lenses.includes(lens));
  return (
    <section aria-labelledby={id} className="min-w-0 space-y-2 text-sm">
      <h2 id={id} className="text-sm">
        {say('送った内容', 'What you sent')}
      </h2>
      <p className="wrap-anywhere text-muted-foreground">
        {say(
          '前回送信した内容です。記録にないイメージ名などは省略しています。',
          'This is what you last sent. Details not in the record, such as image names, are omitted.',
        )}
      </p>
      <dl className="divide-y divide-border border-y border-border">
        <Values label={say('タイトル', 'Title')} values={[input.title]} />
        {request ? (
          <Row label={requestLabel}>
            <Textarea readOnly aria-label={requestLabel} className="max-h-[50dvh]" value={request} />
          </Row>
        ) : null}
        <Values label={say('受け入れ条件', 'Acceptance criteria')} values={criteria} />
        <Values
          label={say('外部サービス', 'External services')}
          values={(input.services ?? []).map(
            (s) =>
              s.name +
              ' · ' +
              (s.write
                ? say('作成・変更・削除可', 'Can create, edit and delete')
                : say('参照のみ', 'Read only')),
          )}
        />
        <Values label="Issue" values={[input.issue_url ?? input.issue?.toString()]} />
        <Values label={say('プロジェクト', 'Project')} values={[input.project]} />
        <Values label={say('リポジトリ（作業対象）', 'Repository')} values={[input.target]} />
        <Values
          label={say('参照する成果', 'Referenced results')}
          values={from.map((ref) => describeRef(rows, ref))}
        />
        <Values
          label={say('種類', 'Kind of task')}
          values={[lookup(modeLabels, input.mode ?? '') ?? input.mode]}
        />
        <Values label={say('作業環境', 'Environment')} values={[input.environment ?? unset]} />
        <Values label={say('実行先', 'Backend')} values={[input.backend]} />
        {/* 空の規約は、作業環境に合わせる依頼。登録した Git で決まる依頼では、項目自体を送らない。 */}
        <Values label={say('規約', 'Rules')} values={[context === '' ? unset : context]} />
        <Values label={say('変更可能なパス', 'Editable paths')} values={paths} />
        <Values
          label={say('追加したレビュー観点', 'Added review perspectives')}
          values={added.map(([, label]) => read(label))}
        />
        <Values
          label={say('送信先になり得る AI', 'AI that may receive it')}
          values={[recipientNames(input.recipients)]}
        />
      </dl>
    </section>
  );
}

/** 記録にない項目は、行ごと省く。 */
function Values({ label, values }: { label: string; values: (string | undefined)[] }) {
  const recorded = values.filter(Boolean);
  if (!recorded.length) return null;
  return (
    <Row label={label}>
      {recorded.map((value, index) => (
        <p key={index}>{value}</p>
      ))}
    </Row>
  );
}
