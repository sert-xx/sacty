'use client';

import { Play } from 'lucide-react';
import { type ComponentProps, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { counted } from '@/features/contexts/model';
import type { Api } from '@/lib/api';
import { read, say, type Text } from '@/lib/locale';
import { projectNames, registration } from '@/lib/projects';
import type { Catalog, Task } from '@/lib/types';
import {
  callsAgent,
  changeProject,
  check,
  demoNote,
  type Draft,
  draftNote,
  droppedFrom,
  droppedNote,
  edited,
  type FieldName,
  isOutdated,
  isRefused,
  keepLost,
  lostChoice,
  needsReread,
  optionalLenses,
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
import { Field, type FieldMark, hintId, named, Section, SelectField } from './fields';
import { failedNotice, replyProblem, sentNotice } from './notices';
export { failedNotice, replyProblem, sentNotice } from './notices';
import { IntakeTools } from './entry';
import { LinkHints, useServiceSelection } from './linked-services';
import { useVariant, VariantFields } from './variants';
import { KindField } from './kind-field';
import { checkMode, lostMode } from './kinds';
import { OtherDrafts } from './other-drafts';
import { outcomeOf } from './outcome';
import { PlaceFields } from './place-fields';
import { ContextPreview, ProjectSurvey } from './preview';
import {
  LostSources,
  MissingOrigin,
  NoProjects,
  ProjectBrief,
  ProjectReread,
  ProjectUpdate,
} from './project-brief';
import { needsCode } from './registered';
import { RunFields } from './run-fields';
import { SentRecord } from './sent-record';
import { checkRefs, lostRefs, SourcePicker, useSources } from './sources';
import { StartSummary } from './start-summary';
import {
  leftover,
  recordOf,
  rememberKind,
  rewritten,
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
  follow?: Seed['follow'];
  /** 画面が残っている間に登録できたときだけ呼ぶ。 */
  onCreated: (id: string) => void;
  onCancel?: () => void;
  /** 出ている間に言語を切り替えても読めるよう、対訳のまま渡す。 */
  notify: (message: Text | string) => void;
  /** catalog を読み直し、今の内容を読めたかを返す。読めたときは、その内容を渡し終えている。 */
  refresh: () => Promise<boolean>;
}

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
    follow: props.follow,
  };
  // 設定の読み直しだけで、書いている依頼を別のものに切り替えない。
  const wanted = JSON.stringify([initialRefs, initialProject, initialMode, props.follow?.source]);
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
  /** プロジェクトを替えて消えた入力。知らせるためだけに持ち、入力し直すまで示す。 */
  const [dropped, setDropped] = useState(unfinished.dropped);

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
  // 書いてあるのに種類を控えていなければ、見せる前に控え、後で設定が替わっても黙って替えない。
  if (!entered.mode) {
    const remembered = rememberKind(draft, origin, plan, fixed);
    if (remembered !== draft) setDraft(remembered);
  }
  /** 渡せなくなった参照。元のプロジェクトもなければ、MissingOrigin が理由と外す操作を示す。 */
  const stranded = missing ? noRefs : lostRefs(catalog, draft, plan);
  /** 今の設定から作る欄が、送った内容と食い違うとき。元の選択は、書き直すときに変更点を示すため替えない。 */
  const canSwitch = !child && !plan.issue && !plan.preparing && !draft.refs.length && !locked;
  const variant = useVariant(props, draft, plan, canSwitch);
  const special = variant.choice;
  const services = useServiceSelection(
    catalog,
    plan,
    !special && !plan.issue && !plan.preparing,
    Boolean(draft.request.trim()),
  );
  const inputForDraft = () => services.authorize(toInput(catalog, draft, plan));
  const record = sent ? recordOf(sent, inputForDraft()) : null;
  // 本人が選んだ規約は、既定が替わっても変わらない。選んでいないときだけ、使うことになる既定を比べる。
  const standard = draft.context ? '' : plan.context;
  const current = entry && !look.preview ? null : shownOf(catalog, project, look.preview, plan.run, standard);
  const confirmed = useShown(current, callsAgent(plan), unfinished.shown, refresh);
  // 設定に直接書いた内容と登録の方法の変更点も、Git から読んだ内容の変更点と同じ所で示す。
  const update: ProjectLook = {
    ...look,
    changes: [...new Set([...confirmed.changes, ...look.changes])],
  };
  // 確認が進んで古くなったエラーや、変更点の案内と重なるエラーを残さない。
  const note = replacement(reported, update);
  const usable = reported?.field === 'refs' && !stranded.length;
  const problem = note === null && !usable ? reported : null;
  // 同じ内容の送り直しは、今の内容の確認を待たない。
  const held = busy || (!locked && (look.loading || confirmed.loading));
  const lost = lostChoice(plan);
  const target = targetField(draft, plan);
  const surveyed = surveyTarget(plan);
  /** この実行先で使えるものがなくても、作業環境を使うプロジェクトか。 */
  const equipped = Boolean(plan.run?.permitted.length);
  const unfit = plan.registered?.unfit ?? '';
  const lostKind = lostMode(draft, plan);
  // 種類を選び直すまでは、仮の種類で始まることを説明しない。
  const outcome = lostKind ? null : outcomeOf(catalog, draft, plan);
  const simulated = outcome ? demoNote(plan) : '';
  const recipients = outcome ? sendNote(catalog, plan) : '';
  const drafting = outcome ? draftNote(catalog, plan) : '';
  const limited = Boolean(look.preview?.stops?.length);
  // 前後の文は StartSummary が付ける。英語は Once の後に続く節にする。
  let waitingFor = say(
    'プロジェクトの今の内容を確かめられる',
    'the current state of the project has been checked',
  );
  // 参照を渡せない設定では成果を読み込まないので、待っても元のプロジェクトは分からない。
  if (!plan.project && child && stranded.length) waitingFor = say('参照を外す', 'you remove the references');
  else if (!plan.project)
    waitingFor = child
      ? say('引き継ぐ成果を確かめられる', 'the result you are continuing from has been checked')
      : say('プロジェクトを選ぶ', 'you choose a project');
  else if (lostKind) waitingFor = say('種類を選び直す', 'you choose another kind of task');
  const manual = !plan.issue && !plan.preparing;
  /** 最初に直す欄。 */
  let main: FieldName = 'request';
  if (plan.issue) main = 'issue';
  else if (plan.preparing) main = 'mode';
  const example = child ? null : sample(catalog);
  // プロジェクトを決めて開いた画面から、別のプロジェクトのデモへ移らない。
  const demo = !seed.project || example?.project === seed.project ? example : null;
  const trying = demo !== null && draft.title === demo.title;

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
      dropped: dropped && droppedFrom(dropped, draft),
      shown: confirmed.shown,
      seen: look.seen,
    });
  });

  const replace = (next: Draft) => {
    setDraft(next);
    setProblem(null);
  };
  const edit = (change: Partial<Draft>) => replace(edited(draft, plan, change, fixed));
  /** 続けて替えても、前に消えた分の知らせを残す。known は、本人が消すと決めたものを除いた、替える前の入力。 */
  const chooseProject = (name: string, known = draft) => {
    if (special?.kind !== 'schedule' && (project || !variant.linked))
      variant.set(variant.linked ? { kind: variant.linked, url: '' } : undefined);
    const next = changeProject(draft, name);
    replace(next);
    setDropped((last) => droppedFrom(known, next, last));
  };
  /** 入力をすべて置き換える。前の入力についての知らせは残さない。 */
  const restart = (next: Draft) => {
    replace(next);
    setDropped(undefined);
  };
  /** 見本のままなら白紙に戻し、書き換えていれば「ほかの書きかけ」に残す。 */
  const leaveDemo = (example: Draft) => {
    const next: Seed = { ...seed, refs: noRefs };
    if (rewritten(draft, example)) onSwitch(store.fresh(next));
    else restart(seedDraft(next));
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
  /** 送る前に知らせること。送った記録を示す間は、画面にない。 */
  const cautions = [
    plan.issue ? 'existing' : '',
    limited ? 'limited' : '',
    simulated && 'simulated',
    recipients && 'recipients',
    drafting && 'drafting',
  ];
  const told = [unconfirmed ? 'unconfirmed' : '', ...(record ? [] : cautions)]
    .filter(Boolean)
    .map(fieldId)
    .join(' ');
  const describe = (name: FieldName, hint: boolean) => ({
    'aria-invalid': problem?.field === name || undefined,
    'aria-describedby':
      [hint ? hintId(fieldId(name)) : '', problem?.field === name ? errorId : ''].filter(Boolean).join(' ') ||
      undefined,
  });
  const mark = (name: FieldName): FieldMark => ({
    id: fieldId(name),
    name,
    invalid: problem?.field === name,
    describedBy: problem?.field === name ? errorId : undefined,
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
    chooseProject(missing, { ...draft, refs: noRefs });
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

  /** 渡せない参照だけをまとめて外す。種類とプロジェクトは、成果を確かめる前でも控えたものを残し、既定に替えない。 */
  const dropRefs = () => {
    const kept = rememberKind(draft, origin, plan);
    setOrigin(noRefs);
    replace({ ...kept, refs: noRefs, project: plan.project || draft.project });
    // 押したボタンは消え、選択欄は次の描画で使えるようになる。
    window.requestAnimationFrame(() => reveal(plan.project ? main : 'project'));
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
    // 記録を示している間に読めた変更点は、まだ見せていない。読み直すと消えるので、そのまま示す。
    if (record && look.changes.length) confirmed.expect();
    else catchUp();
    // 押したボタンは消え、入力欄は次の描画で使えるようになる。
    window.requestAnimationFrame(() => reveal(main));
  };

  const failed = (error: unknown) => {
    store.fail(unfinished.id, isRefused(error));
    const uncertain = store.sent(unfinished.id) !== undefined;
    if (!mounted.current) {
      notify(failedNotice(error, uncertain));
      return;
    }
    setProblem(replyProblem(error, !uncertain && isOutdated(error)));
    // 見た内容と食い違った可能性がある。登録できたか分からない間は、送る内容が決まっているので読み直さない。
    if (!uncertain && needsReread(error)) catchUp();
  };

  const submit = async () => {
    const before = store.sent(unfinished.id);
    if (before?.sending) return;
    // 見せた後に設定が替わっていたら、今回は送らず、変更点を確かめてもらう。
    if (!before && confirmed.hold()) return;
    // 登録できたか分からない依頼は、設定が変わっていても、前と同じ内容だけを送り直す。
    const found = before ? null : (checkRefs(stranded) ?? check(draft, plan) ?? checkMode(draft, plan));
    // 読み直している間に続けて押されても、受け付けられなかった理由を消さない。
    if (found?.unchecked && look.loading && reported) return;
    setProblem(found);
    if (found) {
      // 確認中は待つだけで、直す欄はない。フォーカスを動かさない。
      if (found.field && !look.loading) reveal(found.field);
      if (found.reread) catchUp();
      return;
    }
    const { input, key } = store.begin(unfinished.id, before?.input ?? inputForDraft());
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
      notify(sentNotice(input, false));
      void refresh();
      return;
    }
    onSwitch(store.fresh(seed));
    notify(sentNotice(input, true));
    onCreated(task.id);
  };

  const criteria = (
    <Field
      id={fieldId('criteria')}
      label={
        plan.mode === 'quick'
          ? say('受け入れ条件', 'Acceptance criteria')
          : say('受け入れ条件（任意）', 'Acceptance criteria (optional)')
      }
      hint={say(
        '1 行に 1 件、5 件まで。満たすべきことを短い文で書いてください。',
        'One per line, up to 5. Describe what must be true in short sentences.',
      )}
    >
      <Textarea
        id={fieldId('criteria')}
        name="criteria"
        className="min-h-20"
        value={draft.criteria}
        placeholder={say(
          '例: 在庫より多く出庫した場合は 0 を返す',
          'Example: Return 0 when more is shipped than in stock',
        )}
        onChange={(event) => edit({ criteria: event.target.value })}
        {...describe('criteria', true)}
      />
    </Field>
  );

  return (
    <div className="@container mx-auto w-full max-w-6xl min-w-0">
      <fieldset
        disabled={store.bundling(unfinished.id)}
        className={special ? 'mx-auto min-w-0 max-w-3xl space-y-4' : 'min-w-0'}
      >
        <form
          ref={form}
          noValidate
          aria-labelledby={fieldId('heading')}
          aria-busy={busy}
          className={
            special
              ? 'min-w-0'
              : 'grid min-w-0 items-start gap-6 @4xl:grid-cols-[minmax(0,1fr)_minmax(18rem,32%)]'
          }
          onSubmit={(event) => {
            event.preventDefault();
            if (!special) void submit();
          }}
        >
          <div className="min-w-0 space-y-5">
            <fieldset disabled={busy} className="min-w-0 space-y-5">
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h1 id={fieldId('heading')} className="text-xl">
                    {child
                      ? say('この成果から依頼', 'New task from this result')
                      : say('新しい依頼', 'New task')}
                  </h1>
                  {!child && !locked && <IntakeTools {...props} initialProject={project} />}
                </div>
                {initialRefs.length && !orchestrated && !record && !stranded.length ? (
                  <p className="text-sm text-muted-foreground">
                    {say(
                      '今の設定では、成果を引き継いだ依頼を作れません。必要な内容は本文に書いてください。',
                      'With the current settings, a task cannot continue from a result. Write what is needed in the request.',
                    )}
                  </p>
                ) : null}
                {resumed || unconfirmed ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <p className={`min-w-0 wrap-anywhere ${unconfirmed ? '' : 'text-muted-foreground'}`}>
                      {unconfirmed
                        ? say(
                            'この依頼は、登録できたか確認できていません。入力を止めています。続け方は下のボタンで選べます。',
                            'Sacty could not confirm whether this task was registered, so the form is locked. Use the buttons below to choose how to continue.',
                          )
                        : say('前に書いた内容の続きです。', 'This is what you wrote earlier.')}
                    </p>
                    <Button variant="outline" size="sm" onClick={() => onSwitch(store.fresh(seed))}>
                      {say('白紙から書く', 'Start with a blank form')}
                    </Button>
                  </div>
                ) : null}
                {store.sending(unfinished.id).map((other) => (
                  <p key={other.key} role="status" className="text-sm wrap-anywhere">
                    {say(
                      `「${sentName(other)}」を登録しています。終わると一覧に出るので、もう一度書く必要はありません。`,
                      `Sending “${sentName(other)}”. It appears in the task list when this is done, so you do not need to write it again.`,
                    )}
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

            {record ? <SentRecord id={fieldId('record')} input={record} rows={sources.rows} /> : null}
            <Entries open={!record} disabled={locked} className="min-w-0 space-y-5">
              {manual ? (
                <Field
                  id={fieldId('request')}
                  label={say('何を実現したいですか', 'What do you want to achieve?')}
                >
                  <Textarea
                    id={fieldId('request')}
                    name="request"
                    className="max-h-[50dvh] min-h-36 px-3.5 py-3 md:text-base"
                    value={draft.request}
                    placeholder={
                      !child
                        ? say(
                            '例: 通知が遅れる条件を調べて。企画メモや前提条件も、そのまま貼り付けられます。',
                            'Example: Find out when notifications are delayed. You can also paste planning notes and assumptions as they are.',
                          )
                        : plan.mode === 'plan'
                          ? say(
                              '例: @1 の提案に沿って実装して。今の一覧の並び順は変えないで',
                              'Example: Follow the plan in @1, but keep the current sort order of the list',
                            )
                          : say(
                              '例: この調査から改善エピックを作って',
                              'Example: Draft an improvement epic from this research',
                            )
                    }
                    onChange={(event) => edit({ request: event.target.value })}
                    {...describe('request', false)}
                  />
                </Field>
              ) : null}
              {services.fields}
              {!special && <LinkHints links={variant.hints} choose={variant.set} />}
              {plan.issue ? (
                <Field
                  id={fieldId('issue')}
                  label={entry ? say('Issue の URL', 'Issue URL') : say('Issue 番号', 'Issue number')}
                  hint={say(
                    `${plan.github || 'GitHub'} の Issue を読み込みます。「受け入れ条件」の見出しに箇条書きがあれば、条件として扱います。`,
                    `Reads the Issue from ${plan.github || 'GitHub'}. If it has a bulleted list under the heading “Acceptance criteria”, that list is used as the acceptance criteria.`,
                  )}
                >
                  <Input
                    id={fieldId('issue')}
                    name="issue"
                    inputMode={entry ? 'url' : 'numeric'}
                    autoComplete="off"
                    className={entry ? undefined : 'max-w-48'}
                    value={draft.issue}
                    placeholder={
                      entry
                        ? say(
                            '例: https://github.com/所有者/リポジトリ/issues/42',
                            'Example: https://github.com/owner/repository/issues/42',
                          )
                        : say('例: 42', 'Example: 42')
                    }
                    // 別の Issue にしたら、前の Issue で決まっていた対象に縛らない。
                    onChange={(event) => edit({ issue: event.target.value, shown: '' })}
                    {...describe('issue', true)}
                  />
                </Field>
              ) : null}
              {/* 前からある依頼かはサーバーだけが分かる。一覧から推測せず、どの Issue でも送る前に伝える。 */}
              {plan.issue ? (
                <p id={fieldId('existing')} className="text-sm wrap-anywhere">
                  {say(
                    '同じ Issue の依頼がすでにあれば、その依頼を上書きしません。種類や実行先などをここで選んでも反映されず、前の依頼がそのまま開くことがあります。',
                    'If a task for the same Issue already exists, it is not overwritten. The choices you make here, such as the kind of task or the backend, may not be applied, and the earlier task may open as it is.',
                  )}
                </p>
              ) : null}
              {/* 先に触れる操作を入力欄にするため、入力欄より後に置く。 */}
              {!special && (plan.github || plan.issue) && !plan.preparing ? (
                <Button
                  variant="link"
                  size="sm"
                  className="-mt-2 px-0"
                  onClick={() => edit({ source: plan.issue ? 'manual' : 'issue' })}
                >
                  {plan.issue
                    ? say('文章で依頼する', 'Write the request instead')
                    : say('GitHub Issue から依頼する', 'Start from a GitHub Issue')}
                </Button>
              ) : null}
              {leftover(draft, plan) ? (
                <p role="status" className="text-sm wrap-anywhere text-muted-foreground">
                  {say(
                    'ほかに書いた依頼の内容は、今回は送りません。登録した後も「新しい依頼」に残します。',
                    'The other request you wrote is not sent this time. It stays in “New task” after you submit.',
                  )}
                </p>
              ) : null}

              {/* 選び直す欄と送信ボタンの間を空けないよう、変更点は選択欄より前に置く。 */}
              {unconfirmed ? null : (
                // 続けて替わったときも、見える所へ動かして読み上げ直す。言語を切り替えただけでは繰り返さない。
                <ProjectUpdate key={confirmed.round} look={update} lost={lost} />
              )}
              <PlaceFields
                kind={
                  <KindField
                    id={fieldId('mode')}
                    plan={plan}
                    lost={lostKind}
                    invalid={problem?.field === 'mode'}
                    describedBy={problem?.field === 'mode' ? errorId : undefined}
                    extra={canSwitch || !!variant.linked}
                    repeating={special?.kind === 'schedule'}
                    linked={variant.linked}
                    onChange={(mode) => {
                      if (!variant.select(mode)) edit({ mode });
                    }}
                  />
                }
                hideTarget={special?.kind === 'bundle' || special?.kind === 'review'}
                add={variant.add}
                catalog={catalog}
                plan={plan}
                target={target}
                preview={look.preview}
                child={child}
                checking={sources.loading}
                dropped={dropped ? droppedNote(dropped, draft) : ''}
                mark={mark}
                onProject={chooseProject}
                // 使えなくなった対象を選び直したら、今選べる相談で依頼する。コードを変え得る種類になるときと、
                // ほかの場合は、種類の選び直しを省かない。
                onTarget={(name) => {
                  const asking =
                    special?.kind !== 'schedule' && lost?.field === 'target' && !needsCode(plan.mode);
                  edit({ target: name, shown: '', ...(asking && { mode: plan.mode }) });
                }}
              />
              {missing ? <MissingOrigin project={missing} onRelease={release} /> : null}
              {stranded.length ? (
                <LostSources refs={stranded} rows={sources.rows} onRelease={dropRefs} />
              ) : null}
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

              {variant.timing}
              {!special && (
                <>
                  {orchestrated && !plan.preparing ? (
                    <SourcePicker sources={sources} project={plan.project} refs={draft.refs} onChange={cite} />
                  ) : null}
                  {manual && plan.mode === 'quick' ? criteria : null}
                  {/* 使える作業環境は、作業対象と種類で決まる。登録自体が使えなければ、選んでも依頼できない。 */}
                  {entry?.fault ? null : (
                    <RunFields
                      catalog={catalog}
                      draft={draft}
                      plan={plan}
                      preview={look.preview}
                      pending={lostKind !== ''}
                      mark={mark}
                      noteId={fieldId('run')}
                      onChange={edit}
                    />
                  )}
                </>
              )}
            </Entries>

            <Entries open={!record && !special} disabled={locked} className="min-w-0 border-b border-border">
              {manual ? (
                <Section
                  title={
                    plan.mode === 'quick'
                      ? say('タイトル', 'Title')
                      : say('タイトル・受け入れ条件', 'Title and acceptance criteria')
                  }
                  note={titleOf(draft)}
                >
                  <Field
                    id={fieldId('title')}
                    label={say('タイトル（任意）', 'Title (optional)')}
                    hint={say(
                      '空欄なら、依頼の最初の文から付けます。',
                      'If empty, it is taken from the first sentence of your request.',
                    )}
                  >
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
                title={say('実行の設定・変更範囲', 'Run settings and editable paths')}
                note={
                  lost?.field === 'context'
                    ? say('規約を選び直してください', 'Choose the rules again')
                    : pathsNote(draft, plan.notes || plan.preparing, Boolean(dropped?.paths))
                }
              >
                {/* 登録したプロジェクトの規約は Git の定義で決まり、ここでは選ばない。 */}
                {plan.contexts.length || plan.context ? (
                  <SelectField
                    {...mark('context')}
                    label={say('規約', 'Rules')}
                    value={plan.context}
                    options={keepLost(
                      plan.context,
                      named(
                        plan.contexts,
                        equipped ? say('作業環境に合わせる', 'Match the environment') : undefined,
                      ),
                    )}
                    onChange={(context) => edit({ context })}
                  />
                ) : null}
                {plan.notes || plan.preparing ? (
                  <p className="text-xs wrap-anywhere text-muted-foreground">{scopeNote(catalog, plan)}</p>
                ) : (
                  <Field
                    id={fieldId('paths')}
                    label={say('変更可能なパス（任意）', 'Editable paths (optional)')}
                    hint={say(
                      `1 行に 1 件。${scopeNote(catalog, plan)}`,
                      `One per line. ${scopeNote(catalog, plan)}`,
                    )}
                  >
                    <Textarea
                      id={fieldId('paths')}
                      name="paths"
                      value={draft.paths}
                      placeholder={
                        (plan.registered?.scope ?? catalog.projects[plan.project]?.allowed_paths)?.join('\n') ||
                        say('例: src/stock.mjs', 'Example: src/stock.mjs')
                      }
                      onChange={(event) => edit({ paths: event.target.value })}
                      {...describe('paths', true)}
                    />
                  </Field>
                )}
                {orchestrated ? (
                  <p className="text-xs text-muted-foreground">
                    {say(
                      `要件・設計を先に承認する場合は、独立した作業の分担を選べます。検証後は受け入れ条件・委任範囲・既存の動作を別々に観測し、${catalog.orchestrator} が指摘をまとめて判断します。`,
                      `If you approve the requirements and design first, you can choose to divide independent work. After verification, the acceptance criteria, the delegated scope, and existing behavior are observed separately, and ${catalog.orchestrator} weighs the findings and decides.`,
                    )}
                  </p>
                ) : (
                  <fieldset className="min-w-0 space-y-1 text-sm">
                    <legend className="font-medium">{say('レビュー観点', 'Review perspectives')}</legend>
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      <label className="flex items-center gap-2">
                        <input type="checkbox" className="accent-primary" disabled checked readOnly />
                        {say('受け入れ条件（必須）', 'Acceptance criteria (required)')}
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
                          {read(label)}
                        </label>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {say(
                        '追加した観点ごとに、独立したレビューを 1 回行います。',
                        'Each perspective you add gets one independent review.',
                      )}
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
                    environments={entry !== undefined || equipped}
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
            </Entries>
          </div>
          {!special && (
            <aside className="min-w-0 space-y-4 rounded-xl border bg-card p-4 @4xl:sticky @4xl:top-4">
              {!record && (
                <>
                  {' '}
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
                </>
              )}
              {services.summary.length > 0 && !record && (
                <div className="space-y-1 text-sm wrap-anywhere">
                  <h3 className="font-medium">{say('外部サービス', 'External services')}</h3>
                  {services.summary.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                </div>
              )}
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
                  {say(
                    '同じ内容で送り直しても、依頼は 2 件になりません。すでに一覧にあれば、送り直す必要はありません。内容を変えるときは、一覧にないことを確かめてから「別の依頼として書き直す」を選んでください。',
                    'Sending the same content again does not create a second task. If the task is already in the list, you do not need to send it again. To change the content, first make sure the task is not in the list, then select “Rewrite as a separate task”.',
                  )}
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
                  {busy
                    ? say('登録しています…', 'Submitting…')
                    : unconfirmed
                      ? say('同じ内容で送り直す', 'Send the same content again')
                      : say('依頼する', 'Submit task')}
                </Button>
                {unconfirmed ? (
                  <Button variant="outline" size="lg" disabled={busy} onClick={separate}>
                    {say('別の依頼として書き直す', 'Rewrite as a separate task')}
                  </Button>
                ) : null}
                {demo && trying ? (
                  <Button variant="ghost" size="lg" disabled={locked} onClick={() => leaveDemo(demo)}>
                    {say('デモをやめる', 'Leave the demo')}
                  </Button>
                ) : null}
                {/* デモは入力を置き換えるため、何か書いてあるときは出さない。 */}
                {demo && !written({ draft, origin }) ? (
                  <Button variant="outline" size="lg" disabled={locked} onClick={() => restart(demo)}>
                    <Play aria-hidden="true" />
                    {say('在庫表示のデモを試す', 'Try the inventory demo')}
                  </Button>
                ) : null}
                {onCancel ? (
                  <Button variant="ghost" size="lg" className="ml-auto" disabled={busy} onClick={onCancel}>
                    {say('戻る', 'Back')}
                  </Button>
                ) : null}
              </div>
            </aside>
          )}
        </form>
        {special && (
          <VariantFields
            props={props}
            plan={plan}
            draft={draft}
            preview={look.preview}
            choice={special}
            bundle={{
              begin: (text) => store.beginBundle(unfinished.id, text),
              failed: () => store.finishBundle(unfinished.id, false),
            }}
            close={() => variant.set(undefined)}
            ready={!held && !entry?.fault && !look.error}
            created={(id) => {
              if (special.kind === 'bundle') store.finishBundle(unfinished.id, true);
              if (mounted.current) onCreated(id);
            }}
          />
        )}
      </fieldset>
    </div>
  );
}

/** 入力欄のまとまり。送った記録を示す間は、今の設定から作った欄を描かない。 */
function Entries({ open, ...rest }: ComponentProps<'fieldset'> & { open: boolean }) {
  return open ? <fieldset {...rest} /> : null;
}

/** 閉じたままでも、範囲を絞っていることと、プロジェクトを替えて絞り込みが外れたことが分かるようにする。 */
function pathsNote(draft: Draft, hidden: boolean, dropped: boolean): string {
  if (hidden) return '';
  const count = split(draft.paths).length;
  if (count) return say(`変更できるパスを ${count} 件に限定`, `Changes limited to ${counted(count, 'path')}`);
  return dropped ? say('変更可能なパスは引き継いでいません', 'Editable paths not carried over') : '';
}
