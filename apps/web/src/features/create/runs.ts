// 依頼が動く実行先とイメージ。設定から分かることだけを示し、コードに合うかと受け付けるかはサーバーが決める。
// 通信はしない。登録名とサーバーが返した理由は、言語によらずそのまま示す。
import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { CatalogProject } from '@/lib/types';

export type RunChoice = NonNullable<CatalogProject['runs']>[string];
export type RunImage = NonNullable<RunChoice['environments']>[string];

/** 案内の文に並べる候補の件数。全件は選択欄にある。 */
const shownCandidates = 3;

interface RunScope {
  backend: string;
  /** 人が指定した作業環境。空なら指定していない。 */
  environment: string;
  /** 許可された作業環境。この実行先で使えるとは限らない。 */
  permitted: string[];
  /** Git で登録したプロジェクト。基本のイメージの内容を示せない実行先では、それを使う工程を受け付けない。 */
  registered?: true;
}

/** 今の選択で使う実行先と、サーバーが伝えたイメージ。 */
export interface RunPlan extends RunScope {
  /** base は作業環境を使わない依頼、auto は候補から決める依頼、named は人が指定した依頼。 */
  use: 'base' | 'auto' | 'named';
  /** この実行先の内容。前の版のサーバーと、確認した後に加わった実行先では undefined。 */
  choice?: RunChoice;
  /** サーバーが、実行先ごとの内容を返しているか。 */
  told: boolean;
  /** 人が選んだものの組。同じなのに中身が違えば、選び直しではなく、設定の側が変わっている。 */
  key: string;
}

/** table は、実行先の名前で引く内容。picked は、内容を分ける人の選択。 */
export function runPlan(
  scope: RunScope,
  table: Record<string, RunChoice> | undefined,
  picked: string[],
): RunPlan {
  const automatic = scope.permitted.length ? 'auto' : 'base';
  return {
    ...scope,
    use: scope.environment ? 'named' : automatic,
    choice: lookup(table ?? {}, scope.backend),
    told: table !== undefined,
    key: JSON.stringify(picked),
  };
}

/** 許可された作業環境のうち、この実行先で使えるもの。サーバーが伝えなければ減らさない。 */
export function runnable(permitted: string[], choice: RunChoice | undefined): string[] {
  const known = choice?.environments;
  return known ? permitted.filter((name) => Object.hasOwn(known, name)) : permitted;
}

const imageOf = ({ choice }: Pick<RunPlan, 'choice'>, name: string): RunImage | undefined =>
  lookup(choice?.environments ?? {}, name);

/** 選んだ作業環境を、この実行先で使えない理由。サーバーの文なので訳さない。 */
export const missingReason = (run: RunPlan | undefined, name: string): string =>
  lookup(run?.choice?.missing ?? {}, name) ?? '';

/** 依頼と一緒に送る確認値。見せたものだけを指す。伝えない前の版のサーバーには付けない。 */
export function runValue({ choice, environment, use }: RunPlan): string | undefined {
  if (use === 'named') return lookup(choice?.environments ?? {}, environment)?.preview;
  return use === 'base' ? (choice?.base?.preview ?? choice?.preview) : choice?.preview;
}

/** 確認した後に加わった実行先で、使うイメージをまだ見せていない。 */
export const isUnread = ({ backend, choice, told }: RunPlan): boolean => told && backend !== '' && !choice;

/** 基本のイメージで動く依頼なのに、その内容を示せないため、受け付けられない。 */
const lacksBase = ({ choice, registered, use }: RunPlan): boolean =>
  registered === true && use === 'base' && choice?.preview !== undefined && !choice.base;

/** 同じ選択のまま実行先だけを替えても、受け付けられないと分かっているか。 */
export const refuses = (run: RunPlan, choice: RunChoice | undefined): boolean =>
  choice?.problem !== undefined || lacksBase({ ...run, choice });

