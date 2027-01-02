import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { ProjectPreview } from '@/lib/types';
import { say } from '@/lib/locale';
import { Button } from '@/components/ui/button';
import type { NewTaskProps } from './index';
import { BundleForm, type BundleSubmission } from '../bundles/create';
import { Automation } from '../automation';
import { StartReview } from '../reviews/start';
import { type Draft, type Plan, titleOf } from './draft';
import { lostMode, supportsRepeat } from './kinds';
import { suggestions, type Suggestion } from './linked-services';

type Variant = Suggestion | { kind: 'bundle' | 'schedule' };
export function useVariant(props: NewTaskProps, draft: Draft, plan: Plan, allow: boolean) {
  const [choice, set] = useState<Variant>();
  const hints = allow ? suggestions(draft.request, props.catalog, plan.project) : [];
  const linked = choice?.kind === 'review' || choice?.kind === 'ticket' ? choice.kind : undefined;
  const schedule = !!plan.project && allow && supportsRepeat(plan.mode);
  const bundle =
    allow && !!plan.registered && plan.registered.usable.length > 1 && ['ask', 'plan'].includes(plan.mode);
  const select = (kind: string) => {
    if (choice?.kind === 'schedule') return !supportsRepeat(kind);
    if (kind === 'review' || kind === 'ticket') {
      const matches = hints.filter((h) => h.kind === kind);
      set({ kind, url: matches.length === 1 ? matches[0].url : '' });
      return true;
    }
    set(undefined);
    return false;
  };
  return {
    choice,
    linked,
    hints,
    select,
    set,
    add:
      bundle && !choice ? (
        <Button type="button" size="sm" variant="outline" onClick={() => set({ kind: 'bundle' })}>
          <Plus />
          {say('リポジトリを追加', 'Add repository')}
        </Button>
      ) : null,
    timing:
      (schedule && !choice) || choice?.kind === 'schedule' ? (
        <fieldset className="flex flex-wrap items-center gap-4 border-t pt-4 text-sm">
          <legend className="float-left font-medium">{say('実行のタイミング', 'When to run')}</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              className="accent-primary"
              name="timing"
              checked={!choice}
              onChange={() => set(undefined)}
            />
            {say('今回のみ', 'Once')}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              className="accent-primary"
              name="timing"
              checked={choice?.kind === 'schedule'}
              onChange={() => set({ kind: 'schedule' })}
            />
            {say('繰り返す', 'Repeat')}
          </label>
          {choice?.kind === 'schedule' && (
            <p className="basis-full text-xs text-muted-foreground">
              {say(
                '繰り返せる種類だけを表示しています。ほかの種類に変える場合は「今回のみ」に戻してください。',
                'Only repeatable kinds are shown. Choose Once to see all kinds.',
              )}
            </p>
          )}
        </fieldset>
      ) : null,
  };
}

/** An unselected repository is optional. A selection that disappeared must be confirmed again. */
export function intakeOptions(kind: Variant['kind'], draft: Draft, plan: Plan) {
  if (plan.registered?.lost || (kind === 'schedule' && (lostMode(draft, plan) || !supportsRepeat(plan.mode))))
    return null;
  return { target: plan.registered?.target || undefined };
}

interface Details {
  props: NewTaskProps;
  choice: Variant;
  bundle: BundleSubmission;
  draft: Draft;
  plan: Plan;
  preview?: ProjectPreview;
  close: () => void;
  ready: boolean;
  created: (id: string) => void;
}
export function VariantFields({ props, choice, draft, plan, preview, close, ready, created, bundle }: Details) {
  const { project, registered } = plan;
  const target = registered?.target;
  const intake = intakeOptions(choice.kind, draft, plan);
  const request = draft.request.trim(),
    title = titleOf(draft);
  const common = { ...props, initialProject: project, onCreated: created, onCancel: close };
  const linked = choice.kind === 'ticket' || choice.kind === 'review';
  // Changing repositories must not discard the schedule or a typed ticket key.
  const key = JSON.stringify([project, preview?.preview, choice.kind]);
  return (
    <div className="space-y-4" key={key}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="min-w-0 flex-1 basis-64 text-muted-foreground">
          {linked
            ? say(
                'URL と選択した条件だけを送ります。上の依頼文は下書きに残ります。',
                'Only the URL and selected options are sent. The text above stays in your draft.',
              )
            : choice.kind === 'bundle'
              ? say(
                  '依頼文、タイトルと以下の設定で全体の提案を作成します。単独の依頼で指定した受け入れ条件や変更範囲、外部サービスの更新許可は送りません。',
                  'One plan uses your request, title and the settings below. Single-repository criteria, path limits and external write permissions are not sent.',
                )
              : say(
                  '毎回、依頼文、タイトル、プロジェクト、対象と種類を使います。作業環境などはプロジェクトの既定に従い、外部サービスの更新許可は引き継ぎません。',
                  'Scheduled runs use this request, title, project, repository and kind. Other settings use project defaults. External updates are not authorized.',
                )}
        </p>
        <Button variant="ghost" size="sm" type="button" onClick={close}>
          {say('元の依頼に戻る', 'Return to request')}
        </Button>
      </div>
      {!ready || !project || (registered && !preview) ? (
        <p role="status" className="text-sm">
          {say('プロジェクトの選択と確認が必要です。', 'Choose a project and wait for the check.')}
        </p>
      ) : choice.kind === 'review' ? (
        <StartReview {...common} initialUrl={choice.url} preview={preview} />
      ) : choice.kind === 'bundle' ? (
        preview && (
          <BundleForm
            submission={bundle}
            project={project}
            preview={preview}
            api={props.api}
            onCancel={close}
            select={created}
            shared={{
              request,
              title,
              target: target ?? '',
              environment: plan.environment,
              backend: plan.backend,
            }}
          />
        )
      ) : (
        <>
          {!intake && (
            <p role="status" className="text-sm">
              {say(
                '上の欄で使えなくなった条件を選び直してください。',
                'Choose a replacement for the unavailable option above.',
              )}
            </p>
          )}
          {/* Keep date and ticket inputs mounted while the user replaces an unavailable choice. */}
          <fieldset className="min-w-0" hidden={!intake} disabled={!intake}>
            <Automation
              {...common}
              mode={choice.kind}
              shared={{
                url: choice.kind === 'ticket' ? choice.url : '',
                preview,
                ...intake,
                recurring: { request, title, mode: plan.mode },
              }}
            />
          </fieldset>
        </>
      )}
    </div>
  );
}
