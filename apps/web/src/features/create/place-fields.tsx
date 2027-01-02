import { sourcePlace } from '@/features/contexts/overview-model';
import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { projectLabel, registration } from '@/lib/projects';
import type { Catalog, ProjectPreview } from '@/lib/types';
import type { FieldName, Plan, targetField } from './draft';
import { type FieldMark, type Option, Readout, SelectField } from './fields';
import { targetPlace } from './registered';

interface PlaceFieldsProps {
  kind?: import('react').ReactNode;
  hideTarget?: boolean;
  add?: import('react').ReactNode;
  catalog: Catalog;
  plan: Plan;
  /** 作業対象の選択欄。選ぶものがなければ null。 */
  target: ReturnType<typeof targetField>;
  /** Git で登録したプロジェクトを確認できたときだけある。 */
  preview?: ProjectPreview;
  /** 引き継ぐ成果で、プロジェクトが決まる。 */
  child: boolean;
  /** 引き継ぐ成果を確かめている。 */
  checking: boolean;
  /** プロジェクトを替えて、引き継がなかった入力の知らせ。 */
  dropped: string;
  mark: (name: FieldName) => FieldMark;
  onProject: (name: string) => void;
  onTarget: (name: string) => void;
}

/** どのプロジェクトの、どのリポジトリで作業するか。選べないときも、決まっている場所を示す。 */
export function PlaceFields(props: PlaceFieldsProps) {
  const { catalog, checking, child, dropped, mark, onProject, onTarget, plan, preview, target } = props;
  const projects = plan.projects.map((name): Option => [name, projectLabel(catalog, name)]);
  if (!plan.project) projects.unshift(['', unchosen(child, checking)]);
  const chosen = plan.registered?.target ?? '';
  const place = targetPlace(preview, chosen);
  const fixed = target ? '' : fixedPlace(catalog, plan, preview);
  const repository = say('リポジトリ（作業対象）', 'Repository');
  return (
    <div className="space-y-2">
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <SelectField
          {...mark('project')}
          label={say('プロジェクト', 'Project')}
          value={plan.project}
          options={projects}
          hint={
            child && plan.project
              ? say(
                  '引き継ぐ成果と同じプロジェクトです。参照をすべて外すと選べます。',
                  'This is the project of the result you are continuing from. Remove all references to choose another one.',
                )
              : undefined
          }
          disabled={child}
          onChange={onProject}
        />
        {props.kind}
      </div>
      {!props.hideTarget && (
        <div className="space-y-2 pt-2">
          {target ? (
            <SelectField
              {...mark('target')}
              label={repository}
              value={target.value}
              options={target.options}
              disabled={!preview}
              onChange={onTarget}
            />
          ) : fixed ? (
            <Readout label={repository}>{fixed}</Readout>
          ) : null}
          {props.add}
        </div>
      )}
      {!props.hideTarget && place ? (
        <p className="text-sm wrap-anywhere text-muted-foreground">
          {say('作業対象', 'Repository')} {chosen} · {place}
        </p>
      ) : null}
      {dropped ? (
        <p role="status" className="text-sm wrap-anywhere">
          {dropped}
        </p>
      ) : null}
    </div>
  );
}

function unchosen(child: boolean, checking: boolean): string {
  if (!child) return say('選んでください', 'Choose one');
  return checking ? say('確認しています…', 'Checking…') : say('未選択', 'Not selected');
}

/** 選ぶものがないときに使う場所。まだ分からないときは、推測で示さない。 */
function fixedPlace(catalog: Catalog, { project, registered }: Plan, preview?: ProjectPreview): string {
  if (registered) {
    // 登録自体が使えない理由は、プロジェクトの状態として別に示している。
    if (registration(catalog, project)?.fault) return '';
    return preview
      ? say('なし（コードを読みません）', 'None (no code is read)')
      : say('プロジェクトを確認できると表示します', 'Shown once the project has been checked');
  }
  const direct = lookup(catalog.projects, project);
  if (!direct) return '';
  return direct.source === 'notes'
    ? say('なし（資料だけを使います）', 'None (only documents are used)')
    : sourcePlace(direct);
}