/** 今の組み合わせでは受け付けられないと分かっている理由。なければ空文字列。 */
export function runProblem(run: RunPlan | undefined): string {
  if (!run?.told) return '';
  const { backend, choice, permitted, use } = run;
  if (!backend)
    return say(
      '使える実行先がないため、今は依頼できません。運用者に設定を確認してください。',
      'No backend is available, so this task cannot be submitted right now. Check the settings with your operator.',
    );
  if (choice?.problem !== undefined)
    return say(
      `実行先 ${backend} では、この依頼を受け付けません。別の実行先を選ぶか、運用者に設定を確認してください。${choice.problem}`,
      `Backend ${backend} does not accept this task. Choose another backend, or check the settings with your operator. ${choice.problem}`,
    );
  if (lacksBase(run))
    return say(
      `実行先 ${backend} では、基本のイメージの内容を設定から確認できないため、この種類の依頼を受け付けません。別の実行先を選ぶか、運用者に登録を確認してください。`,
      `Backend ${backend} does not accept this kind of task because its base image cannot be identified from the settings. Choose another backend, or check the registration with your operator.`,
    );
  if (use === 'auto' && !runnable(permitted, choice).length)
    return say(
      `実行先 ${backend} で使える作業環境がありません。別の実行先を選ぶか、運用者に登録を確認してください。`,
      `No environment can be used on backend ${backend}. Choose another backend, or check the registration with your operator.`,
    );
  return '';
}

/** 人が見分けるための名前。digest は、設定が内容まで固定しているときだけある。 */
export function imageLabel({ digest, name = '', tag = '' }: RunImage): string {
  const reference = [name, tag].filter(Boolean).join(':');
  const label = [reference, digest ? `sha256:${digest}…` : ''].filter(Boolean).join(' · ');
  return label || say('名前を示せないイメージ', 'image without a readable name');
}

const listed = (names: string[]): string => names.join(say('、', ', '));

function candidates(run: RunPlan, names: string[]): string {
  const shown = names.slice(0, shownCandidates).map((name) => {
    const image = imageOf(run, name);
    return image ? `${name}: ${imageLabel(image)}` : name;
  });
  const rest = names.length - shown.length;
  return `${listed(shown)}${rest > 0 ? say(` ほか ${rest} 件`, `, and ${rest} more`) : ''}`;
}

/** この依頼で動き得るイメージ。設定から分からないものは undefined にして、分かるものだけだとは扱わない。 */
function possibleImages(run: RunPlan, delegated: boolean): (RunImage | undefined)[] {
  const { choice, environment, permitted, use } = run;
  if (use === 'named') return [imageOf(run, environment)];
  if (use === 'base') return [choice?.base];
  const images = runnable(permitted, choice).map((name) => imageOf(run, name));
  // 候補が複数なら、その中から AI が選ぶ工程が、基本のイメージで動くことがある。
  return delegated && images.length > 1 ? [...images, choice?.base] : images;
}

