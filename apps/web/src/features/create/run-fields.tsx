import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { Catalog, ProjectPreview } from '@/lib/types';
import {
  backendLabel,
  defaultBackend,
  delegates,
  type Draft,
  environmentOptions,
  type FieldName,
  keepLost,
  type Plan,
} from './draft';
import { type FieldMark, type Option, Readout, SelectField } from './fields';
import { takesPack } from './registered';
import { imageLabel, isUnread, missingReason, refuses, runNotes, type RunPlan, runProblem } from './runs';

interface RunFieldsProps {
  catalog: Catalog;
  draft: Draft;
  plan: Plan;
  /** Git で登録したプロジェクトを確認できたときだけある。 */
  preview?: ProjectPreview;
  /** 種類を選び直してもらう間。仮の種類で動くものは説明しない。 */
  pending: boolean;
  mark: (name: FieldName) => FieldMark;
  /** 説明の id。 */
  noteId: string;
  onChange: (change: Pick<Draft, 'environment'> | Pick<Draft, 'backend'>) => void;
}

/** 依頼が動く作業環境、イメージ、実行先。自動、指定、基本のどれで動くかを、送る前に見分けられるようにする。 */
export function RunFields(props: RunFieldsProps) {
  const { catalog, draft, mark, noteId, onChange, pending, plan, preview } = props;
  const { backend, backends, environment, environments, project, registered } = plan;
  if (!project) return null;
  const run = pending ? undefined : plan.run;
  const label = say('作業環境（イメージ）', 'Environment (image)');
  const selectable = environment !== '' || Boolean(run?.permitted.length);
  // 実行先に補助ファイルを渡せない理由は、プロジェクトの状態として示している。
  const unfit = Boolean(registered?.unfit);
  const problem = unfit ? '' : runProblem(run);
  const lost = environment !== '' && !environments.includes(environment);
  const reason = lost ? missingReason(run, environment) : '';
  // 使えないか、まだ確認できていない組み合わせを、動くものとして説明しない。
  const settled = run && !unfit && !problem && !lost && !isUnread(run);
  const described = settled ? runNotes(run, delegates(catalog, plan)) : [];
  const notes = [...described, pending ? '' : unusedNote(draft, plan)].filter(Boolean);
  const field = mark('environment');
  return (
    <div className="min-w-0 space-y-2">
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {selectable ? (
          <SelectField
            {...field}
            label={label}
            value={environment}
            options={environmentOptions(catalog, plan)}
            describedBy={[noteId, field.describedBy].filter(Boolean).join(' ')}
            // 指定した作業環境は、名前、タグ、digest の全体を見分けてから送れるようにする。
            whole={environment !== ''}
            onChange={(name) => onChange({ environment: name })}
          />
        ) : (
          <Readout label={label}>{baseText(plan, pending)}</Readout>
        )}
        {backends.length || backend ? (
          <SelectField
            {...mark('backend')}
            label={say('実行先', 'Backend')}
            value={draft.backend && backend}
            options={backendOptions(catalog, draft, plan, preview)}
            onChange={(name) => onChange({ backend: name })}
          />
        ) : null}
      </div>
      <div id={noteId} className="min-w-0 space-y-1 text-sm wrap-anywhere text-muted-foreground empty:hidden">
        {problem || reason ? (
          <p className="border-l-2 border-warning pl-3 text-foreground">{problem || reason}</p>
        ) : null}
        {/* 文を key にすると、言語を切り替えるたびに作り直してしまう。 */}
        {notes.map((note, index) => (
          <p key={index}>{note}</p>
        ))}
      </div>
      <Missing run={run} />
    </div>
  );
}

/** 作業環境を選ばない依頼で使うもの。まだ決まらないときは、決まる条件を示す。 */
function baseText({ registered, run }: Plan, pending: boolean): string {
  if (pending) return say('種類を選び直すと表示します', 'Shown once you choose another kind of task');
  if (!run)
    return registered?.preview
      ? say('作業対象が決まると表示します', 'Shown once the repository is decided')
      : say('プロジェクトを確認できると表示します', 'Shown once the project has been checked');
  const base = run.choice?.base;
  return base
    ? say(`使いません（基本のイメージ ${imageLabel(base)}）`, `Not used (base image ${imageLabel(base)})`)
    : say('使いません（基本のイメージ）', 'Not used (base image)');
}

/** 指定した作業環境を、今の選択では送らないこと。黙って外したようには見せない。 */
function unusedNote(draft: Draft, { environment, registered, run }: Plan): string {
  if (!draft.environment || environment || !registered?.preview) return '';
  return run
    ? say(
        `指定した作業環境 ${draft.environment} は、この種類の依頼では使わず、送りません。開発に替えると、また使います。`,
        `The environment you chose, ${draft.environment}, is not used or sent for this kind of task. It is used again if you switch to development.`,
      )
    : say(
        `指定した作業環境 ${draft.environment} を使えるかは、作業対象が決まると分かります。`,
        `Whether ${draft.environment}, the environment you chose, can be used is known once the repository is decided.`,
      );
}

/** 既定に従うことと、名前で指定することを分ける。使えないと分かっているものは、選ぶ前に見分けられるようにする。 */
function backendOptions(catalog: Catalog, draft: Draft, plan: Plan, preview?: ProjectPreview): Option[] {
  const { backend, backends, registered, run } = plan;
  const target = registered?.target ?? '';
  const direct = lookup(catalog.projects, plan.project)?.runs;
  const table = (target ? lookup(preview?.target_runs ?? {}, target) : preview?.runs) ?? {};
  const runs = registered ? table : (direct ?? {});
  const names = backends.map((name): Option => {
    const label = backendLabel(catalog, name);
    if (preview && !takesPack(preview, name))
      return [name, say(`${label}（補助ファイルを渡せません）`, `${label} (cannot receive skill files)`)];
    // 作業対象が決まらない間は、対象によって変わることを言い切らない。
    const refused = run !== undefined && refuses(run, lookup(runs, name));
    return [name, refused ? say(`${label}（使えません）`, `${label} (unavailable)`) : label];
  });
  const standard = defaultBackend(catalog, backends);
  const label = names.find(([name]) => name === standard)?.[1];
  if (!label) return keepLost(backend, names);
  // 1 つしかなければ、同じ実行先を 2 つ並べない。
  const explicit = names.length > 1 || draft.backend ? names : [];
  return keepLost(draft.backend && backend, [['', say(`既定 · ${label}`, `Default · ${label}`)], ...explicit]);
}

/** 許可されていても、この実行先では使えない作業環境。直す人だけが要る理由なので畳む。 */
function Missing({ run }: { run: RunPlan | undefined }) {
  const missing = run?.permitted.length ? Object.entries(run.choice?.missing ?? {}) : [];
  if (!missing.length) return null;
  return (
    <details className="min-w-0 text-sm">
      <summary className="w-fit cursor-pointer rounded-sm py-1 text-muted-foreground">
        {say(
          `この実行先で使えない作業環境 ${missing.length} 件`,
          `Environments unavailable on this backend: ${missing.length}`,
        )}
      </summary>
      <dl className="space-y-2 pt-1 wrap-anywhere">
        {missing.map(([name, reason]) => (
          <div key={name}>
            <dt className="font-medium">{name}</dt>
            <dd className="text-muted-foreground">{reason}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
