'use client';

import { Play } from 'lucide-react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { Api } from '@/lib/api';
import { projectLabel, projectNames, registration } from '@/lib/projects';
import type { Catalog, Lens, Task } from '@/lib/types';
import {
  backendLabel,
  callsAgent,
  changeProject,
  check,
  demoNote,
  type Draft,
  draftNote,
  droppedNote,
  environmentOptions,
  type FieldName,
  isOutdated,
  isRefused,
  keepLost,
  lostChoice,
  messageOf,
  needsReread,
  type Problem,
  projectOf,
  rememberTarget,
  sample,
  scopeNote,
  sendNote,
  settle,
  split,
  surveyPath,
  surveyTarget,
  targetField,
  titleFrom,
  titleOf,
  toInput,
} from './draft';
import { Field, hintId, named, type Option, Section, SelectField } from './fields';
import { KindField } from './kind-field';
import { checkMode, lostMode } from './kinds';
import { OtherDrafts } from './other-drafts';
import { outcomeOf } from './outcome';
import { ContextPreview, ProjectSurvey } from './preview';
import { MissingOrigin, NoProjects, ProjectBrief, ProjectReread, ProjectUpdate } from './project-brief';
import { takesPack, targetPlace } from './registered';
import { SourcePicker, useSources } from './sources';
import { StartSummary } from './start-summary';
import {
  leftover,
  type Seed,
  seedDraft,
  sentName,
  type Unfinished,
  unfinishedFor,
  type UnfinishedStore,
  written,
} from './unfinished';
import { type ProjectLook, replacement, useProject } from './use-project';
import { shownOf, useShown } from './use-shown';

export interface NewTaskProps {
  api: Api;
  catalog: Catalog;
  /** 引き継ぐ成果の版。あるときは、その成果と同じプロジェクトに固定する。 */
  initialRefs: string[];
  /** 今の画面で選んでいるプロジェクトの登録名。成果を引き継ぐときは使わない。 */
  initialProject?: string;
  /** 成果から開発へ進むと明示した操作のときだけ渡す。種類の初期値になるだけで、送信はしない。 */
  initialMode?: 'plan';
  /** 画面が残っている間に登録できたときだけ呼ぶ。 */
  onCreated: (id: string) => void;
  onCancel?: () => void;
  notify: (message: string) => void;
  /** catalog を読み直し、今の内容を読めたかを返す。読めたときは、その内容を渡し終えている。 */
  refresh: () => Promise<boolean>;
}

const optionalLenses: [Lens, string][] = [
  ['scope', '変更範囲'],
  ['maintenance', '保守性'],
];

const noRefs: string[] = [];

/** 今開いている依頼。wanted は開いたときの指定で、変わったら対応する依頼を開き直す。 */
interface Opened {
  store: UnfinishedStore;
  wanted: string;
  unfinished: Unfinished;
  resumed: boolean;
  /** 画面の中で切り替えた。押したボタンが消えるので、入力欄へ移す。 */
  switched: boolean;
}

export function NewTask(props: NewTaskProps) {
  const { api, catalog, initialRefs, initialProject = '', initialMode = '' } = props;
  const listed = projectNames(catalog).length > 0;
  // 書いている間に登録がすべてなくなっても、フォームを閉じて入力を捨てない。
  const [started, setStarted] = useState(listed);
  if (listed && !started) setStarted(true);

  const store = unfinishedFor(api);
  const seed: Seed = {
    refs: catalog.orchestrator ? initialRefs : noRefs,
    project: initialProject,
    mode: initialMode,
  };
  // 設定の読み直しだけで、書いている依頼を別のものに切り替えない。
  const wanted = JSON.stringify([initialRefs, initialProject, initialMode]);
  const show = (unfinished: Unfinished, switched: boolean): Opened => {
    return { store, wanted, unfinished, resumed: store.has(unfinished.id), switched };
  };
  const [state, setState] = useState(() => show(store.open(seed), false));
  let opened = state;
  if (state.store !== store || state.wanted !== wanted) {
    opened = show(store.open(seed), false);
    setState(opened);
  }

  if (!started) return <NoProjects onCancel={props.onCancel} />;
  return (
    <RequestForm
      key={opened.unfinished.id}
      {...props}
      seed={seed}
      opened={opened}
      onSwitch={(next) => setState(show(next, true))}
    />
  );
}