function automaticNotes(run: RunPlan, delegated: boolean): string[] {
  const { choice, permitted, registered } = run;
  const names = runnable(permitted, choice);
  if (!names.length) return [];
  const list = candidates(run, names);
  if (names.length === 1)
    return [
      say(
        `候補は 1 件（${list}）です。コードに合わなければ受付を断ります。`,
        `There is one candidate (${list}). If it does not suit the code, the task is refused.`,
      ),
    ];
  const notes = [
    say(
      `候補 ${names.length} 件（${list}）から、コードとの適合を調べて決めます。合うものがなければ受付を断ります。どれに決まったかは、依頼の詳細で分かります。`,
      `One of ${names.length} candidates (${list}) is used, depending on what suits the code. If none does, the task is refused. The task details show which one is used.`,
    ),
  ];
  // 選ぶ工程がなければ、基本のイメージは動かず、それが分からないために断られることもない。
  if (!delegated) {
    notes.push(
      say(
        'AI による選択は行いません。コードに合う候補が複数あり、調べた内容だけで 1 つに決まらなければ、そのうち先に登録されたものを使います。',
        'AI does not choose among them. If several candidates suit the code and the check does not settle on one, the one registered first among them is used.',
      ),
    );
    return notes;
  }
  if (choice?.base)
    notes.push(
      say(
        `候補から選ぶ工程は、基本のイメージ ${imageLabel(choice.base)} で動くことがあります。`,
        `The step that chooses among them may run in the base image ${imageLabel(choice.base)}.`,
      ),
    );
  else if (choice)
    notes.push(
      say(
        '候補から選ぶ工程で使う基本のイメージの内容は、設定からは確認できません。',
        'The base image for the step that chooses among them cannot be identified from the settings.',
      ),
    );
  // 運用設定に直接書いたプロジェクトは、基本のイメージが分からなくても受け付けられる。
  if (choice && !choice.base && registered)
    notes.push(
      say(
        'コードに合う候補が複数残ると、この実行先では受付を断られることがあります。作業環境を指定すると、選ぶ工程を省けます。',
        'If several candidates suit the code, this backend may refuse the task. Choosing an environment yourself skips that step.',
      ),
    );
  return notes;
}

/** digest のないイメージについて、送る前には分からないこと。固定済みのものと混ざるときだけ、どれのことかを添える。 */
const looseNote = (mixed: boolean): string =>
  mixed
    ? say(
        'digest のないイメージは、名前とタグが同じなら、取得元や中身が替わっても分かりません。実際の内容は受付後に固定します。',
        'For images without a digest, a new source or content under the same name and tag goes unnoticed. Their exact content is fixed after the task is accepted.',
      )
    : say(
        '名前とタグが同じなら、取得元や中身が替わっても分かりません。実際の内容は受付後に固定します。',
        'A new source or content under the same name and tag goes unnoticed. The exact content is fixed after the task is accepted.',
      );

/**
 * 選び方ごとの、何で動くかの説明。コードに合うかは送った後に決まるので、言い切らない。
 * delegated は、候補が残ったときに AI が選ぶ依頼か。渡さなければ、基本のイメージも動き得るものとして説明する。
 */
export function runNotes(run: RunPlan, delegated = true): string[] {
  const { choice, told, use } = run;
  const images = possibleImages(run, delegated);
  const notes = use === 'auto' ? automaticNotes(run, delegated) : [];
  if (use === 'named')
    notes.push(
      say(
        '指定した作業環境だけを使います。コードに合わなければ受け付けません。合っても、検証に合格するとは限りません。',
        'Only the environment you chose is used. If it does not suit the code, the task is refused. Checks can still fail.',
      ),
    );
  if (use === 'base' && choice && !choice.base)
    notes.push(
      say(
        '基本のイメージの内容は、設定からは確認できません。',
        'The base image cannot be identified from the settings.',
      ),
    );
  if (!told)
    notes.push(
      say(
        'イメージの内容は、このサーバーからは確認できません。',
        'This server does not report which images are used.',
      ),
    );
  const known = images.filter((image) => image !== undefined);
  const loose = known.filter(({ digest }) => !digest);
  if (loose.length) notes.push(looseNote(loose.length < known.length));
  else if (known.length && known.length === images.length)
    notes.push(say('設定でイメージの内容まで固定しています。', 'The settings pin the exact image content.'));
  return notes;
}

/** subject は、変わったイメージを指す、今の言語の名前。 */
function imageChange(subject: string, before?: RunImage, after?: RunImage): string {
  const old = before && imageLabel(before);
  const now = after && imageLabel(after);
  if (!now)
    return say(`${subject}を、設定からは確認できなくなりました`, `${subject} can no longer be identified`);
  if (!old) return say(`${subject}は ${now} になりました`, `${subject} is now ${now}`);
  // 名前に出ない違いでも、確認値が違えば伝える。
  if (old === now)
    return say(`${subject}（${now}）の設定が変わりました`, `${subject} (${now}) has new settings`);
  return say(`${subject}が ${old} から ${now} に変わりました`, `${subject} changed from ${old} to ${now}`);
}

const environmentChange = (name: string, before?: RunImage, after?: RunImage): string =>
  imageChange(say(`作業環境 ${name} のイメージ`, `The image of environment ${name}`), before, after);

/** 指定した作業環境に関わる変更。ほかの作業環境だけの変更は、この依頼に影響しないので示さない。 */
function namedChanges(before: RunPlan, after: RunPlan): string[] {
  const { backend, environment } = after;
  const image = imageOf(after, environment);
  if (image) return [environmentChange(environment, imageOf(before, environment), image)];
  const reason = missingReason(after, environment);
  return [
    say(
      `作業環境 ${environment} は、実行先 ${backend} では使えなくなりました${reason && `。${reason}`}`,
      `Environment ${environment} can no longer be used on backend ${backend}${reason && `. ${reason}`}`,
    ),
  ];
}

function candidateChanges(before: RunPlan, after: RunPlan): string[] {
  const [old, now] = [before, after].map(({ choice, permitted }) => runnable(permitted, choice));
  const changes: string[] = [];
  if (JSON.stringify(old) !== JSON.stringify(now))
    changes.push(
      now.length
        ? say(
            `自動選択の候補が ${listed(now)} に変わりました`,
            `The candidates for automatic selection changed to ${listed(now)}`,
          )
        : say(
            `実行先 ${after.backend} で使える作業環境の候補がなくなりました`,
            `There are no more candidate environments on backend ${after.backend}`,
          ),
    );
  for (const name of now.filter((item) => old.includes(item))) {
    const [was, is] = [imageOf(before, name), imageOf(after, name)];
    if (was?.preview !== is?.preview) changes.push(environmentChange(name, was, is));
  }
  // 自動選択の確認値は、選ぶ工程のない依頼でも基本のイメージを含む。替わるとサーバーが断るので、いつも示す。
  const [was, is] = [before.choice?.base, after.choice?.base];
  if (was?.preview !== is?.preview) changes.push(imageChange(say('基本のイメージ', 'The base image'), was, is));
  return changes;
}

/**
 * 人が選び直していないのに変わった、実行先とイメージ。空なら、見せたものと同じ。
 * サーバーが内容を返し始めただけなら、変わったとは言わない。
 */
export function runChanges(before: RunPlan | undefined, after: RunPlan | undefined): string[] {
  if (!before || !after || before.key !== after.key) return [];
  const { backend, choice } = after;
  if (before.backend !== backend) {
    if (!backend) return [say('使える実行先がなくなりました', 'No backend is available any more')];
    return [
      before.backend
        ? say(
            `既定の実行先が ${before.backend} から ${backend} に変わりました`,
            `The default backend changed from ${before.backend} to ${backend}`,
          )
        : say(`既定の実行先が ${backend} になりました`, `The default backend is now ${backend}`),
    ];
  }
  if (!before.choice || !choice) return [];
  if (before.choice.problem !== choice.problem)
    return [
      choice.problem === undefined
        ? say(
            `実行先 ${backend} で、この依頼を受け付けられるようになりました`,
            `Backend ${backend} now accepts this task`,
          )
        : say(
            `実行先 ${backend} では、この依頼を受け付けなくなりました。${choice.problem}`,
            `Backend ${backend} no longer accepts this task. ${choice.problem}`,
          ),
    ];
  if (runValue(before) === runValue(after)) return [];
  const changes = after.use === 'named' ? namedChanges(before, after) : candidateChanges(before, after);
  if (changes.length) return changes;
  return [
    say(
      `実行先 ${backend} で使うイメージの設定が変わりました`,
      `The image settings of backend ${backend} changed`,
    ),
  ];
}