interface RequestFormProps extends NewTaskProps {
  seed: Seed;
  opened: Opened;
  onSwitch: (unfinished: Unfinished) => void;
}

function RequestForm(props: RequestFormProps) {
  const { api, catalog, initialRefs, onCreated, onCancel, notify, refresh, seed, opened, onSwitch } = props;
  const { resumed, store, switched, unfinished } = opened;
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const mounted = useRef(true);
  const [origin, setOrigin] = useState(unfinished.origin);
  const [entered, setDraft] = useState(unfinished.draft);
  const [reported, setProblem] = useState<Problem | null>(null);
  const [dropped, setDropped] = useState('');

  // 送信の結果は画面を移った後にも届くので、状態は部品ではなく控えから読む。
  useSyncExternalStore(store.subscribe, store.version, store.version);
  const sent = store.sent(unfinished.id);
  const busy = sent?.sending ?? false;
  const unconfirmed = sent?.unconfirmed ?? false;
  // 送った内容と画面の内容を食い違わせないよう、登録できたか分からない間も入力を止める。
  const locked = sent !== undefined;

  const orchestrated = Boolean(catalog.orchestrator);
  const child = origin.length > 0;
  const sources = useSources(api, origin[0] ?? '', orchestrated);
  const fixed = child ? sources.project : undefined;
  // 本人が選ぶまでは、引き継ぐ成果に合う種類にしておく。
  const draft: Draft = { ...entered, mode: entered.mode || (child ? sources.mode : '') };
  const project = projectOf(catalog, draft, fixed);
  const missing = project ? '' : (fixed ?? '');
  const entry = registration(catalog, project);
  const look = useProject(api, entry && !entry.fault ? project : '', unfinished);
  const plan = settle(catalog, draft, fixed, look.preview);
  const current = entry && !look.preview ? null : shownOf(catalog, project, look.preview);
  const confirmed = useShown(current, callsAgent(plan), unfinished.shown, refresh);
  // 設定に直接書いた内容と登録の方法の変更点も、Git から読んだ内容の変更点と同じ所で示す。
  const update: ProjectLook = {
    ...look,
    changes: [...new Set([...confirmed.changes, ...look.changes])],
  };
  // 確認が進んで古くなったエラーや、変更点の案内と重なるエラーを残さない。
  const note = replacement(reported, update);
  const problem = note === null ? reported : null;
  // 同じ内容の送り直しは、今の内容の確認を待たない。
  const held = busy || (!locked && (look.loading || confirmed.loading));
  const lost = lostChoice(plan);
  const target = targetField(draft, plan);
  const surveyed = surveyTarget(plan);
  const place = targetPlace(look.preview, plan.registered?.target ?? '');
  const unfit = plan.registered?.unfit ?? '';
  const lostKind = lostMode(draft, plan);
  // 種類を選び直すまでは、仮の種類で始まることを説明しない。
  const outcome = lostKind ? null : outcomeOf(catalog, draft, plan);
  const simulated = outcome ? demoNote(plan) : '';
  const recipients = outcome ? sendNote(catalog, plan) : '';
  const drafting = outcome ? draftNote(catalog, plan) : '';
  const limited = Boolean(look.preview?.stops?.length);
  let waitingFor = 'プロジェクトの今の内容を確かめられる';
  if (!plan.project) waitingFor = child ? '引き継ぐ成果を確かめられる' : 'プロジェクトを選ぶ';
  else if (lostKind) waitingFor = '種類を選び直す';
  const manual = !plan.issue && !plan.preparing;
  /** 最初に直す欄。 */
  let main: FieldName = 'request';
  if (plan.issue) main = 'issue';
  else if (plan.preparing) main = 'mode';
  const example = child ? null : sample(catalog);
  // プロジェクトを決めて開いた画面から、別のプロジェクトのデモへ移らない。
  const demo = !seed.project || example?.project === seed.project ? example : null;
  const trying = demo !== null && draft.title === demo.title;
  const projects = plan.projects.map((name): Option => [name, projectLabel(catalog, name)]);
  const waiting = sources.loading ? '確認しています…' : '未選択';
  if (!plan.project) projects.unshift(['', child ? waiting : '選んでください']);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (switched)
      form.current
        ?.querySelector<HTMLElement>(
          '[name="request"]:enabled, [name="issue"]:enabled, [name="project"]:enabled, [type="submit"]',
        )
        ?.focus();
  }, [switched]);

  // 画面を移っても続きを書けるよう、表示するたびに控える。決まっていた対象も残し、開き直したときに黙って替えない。
  useEffect(() => {
    const chosen = draft.project || plan.project;
    store.keep({
      id: unfinished.id,
      origin,
      project: plan.project || draft.project,
      draft: { ...rememberTarget(draft, plan), project: chosen },
      shown: confirmed.shown,
      seen: look.seen,
    });
  });

  const replace = (next: Draft) => {
    setDraft(next);
    setProblem(null);
  };
  // 書き始めた後に登録が増えても、既定だったプロジェクトを黙って替えない。
  const edit = (change: Partial<Draft>) =>
    replace({ ...draft, project: draft.project || plan.project, ...change });
  const chooseProject = (name: string) => {
    const next = changeProject(draft, name);
    replace(next);
    setDropped(droppedNote(draft, next));
  };
  const reread = () => {
    setDraft((now) => rememberTarget(now, plan));
    confirmed.expect();
    look.reload();
    // Git での登録をやめていたら、定義は何度読んでも得られない。設定も読み直して、今の登録に合わせる。
    void refresh();
  };
  /** 入力はそのままにして、今の内容だけを読み直す。 */
  const catchUp = () => {
    if (plan.registered) reread();
    else confirmed.reload();
  };

  const fieldId = (name: string) => `${id}-${name}`;
  const errorId = fieldId('error');
  const told = [
    unconfirmed ? 'unconfirmed' : '',
    limited ? 'limited' : '',
    simulated && 'simulated',
    recipients && 'recipients',
    drafting && 'drafting',
  ]
    .filter(Boolean)
    .map(fieldId)
    .join(' ');
  const describe = (name: FieldName, hint: boolean) => ({
    'aria-invalid': problem?.field === name || undefined,
    'aria-describedby':
      [hint ? hintId(fieldId(name)) : '', problem?.field === name ? errorId : ''].filter(Boolean).join(' ') ||
      undefined,
  });

  const reveal = (name: FieldName) => {
    const find = (selector: string) => form.current?.querySelector<HTMLElement>(selector);
    const target = find(`[name="${name}"]:checked`) ?? find(`[name="${name}"]`);
    const closed = target?.closest('details');
    if (closed) closed.open = true;
    target?.focus();
  };

  const release = () => {
    setOrigin(noRefs);
    // 今はない名前を残し、本人が選ぶまで既定のプロジェクトに替えない。
    replace(changeProject(draft, missing));
    // 押したボタンは消え、選択欄は次の描画で使えるようになる。
    window.requestAnimationFrame(() => reveal('project'));
  };

  const cite = (refs: string[]) => {
    if (refs.length || !child) {
      edit({ refs });
      return;
    }
    // 参照をすべて外したら、成果に合わせたプロジェクトの固定も外す。選んであるプロジェクトは替えない。
    setOrigin(noRefs);
    edit({ refs, project: plan.project || missing });
  };

  const discard = ({ id: discarded }: Unfinished) => {
    store.discard(discarded);
    // 押したボタンは消えるので、一覧の見出しか入力欄へ移す。
    window.requestAnimationFrame(() => {
      const summary = form.current?.querySelector<HTMLElement>('[data-other-drafts] summary');
      if (summary) summary.focus();
      else reveal(main);
    });
  };

  const separate = () => {
    store.separate(unfinished.id);
    setProblem(null);
    catchUp();
    // 押したボタンは消え、入力欄は次の描画で使えるようになる。
    window.requestAnimationFrame(() => reveal(main));
  };

  const failed = (error: unknown) => {
    const message = messageOf(error);
    store.fail(unfinished.id, isRefused(error));
    const uncertain = store.sent(unfinished.id) !== undefined;
    if (!mounted.current) {
      const result = uncertain ? '依頼を登録できたか確認できませんでした' : '依頼は登録されませんでした';
      notify(`${result}。入力は「新しい依頼」に残っています。${message}`);
      return;
    }
    setProblem({ message, outdated: !uncertain && isOutdated(error) });
    // 見た内容と食い違った可能性がある。登録できたか分からない間は、送る内容が決まっているので読み直さない。
    if (!uncertain && needsReread(error)) catchUp();
  };

  const submit = async () => {
    const before = store.sent(unfinished.id);
    if (before?.sending) return;
    // 見せた後に設定が替わっていたら、今回は送らず、変更点を確かめてもらう。
    if (!before && confirmed.hold()) return;
    // 登録できたか分からない依頼は、設定が変わっていても、前と同じ内容だけを送り直す。
    const found = before ? null : (check(draft, plan) ?? checkMode(draft, plan));
    // 読み直している間に続けて押されても、受け付けられなかった理由を消さない。
    if (found?.unchecked && look.loading && reported) return;
    setProblem(found);
    if (found) {
      // 確認中は待つだけで、直す欄はない。フォーカスを動かさない。
      if (found.field && !look.loading) reveal(found.field);
      return;
    }
    const { input, key } = store.begin(unfinished.id, before?.input ?? toInput(catalog, draft, plan));
    let task: Task;
    try {
      task = await api.post<Task>('/api/tasks', input, { key });
    } catch (error) {
      failed(error);
      return;
    }
    store.complete(unfinished.id);
    // 送っている間に別の画面へ移った人を、作った依頼へ引き戻さない。
    if (!mounted.current) {
      notify('依頼を登録しました。一覧から開けます');
      void refresh();
      return;
    }
    onSwitch(store.fresh(seed));
    notify('依頼を開きました');
    onCreated(task.id);
  };

  const criteria = (
    <Field
      id={fieldId('criteria')}
      label={plan.mode === 'quick' ? '受け入れ条件' : '受け入れ条件（任意）'}
      hint="1 行に 1 件、5 件まで。満たすべきことを短い文で書いてください。"
    >
      <Textarea
        id={fieldId('criteria')}
        name="criteria"
        className="min-h-20"
        value={draft.criteria}
        placeholder="例: 在庫より多く出庫した場合は 0 を返す"
        onChange={(event) => edit({ criteria: event.target.value })}
        {...describe('criteria', true)}
      />
    </Field>
  );

  return (
    <form
      ref={form}
      noValidate
      aria-labelledby={fieldId('heading')}
      aria-busy={busy}
      className="mx-auto w-full max-w-3xl min-w-0 space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <fieldset disabled={busy} className="min-w-0 space-y-5">
        <div className="min-w-0 space-y-2">
          <h1 id={fieldId('heading')} className="text-xl">
            {child ? 'この成果から依頼' : '新しい依頼'}
          </h1>
          {initialRefs.length && !orchestrated ? (
            <p className="text-sm text-muted-foreground">
              今の設定では、成果を引き継いだ依頼を作れません。必要な内容は本文に書いてください。
            </p>
          ) : null}
          {resumed || unconfirmed ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <p className={`min-w-0 wrap-anywhere ${unconfirmed ? '' : 'text-muted-foreground'}`}>
                {unconfirmed
                  ? 'この依頼は、登録できたか確認できていません。入力を止めています。続け方は下のボタンで選べます。'
                  : '前に書いた内容の続きです。'}
              </p>
              <Button variant="outline" size="sm" onClick={() => onSwitch(store.fresh(seed))}>
                白紙から書く
              </Button>
            </div>
          ) : null}
          {store.sending(unfinished.id).map((other) => (
            <p key={other.key} role="status" className="text-sm wrap-anywhere">
              「{sentName(other)}」を登録しています。終わると一覧に出るので、もう一度書く必要はありません。
            </p>
          ))}
        </div>
        <div data-other-drafts="" className="min-w-0 empty:hidden">
          <OtherDrafts
            catalog={catalog}
            entries={store.others(unfinished.id)}
            sentOf={(other) => store.sent(other)}
            rows={sources.rows}
            onResume={onSwitch}
            onDiscard={discard}
          />
        </div>
      </fieldset>

      <fieldset disabled={locked} className="min-w-0 space-y-5">
        {manual ? (
          <Field id={fieldId('request')} label="何を実現したいですか">
            <Textarea
              id={fieldId('request')}
              name="request"
              className="max-h-[50dvh] min-h-36 px-3.5 py-3 md:text-base"
              value={draft.request}
              placeholder={
                !child
                  ? '例: 通知が遅れる条件を調べて。企画メモや前提条件も、そのまま貼り付けられます。'
                  : plan.mode === 'plan'
                    ? '例: @1 の提案に沿って実装して。今の一覧の並び順は変えないで'
                    : '例: この調査から改善エピックを作って'
              }
              onChange={(event) => edit({ request: event.target.value })}
              {...describe('request', false)}
            />
          </Field>
        ) : null}
        {plan.issue ? (
          <Field
            id={fieldId('issue')}
            label={entry ? 'Issue の URL' : 'Issue 番号'}
            hint={`${plan.github || 'GitHub'} の Issue を読み込みます。「受け入れ条件」の見出しに箇条書きがあれば、条件として扱います。`}
          >
            <Input
              id={fieldId('issue')}
              name="issue"
              inputMode={entry ? 'url' : 'numeric'}
              autoComplete="off"
              className={entry ? undefined : 'max-w-48'}
              value={draft.issue}
              placeholder={entry ? '例: https://github.com/所有者/リポジトリ/issues/42' : '例: 42'}
              // 別の Issue にしたら、前の Issue で決まっていた対象に縛らない。
              onChange={(event) => edit({ issue: event.target.value, shown: '' })}
              {...describe('issue', true)}
            />
          </Field>
        ) : null}
        {/* 先に触れる操作を入力欄にするため、入力欄より後に置く。 */}
        {(plan.github || plan.issue) && !plan.preparing ? (
          <Button
            variant="link"
            size="sm"
            className="-mt-2 px-0"
            onClick={() => edit({ source: plan.issue ? 'manual' : 'issue' })}
          >
            {plan.issue ? '文章で依頼する' : 'GitHub Issue から依頼する'}
          </Button>
        ) : null}
        {leftover(draft, plan) ? (
          <p role="status" className="text-sm wrap-anywhere text-muted-foreground">
            ほかに書いた依頼の内容は、今回は送りません。登録した後も「新しい依頼」に残します。
          </p>
        ) : null}

        {/* 選び直す欄と送信ボタンの間を空けないよう、変更点は選択欄より前に置く。 */}
        {unconfirmed ? null : (
          // 続けて替わったときも、見える所へ動かして読み上げ直す。
          <ProjectUpdate key={update.changes.join('\n')} look={update} lost={lost} />
        )}
        <div className="space-y-2">
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <SelectField
              id={fieldId('project')}
              name="project"
              label="プロジェクト"
              value={plan.project}
              options={projects}
              hint={
                child && plan.project
                  ? '引き継ぐ成果と同じプロジェクトです。参照をすべて外すと選べます。'
                  : undefined
              }
              disabled={child}
              invalid={problem?.field === 'project'}
              describedBy={problem?.field === 'project' ? errorId : undefined}
              onChange={chooseProject}
            />
            {target ? (
              <SelectField
                id={fieldId('target')}
                name="target"
                label="作業対象"
                value={target.value}
                options={target.options}
                disabled={!look.preview}
                invalid={problem?.field === 'target'}
                describedBy={problem?.field === 'target' ? errorId : undefined}
                // 使えなくなった対象を選び直したら、今選べる種類で依頼する。ほかの場合は、種類の選び直しを省かない。
                onChange={(name) =>
                  edit({ target: name, shown: '', mode: lost?.field === 'target' ? plan.mode : draft.mode })
                }
              />
            ) : null}
          </div>
          {place ? (
            <p className="text-sm wrap-anywhere text-muted-foreground">
              作業対象 {plan.registered?.target} · {place}
            </p>
          ) : null}
          {dropped ? (
            <p role="status" className="text-sm wrap-anywhere">
              {dropped}
            </p>
          ) : null}
        </div>
        {missing ? <MissingOrigin project={missing} onRelease={release} /> : null}
        {entry ? (
          <ProjectBrief
            entry={entry}
            look={{ ...look, reload: reread }}
            unfit={unfit}
            onChooseBackend={() => reveal('backend')}
            orchestrated={orchestrated}
          />
        ) : unconfirmed ? null : (
          <ProjectReread look={confirmed} />
        )}

        {orchestrated && !plan.preparing ? (
          <SourcePicker sources={sources} project={plan.project} refs={draft.refs} onChange={cite} />
        ) : null}
        <KindField
          id={fieldId('mode')}
          plan={plan}
          lost={lostKind}
          invalid={problem?.field === 'mode'}
          describedBy={problem?.field === 'mode' ? errorId : undefined}
          onChange={(mode) => edit({ mode })}
        />
        {manual && plan.mode === 'quick' ? criteria : null}
        <StartSummary
          id={fieldId('outcome')}
          outcome={outcome}
          waiting={waitingFor}
          limited={
            limited
              ? {
                  id: fieldId('limited'),
                  onShow: () => form.current?.querySelector<HTMLElement>('[data-stops]')?.focus(),
                }
              : null
          }
          simulated={simulated ? <p id={fieldId('simulated')}>{simulated}</p> : null}
          recipients={recipients ? <p id={fieldId('recipients')}>{recipients}</p> : null}
          drafting={drafting ? <p id={fieldId('drafting')}>{drafting}</p> : null}
        />
      </fieldset>

      {problem ? (
        <p id={errorId} role="alert" className="text-sm wrap-anywhere text-destructive">
          {problem.message}
        </p>
      ) : note ? (
        <p role="status" className="text-sm wrap-anywhere">
          {note}
        </p>
      ) : null}
      {unconfirmed ? (
        <p id={fieldId('unconfirmed')} className="text-sm wrap-anywhere">
          同じ内容で送り直しても、依頼は 2
          件になりません。すでに一覧にあれば、送り直す必要はありません。内容を変えるときは、一覧にないことを確かめてから「別の依頼として書き直す」を選んでください。
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {/* 失敗後もキーボードの位置を保つため、disabled ではなく aria-disabled にする。 */}
        <Button
          type="submit"
          size="lg"
          aria-disabled={held}
          aria-describedby={told || undefined}
          className={held ? 'opacity-60' : undefined}
        >
          {busy ? '登録しています…' : unconfirmed ? '同じ内容で送り直す' : '依頼する'}
        </Button>
        {unconfirmed ? (
          <Button variant="outline" size="lg" disabled={busy} onClick={separate}>
            別の依頼として書き直す
          </Button>
        ) : null}
        {demo && trying ? (
          <Button
            variant="ghost"
            size="lg"
            disabled={locked}
            onClick={() => replace(seedDraft({ ...seed, refs: noRefs }))}
          >
            デモをやめる
          </Button>
        ) : null}
        {/* デモは入力を置き換えるため、何か書いてあるときは出さない。 */}
        {demo && !written({ draft, origin }) ? (
          <Button variant="outline" size="lg" disabled={locked} onClick={() => replace(demo)}>
            <Play aria-hidden="true" />
            在庫表示のデモを試す
          </Button>
        ) : null}
        {onCancel ? (
          <Button variant="ghost" size="lg" className="ml-auto" disabled={busy} onClick={onCancel}>
            戻る
          </Button>
        ) : null}
      </div>

      <fieldset disabled={locked} className="min-w-0 border-b border-border">
        {manual ? (
          <Section title={plan.mode === 'quick' ? 'タイトル' : 'タイトル・受け入れ条件'} note={titleOf(draft)}>
            <Field id={fieldId('title')} label="タイトル（任意）" hint="空欄なら、依頼の最初の文から付けます。">
              <Input
                id={fieldId('title')}
                name="title"
                autoComplete="off"
                value={draft.title}
                placeholder={titleFrom(draft.request)}
                onChange={(event) => edit({ title: event.target.value })}
                {...describe('title', true)}
              />
            </Field>
            {plan.mode === 'quick' ? null : criteria}
          </Section>
        ) : null}

        <Section
          title="実行の設定・変更範囲"
          note={
            lost && lost.field !== 'target'
              ? `${lost.label}を選び直してください`
              : unfit
                ? '実行先を選び直してください'
                : pathsNote(draft, plan.notes || plan.preparing)
          }
        >
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            {/* 登録したプロジェクトの規約は Git の定義で決まり、ここでは選ばない。 */}
            {plan.contexts.length || plan.context ? (
              <SelectField
                id={fieldId('context')}
                name="context"
                label="規約"
                value={plan.context}
                options={keepLost(
                  plan.context,
                  named(plan.contexts, plan.environments.length ? '作業環境に合わせる' : undefined),
                )}
                invalid={problem?.field === 'context'}
                describedBy={problem?.field === 'context' ? errorId : undefined}
                onChange={(context) => edit({ context })}
              />
            ) : null}
            {plan.backends.length ? (
              <SelectField
                id={fieldId('backend')}
                name="backend"
                label="実行先"
                value={plan.backend}
                options={keepLost(
                  plan.backend,
                  plan.backends.map((name): Option => {
                    const usable = !look.preview || takesPack(look.preview, name);
                    const label = backendLabel(catalog, name);
                    return [name, usable ? label : `${label}（補助ファイルを渡せません）`];
                  }),
                )}
                invalid={problem?.field === 'backend'}
                describedBy={problem?.field === 'backend' ? errorId : undefined}
                onChange={(backend) => edit({ backend })}
              />
            ) : null}
            {plan.environments.length || plan.environment ? (
              <SelectField
                id={fieldId('environment')}
                name="environment"
                label="作業環境"
                value={plan.environment}
                options={environmentOptions(catalog, plan)}
                invalid={problem?.field === 'environment'}
                describedBy={problem?.field === 'environment' ? errorId : undefined}
                onChange={(environment) => edit({ environment })}
              />
            ) : null}
          </div>
          {plan.notes || plan.preparing ? (
            <p className="text-xs wrap-anywhere text-muted-foreground">{scopeNote(catalog, plan)}</p>
          ) : (
            <Field
              id={fieldId('paths')}
              label="変更可能なパス（任意）"
              hint={`1 行に 1 件。${scopeNote(catalog, plan)}`}
            >
              <Textarea
                id={fieldId('paths')}
                name="paths"
                value={draft.paths}
                placeholder={
                  (plan.registered?.scope ?? catalog.projects[plan.project]?.allowed_paths)?.join('\n') ||
                  '例: src/stock.mjs'
                }
                onChange={(event) => edit({ paths: event.target.value })}
                {...describe('paths', true)}
              />
            </Field>
          )}
          {orchestrated ? (
            <p className="text-xs text-muted-foreground">
              要件・設計を先に承認する場合は、独立した作業の分担を選べます。検証後は受け入れ条件・委任範囲・既存の動作を別々に観測し、
              {catalog.orchestrator} が指摘をまとめて判断します。
            </p>
          ) : (
            <fieldset className="min-w-0 space-y-1 text-sm">
              <legend className="font-medium">レビュー観点</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="accent-primary" disabled checked readOnly />
                  受け入れ条件（必須）
                </label>
                {optionalLenses.map(([lens, label]) => (
                  <label key={lens} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="accent-primary"
                      name="lens"
                      value={lens}
                      checked={draft.lenses.includes(lens)}
                      onChange={(event) => {
                        const rest = draft.lenses.filter((value) => value !== lens);
                        edit({ lenses: event.target.checked ? [...rest, lens] : rest });
                      }}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                追加した観点ごとに、独立したレビューを 1 回行います。
              </p>
            </fieldset>
          )}
          {surveyed !== null ? (
            <ProjectSurvey
              // 前の対象や実行先の結果を、選び直した後の結果として残さない。
              key={surveyPath(plan.project, surveyed, plan.backend)}
              api={api}
              project={plan.project}
              target={surveyed}
              backend={plan.backend}
              environments={entry !== undefined || plan.environments.length > 0}
            />
          ) : null}
          {plan.project && !entry ? (
            <ContextPreview
              api={api}
              project={plan.project}
              context={plan.context}
              orchestrated={orchestrated}
            />
          ) : null}
        </Section>
      </fieldset>
    </form>
  );
}

/** 閉じたままでも、範囲を絞っていることが分かるようにする。 */
function pathsNote(draft: Draft, hidden: boolean): string {
  const count = hidden ? 0 : split(draft.paths).length;
  return count ? `変更できるパスを ${count} 件に限定` : '';
}
