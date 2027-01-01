import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TaskResources } from '../src/features/resources/index';
import {
  canProposeStudy,
  canReuse,
  carriedScope,
  citationRef,
  decisionSource,
  draftKey,
  draftProblem,
  editionRefs,
  feedbackHelp,
  feedbackName,
  githubLink,
  hasRelations,
  isUncertain,
  kindName,
  pageLink,
  pageState,
  proposalLayers,
  recordFacts,
  recordLabels,
  refLabel,
  sharingLocked,
  splitRef,
  studySource,
  visibleDiff,
} from '../src/features/resources/model';
import { ReleaseChecks } from '../src/features/resources/pages';
import { type Records, RecordsSection } from '../src/features/resources/records';
import {
  changeSharing,
  createProposal,
  loadLayers,
  lookUp,
  previewPage,
  previewProposal,
  publishPage,
  reconcilePage,
  releasePage,
  requestStudy,
  sendFeedback,
} from '../src/features/resources/requests';
import type { ProposalDraft, ProposalSource } from '../src/features/resources/types';
import { type Api, ApiError, type RequestOptions } from '../src/lib/api';
import type {
  Artifact,
  Catalog,
  ContextLayer,
  ContextVersion,
  Detail,
  FeedbackMode,
  Journal,
  Output,
  OutputKind,
  PagePreview,
  Recollection,
  SourceChange,
  Task,
} from '../src/lib/types';

const version: ContextVersion = {
  name: 'team',
  github: 'example/rules',
  ref: 'refs/heads/main',
  commit: 'a'.repeat(40),
  digest: 'b'.repeat(64),
};
const layer: ContextLayer = {
  name: 'team',
  github: 'example/rules',
  ref: 'refs/heads/main',
  write: 'pull_request',
};

const output = (rest: Partial<Output> = {}): Output => ({
  ref: 'task-a@4',
  kind: 'page',
  digest: 'digest',
  title: '残数の読み方',
  ...rest,
});

function detail(task: Partial<Task> = {}, rest: Partial<Detail> = {}): Detail {
  return {
    task: {
      id: 'task-a',
      revision: 7,
      state: 'delivered',
      stage: 'respond',
      input: {
        project: 'stock',
        title: '残数を案内する',
        request: '',
        mode: 'page',
        context: 'shared',
        backend: 'docker',
        lenses: [],
      },
      created: 0,
      updated: 0,
      base: 'base',
      branch: 'main',
      demo: false,
      excluded: 0,
      agent_names: {},
      context_digest: 'context',
      reworks: 0,
      max_reworks: 2,
      retries: 0,
      runs: 1,
      usage: { input_tokens: 0, output_tokens: 0 },
      traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
      ...task,
    },
    history: [],
    actions: [],
    decision: { verdict: 'pending' },
    ...rest,
  };
}

const catalog = (rest: Partial<Catalog> = {}, pages: string[] = ['guide']): Catalog => ({
  projects: {
    stock: {
      environments: [],
      pages,
      source: '',
      branch: 'main',
      github: '',
      contexts: ['shared'],
      backends: ['docker'],
      source_paths: [],
      allowed_paths: [],
      max_files: 0,
      max_lines: 0,
    },
  },
  backends: {},
  context: 'shared',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 2,
  orchestrator: 'claude',
  manage: true,
  git_profiles: [],
  ...rest,
});

const journal = (rest: Partial<Journal> = {}): Journal => ({
  id: 'task-b',
  project: 'stock',
  base: 'base',
  revision: 12,
  context: 'shared',
  context_digest: 'context',
  backend: 'docker',
  entries: [],
  ...rest,
});

const preview: PagePreview = {
  target: 'guide',
  ref: 'task-a@4',
  revision: 7,
  preview: 'token',
  action: 'create',
  provider: 'confluence',
  origin: 'https://example.atlassian.net',
  parent: '42',
  document: { title: 'ご利用ガイド', intro: '', sections: [] },
  edition: 'e1',
};

const study: ProposalSource = {
  task: 'task-a',
  revision: 7,
  project: 'stock',
  context: 'shared',
  versions: [version],
};
const decision: ProposalSource = { ...study, decision: { ref: 'answer-plan', original: '0と表示する' } };
const draft: ProposalDraft = { layer: 'team', name: ' floor ', when: ' 一覧 ', rule: ' 0と表示する ' };
const secret = 'admin-token-for-this-test-only';

interface Sent {
  path: string;
  body?: unknown;
  options: RequestOptions | undefined;
}

function fakeApi(reply: () => unknown): { api: Api; sent: Sent[] } {
  const sent: Sent[] = [];
  const api: Api = {
    async get<T>(path: string, options?: RequestOptions) {
      sent.push({ path, options });
      return reply() as T;
    },
    async post<T>(path: string, body: unknown, options?: RequestOptions) {
      sent.push({ path, body, options });
      return reply() as T;
    },
    async text() {
      throw new Error('この画面では使わない通信です');
    },
  };
  return { api, sent };
}

function failing(error: Error): () => never {
  return () => {
    throw error;
  };
}

describe('成果と参照元', () => {
  it('版を分けて短く表示する', () => {
    assert.deepEqual(splitRef('0123456789ab@12'), { task: '0123456789ab', revision: '12' });
    assert.equal(refLabel('0123456789ab@12'), '01234567 · r12');
  });

  it('新版は対象の参照だけを差し替え、並びを保つ', () => {
    const change: SourceChange = { ref: 'a@1', latest: 'a@2', status: 'compared' };
    assert.deepEqual(editionRefs(['x@1', 'a@1', 'y@1'], change), ['x@1', 'a@2', 'y@1']);
    assert.deepEqual(editionRefs(['x@1'], { ...change, ancestor: true }), ['x@1', 'a@2']);
  });

  it('選択済み、停止中、照合できない新版は選ばせない', () => {
    const change: SourceChange = { ref: 'a@1', latest: 'a@2', status: 'compared' };
    assert.equal(editionRefs(['a@1', 'a@2'], change), null);
    assert.equal(editionRefs(['a@1'], { ...change, status: 'withdrawn' }), null);
    assert.equal(editionRefs(['a@1'], { ...change, status: 'unavailable' }), null);
  });

  it('停止した成果や参照元に問題がある成果から依頼させない', () => {
    assert.equal(canReuse(output(), detail(), catalog()), true);
    assert.equal(canReuse(output({ withdrawn: true }), detail(), catalog()), false);
    assert.equal(canReuse(output(), detail({}, { source_warning: '要確認' }), catalog()), false);
    assert.equal(canReuse(output(), detail(), catalog({ orchestrator: '' })), false);
  });

  it('引用の出典は記録を優先し、古い形式では参照の順序から求める', () => {
    const artifact: Artifact = {
      ref: 'a@1',
      base: 'base',
      title: '',
      request: '',
      content: { reason: '', answer: '', evidence: [], assumptions: [], unknowns: [] },
      from: ['x@1', 'y@1'],
      cited: { '@1': 'z@1' },
    };
    const cite = (source: string) => citationRef(artifact, { source, quote: '', fact: '' });
    assert.equal(cite('@1'), 'z@1');
    assert.equal(cite('@2'), 'y@1');
    assert.equal(cite('@request'), undefined);
    assert.equal(cite('src/stock.mjs'), undefined);
  });

  it('関連する記録がない依頼を見分ける', () => {
    assert.equal(hasRelations(detail()), false);
    assert.equal(hasRelations(detail({ outputs: [output()] })), true);
    assert.equal(hasRelations(detail({ study: { ref: 'decision-1', fingerprint: '' } })), true);
  });
});

describe('ページの反映', () => {
  const pending = { target: 'guide', ref: 'task-a@4', revision: 7, preview: 'token', edition: 'e1' };

  it('下書き以外の依頼には出さず、過去の照合だけは残す', () => {
    const receipt = { ...pending, id: '81', version: '1', url: '', text_hash: '', body_hash: '' };
    const research = { outputs: [output({ kind: 'research' })] };
    assert.deepEqual(pageState(detail(research), catalog()), { kind: 'hidden' });
    assert.deepEqual(pageState(detail({ ...research, page_results: [receipt] }), catalog()), {
      kind: 'receipts',
    });
  });

  it('反映できる条件がそろったときだけ公開先を選べる', () => {
    const outputs = [output()];
    assert.deepEqual(pageState(detail({ outputs }), catalog()), { kind: 'ready', targets: ['guide'] });
    assert.equal(pageState(detail({ outputs }), catalog({}, [])).kind, 'blocked');
    assert.equal(pageState(detail({ outputs }, { source_warning: '要確認' }), catalog()).kind, 'blocked');
    assert.equal(pageState(detail({ outputs: [output({ withdrawn: true })] }), catalog()).kind, 'blocked');
  });

  it('Git で選んだ反映先と運用設定の共通部分だけを使い、登録変更時は止める', () => {
    const outputs = [output()];
    const reason = (task: Partial<Task>, settings: Catalog) => {
      const state = pageState(detail({ outputs, ...task }), settings);
      return state.kind === 'blocked' ? state.reason : assert.fail(state.kind);
    };
    const absent = catalog({ projects: {} });
    const definition = { url: 'https://github.com/example/stock', commit: 'c'.repeat(40), digest: 'e' };
    assert.match(reason({}, catalog({}, [])), /運用者が公開先を設定します/);
    const registered = catalog({
      projects: {},
      registered: { stock: { url: definition.url, pages: ['guide', 'extra'] } },
    });
    assert.match(reason({ definition }, absent), /今の設定にない/);
    assert.match(reason({ definition }, registered), /sacty.project.yaml/);
    const selected = { outputs, definition, page_targets: ['old', 'guide'] };
    assert.deepEqual(pageState(detail(selected), registered), { kind: 'ready', targets: ['guide'] });
    const old = { ...selected, definition: { ...definition, url: 'git@github.com:example/stock.git' } };
    assert.deepEqual(pageState(detail(old, { page_registration: definition.url }), registered), {
      kind: 'ready',
      targets: ['guide'],
    });
    assert.match(
      reason(
        { ...selected, definition: { ...definition, url: 'https://github.com/example/other' } },
        registered,
      ),
      /今の設定にない/,
    );
    assert.match(reason({}, absent), /今の設定にない/);
  });

  it('結果が未確認の間は照合だけを出し、引き継ぎも変えさせない', () => {
    const waiting = detail({ outputs: [output()], page_pending: pending });
    assert.deepEqual(pageState(waiting, catalog()), { kind: 'pending' });
    assert.equal(sharingLocked(waiting.task), true);
    assert.equal(sharingLocked(detail({ state: 'publishing' }).task), true);
    assert.equal(sharingLocked(detail().task), false);
  });

  it('確認した版が表示中の版と違えば反映に進まない', async () => {
    const { api } = fakeApi(() => preview);
    assert.equal(await previewPage(api, 'task-a', 'guide', () => 7), preview);
    await assert.rejects(
      previewPage(api, 'task-a', 'guide', () => 8),
      /成果が変わりました/,
    );
  });

  it('確認した値だけを送り、本文や宛先は送らない', async () => {
    const { api, sent } = fakeApi(() => ({}));
    await publishPage(api, 'task-a', preview);
    assert.equal(sent[0]?.path, '/api/tasks/task-a/pages/publish');
    assert.deepEqual(sent[0]?.body, { target: 'guide', revision: 7, preview: 'token' });
  });

  it('照合は空の ID を送らず、前後の空白を除く', async () => {
    const { api, sent } = fakeApi(() => ({}));
    await assert.rejects(reconcilePage(api, 'task-a', 9, '  '), /ID を入力/);
    assert.equal(sent.length, 0);
    await reconcilePage(api, 'task-a', 9, ' 81 ');
    assert.deepEqual(sent[0]?.body, { revision: 9, page_id: '81' });
  });

  it('保留の解除は確認した内容だけを一度送り、反映の操作は呼ばない', async () => {
    const { api, sent } = fakeApi(() => ({}));
    const input = { revision: 9, edition: 'e1', stopped: true, absent: true };
    await releasePage(api, 'task-a', input);
    assert.deepEqual(
      sent.map(({ path, body }) => ({ path, body })),
      [{ path: '/api/tasks/task-a/pages/release', body: input }],
    );
  });

  it('許可した形式の URL だけをリンクにする', () => {
    const notion = `https://www.notion.so/${'a'.repeat(32)}`;
    const confluence = 'https://example.atlassian.net/wiki/pages/viewpage.action?pageId=81';
    assert.equal(pageLink(notion), notion);
    assert.equal(pageLink(confluence), confluence);
    assert.equal(pageLink('http://127.0.0.1:4100/page'), null);
    assert.equal(pageLink('javascript:alert(1)'), null);
    assert.equal(pageLink(`${notion}@site.invalid`), null);
    assert.equal(githubLink('https://github.com/example/rules/pull/3')?.endsWith('/3'), true);
    assert.equal(githubLink('https://github.com.site.invalid/example/rules/pull/3'), null);
    assert.equal(githubLink(undefined), null);
  });
});

describe('記録の検索と追記', () => {
  it('検索語を URL に入れない', async () => {
    const { api, sent } = fakeApi(() => journal());
    await lookUp(api, 'task/a', { query: '残数 secret', offset: 30 });
    assert.equal(sent[0]?.path, '/api/tasks/task%2Fa/recall');
    assert.deepEqual(sent[0]?.body, { query: '残数 secret', offset: 30 });
  });

  it('読んだ記録の持ち主と版に対して追記する', async () => {
    const { api, sent } = fakeApi(() => ({}));
    await sendFeedback(api, journal(), 'decision-1', 'reject', ' 条件の見落とし ');
    assert.equal(sent[0]?.path, '/api/tasks/task-b/feedback');
    assert.deepEqual(sent[0]?.body, {
      revision: 12,
      ref: 'decision-1',
      mode: 'reject',
      reason: '条件の見落とし',
    });
    await assert.rejects(sendFeedback(api, journal(), 'decision-1', 'reject', '　'), /理由を入力/);
    assert.equal(sent.length, 1);
  });

  it('知識案の再送には同じ key を渡せる', async () => {
    const { api, sent } = fakeApi(() => ({ id: 'study' }));
    await requestStudy(api, journal(), 'decision-1', ' 補足 ', 'key-1');
    assert.deepEqual(sent[0]?.body, { revision: 12, ref: 'decision-1', note: '補足' });
    assert.deepEqual(sent[0]?.options, { key: 'key-1' });
  });

  it('知識案には、見せた AI の送信先を、なかった場合も含めて添える', async () => {
    const { api, sent } = fakeApi(() => ({ id: 'study' }));
    const codex = { provider: 'codex', auth: 'subscription' } as const;
    for (const recipients of [[codex], []]) {
      await requestStudy(api, journal(), 'decision-1', '', 'key-1', recipients);
      assert.deepEqual(sent.at(-1)?.body, { revision: 12, ref: 'decision-1', note: '', recipients });
    }
  });

  it('不採用の影響を、修正の引き継ぎの有無に合わせて説明する', () => {
    const effect = 'この判断までの撤回も無効になります。';
    assert.ok(feedbackHelp('reject', true).endsWith(effect));
    assert.ok(!feedbackHelp('reject', false).includes(effect));
    assert.ok(feedbackHelp('reject', undefined).includes(`依頼では、${effect}`));
    assert.equal(feedbackHelp('watch', true), feedbackHelp('watch', false));
    assert.match(
      feedbackHelp('reject', false),
      /条件と差分が同じ試作すべて.*今の版なら承認も取り消し、解除しても戻しません/,
    );
  });

  it('修正の引き継ぎが無効なら、PR の自動修正で採用した問題に限って撤回の扱いを説明する', () => {
    const correction = { basis: 'explicit', source: '負にしない', example: '-1', expected: '0' } as const;
    const repair = { decisions: 1, digest: 'd', conditions_revision: 0, corrections: [correction] };
    assert.equal(carriedScope({}), false);
    assert.equal(carriedScope({ pr_repairs: [] }), false);
    assert.equal(carriedScope({ pr_repairs: [repair] }), 'pull');
    assert.equal(carriedScope({ carry_corrections: true, pr_repairs: [repair] }), true);

    const limit = 'PR の自動修正で採用した問題では、';
    assert.ok(feedbackHelp('reject', 'pull').endsWith(`${limit}この判断までの撤回も無効になります。`));
    assert.ok(feedbackHelp('clear', 'pull').includes(`${limit}不採用で無効になった撤回は、`));
    for (const mode of ['reject', 'clear'] as const) {
      for (const scope of [true, false]) assert.ok(!feedbackHelp(mode, scope).includes(limit), mode);
    }
  });

  it('不採用の説明では、発行した版の修正が止まることと、直せる場所を段階に合わせて示す', () => {
    const order = '踏まえてほしいことは「修正を依頼」に書いてください。';
    const before = feedbackHelp('reject', false, 'task');
    assert.ok(before.endsWith(order));
    assert.ok(!before.includes('同じ PR'));

    const pull = feedbackHelp('reject', false, 'pull');
    assert.match(pull, /再開するまで同じ PR を直せません。.*不採用にせず「修正を依頼」に書いてください/);
    assert.ok(!pull.includes(order));
    assert.match(feedbackHelp('clear', false, 'pull'), /止まっている間は、同じ PR を直せません/);
    assert.ok(!feedbackHelp('clear', false, 'task').includes('同じ PR'));

    const ended = feedbackHelp('reject', false, 'none');
    assert.match(ended, /新しい依頼に書いてください/);
    assert.ok(!ended.includes('「修正を依頼」'));

    // 別の依頼の記録では段階が分からないため、どちらの場合も示す。
    const unknown = feedbackHelp('reject', false);
    assert.ok(unknown.includes(order) && unknown.includes('PR 方式で発行した版を不採用にすると、'));
  });

  it('開いた記録の追記には、その依頼の段階に合う説明を付ける', () => {
    const entry: Recollection = {
      ref: 'decision-1',
      kind: 'decision',
      title: '総合判断 1',
      text: '',
      actions: ['reject'],
    };
    const idle = () => Promise.resolve();
    const form = (owner: string) => {
      const records: Records = {
        query: '',
        setQuery: () => undefined,
        results: null,
        record: journal({ id: owner, entries: [entry] }),
        busy: false,
        error: '',
        search: idle,
        open: idle,
        reload: idle,
        back: () => undefined,
        studyKey: () => 'key-1',
      };
      return renderToStaticMarkup(
        createElement(RecordsSection, {
          api: fakeApi(() => ({})).api,
          records,
          recipients: [],
          task: detail({ pr_first: true, state: 'published', pr_head: 'feed', pr_status: 'open' }).task,
          anchor: { current: null },
          manage: false,
          notify: () => undefined,
          refresh: () => undefined,
          select: () => undefined,
          onPropose: () => undefined,
        }),
      );
    };
    const order = '踏まえてほしいことは「修正を依頼」に書いてください。';
    assert.match(form('task-a'), /再開するまで同じ PR を直せません/);
    assert.ok(!form('task-a').includes(order));
    assert.ok(form('task-b').includes(order));
  });

  it('解除だけでは使えず、再開が要ることを、止める前と解除する前に示す', () => {
    for (const mode of ['withdraw', 'clear'] as const) {
      assert.match(feedbackHelp(mode, false), /解除.*「成果の引き継ぎ」で再開/, mode);
    }
    assert.match(feedbackHelp('withdraw', false), /停止中は同じ差分に戻す修正も止まります/);
  });

  it('状態と環境のうち、記録にあるものだけを示す', () => {
    const entry: Recollection = {
      ref: 'check-3-1',
      kind: 'check',
      title: '検証 1',
      text: '',
      past: true,
      command: ['node', '--test'],
      notes: [{ revision: 4, ref: 'check-3-1', mode: 'watch', reason: '' }],
    };
    assert.equal(recordLabels(entry), 'check-3-1 · 過去の版 · 再発を追跡');
    const facts = new Map(recordFacts(journal({ context_versions: [version] }), entry));
    assert.equal(facts.get('イメージ'), 'この記録には未保存');
    assert.equal(facts.get('検証'), '["node","--test"]');
    assert.equal(facts.get('規約の層 team'), version.commit);
    assert.equal(facts.has('候補'), false);
  });

  it('未知の種類と追記を、知っている名前で示さない', () => {
    assert.equal(kindName('trial'), '試作');
    assert.equal(kindName('memo' as OutputKind), '成果');
    assert.equal(kindName('constructor' as OutputKind), '成果');
    assert.equal(feedbackName('reject'), 'この版を不採用');
    assert.equal(feedbackName('archive' as FeedbackMode), '追記');
  });

  it('引き継ぎの変更は確認した版を添えて送る', async () => {
    const { api, sent } = fakeApi(() => ({}));
    await changeSharing(api, 'task-a@4', { revision: 7, mode: 'stop' });
    assert.equal(sent[0]?.path, '/api/artifacts/task-a%404/sharing');
    assert.deepEqual(sent[0]?.body, { revision: 7, mode: 'stop' });
  });
});

describe('知識の提案', () => {
  const ready = {
    study: { ref: 'decision-1', fingerprint: '' },
    outputs: [output({ kind: 'research' })],
    context_versions: [version],
  };

  it('管理用の認証と、共有できる成果がある場合だけ提案できる', () => {
    assert.equal(canProposeStudy(detail(ready), catalog()), true);
    assert.equal(canProposeStudy(detail(ready), catalog({ manage: false })), false);
    assert.equal(canProposeStudy(detail({ ...ready, state: 'running' }), catalog()), false);
    assert.equal(canProposeStudy(detail({ ...ready, study: undefined }), catalog()), false);
    assert.equal(canProposeStudy(detail({ ...ready, context_versions: [] }), catalog()), false);
    assert.equal(
      canProposeStudy(detail({ ...ready, outputs: [output({ withdrawn: true })] }), catalog()),
      false,
    );
  });

  it('決定は、サーバーが原文を返した記録だけを出典にする', () => {
    assert.equal(decisionSource(journal(), 'answer-plan'), null);
    const source = decisionSource(journal({ decision_text: '0と表示する' }), 'answer-plan');
    assert.equal(source?.task, 'task-b');
    assert.equal(source?.revision, 12);
    assert.deepEqual(source?.decision, { ref: 'answer-plan', original: '0と表示する' });
  });

  it('受付時と一致し、PR で変更できる層だけを選ばせる', () => {
    assert.deepEqual(proposalLayers([layer], study), [layer]);
    assert.deepEqual(proposalLayers([{ ...layer, write: 'direct' }], study), []);
    assert.deepEqual(proposalLayers([{ ...layer, ref: 'refs/heads/next' }], study), []);
    assert.deepEqual(proposalLayers([{ ...layer, github: undefined }], study), []);
  });

  it('決定には、決定を読む設定と適用する工程の一致も求める', () => {
    const allowed = { ...layer, decisions: true };
    const pinned = { ...decision, versions: [{ ...version, decisions: true }] };
    assert.deepEqual(proposalLayers([allowed], decision), []);
    assert.deepEqual(proposalLayers([allowed], pinned), [allowed]);
    assert.deepEqual(proposalLayers([{ ...allowed, stage: 'plan' }], pinned), []);
  });

  it('入力の控えを出典ごとに分ける', () => {
    assert.notEqual(draftKey(study), draftKey(decision));
    assert.equal(draftKey(studySource(detail().task)), draftKey(study));
  });

  it('形式が違う入力は送らない', async () => {
    const { api, sent } = fakeApi(() => ({}));
    assert.equal(draftProblem(draft, true), '');
    assert.match(draftProblem({ ...draft, name: '../rules' }, false), /知識の名前/);
    assert.match(draftProblem({ ...draft, rule: ' ' }, true), /決めたこと/);
    await assert.rejects(previewProposal(api, decision, { ...draft, when: '' }, secret), /使う場面/);
    assert.equal(sent.length, 0);
  });

  it('決定の差分は本文から見せ、知識の差分は省かない', () => {
    const diff = '--- a\n+++ b\n@@ -0,0 +1,2 @@\n+# 一覧\n+0と表示する\n';
    assert.equal(visibleDiff({ diff }, true), '+# 一覧\n+0と表示する\n');
    assert.equal(visibleDiff({ diff }, false), diff);
  });

  it('管理用の認証は専用の指定でだけ渡し、本文と URL に入れない', async () => {
    const layers = fakeApi(() => ({ layers: [layer], documents: null }));
    assert.deepEqual(await loadLayers(layers.api, study, secret), [layer]);
    const proposal = fakeApi(() => ({ url: 'https://github.com/example/rules/pull/3' }));
    await previewProposal(proposal.api, decision, draft, secret);
    await createProposal(proposal.api, decision, draft, 'token', secret);
    for (const { path, body, options } of [...layers.sent, ...proposal.sent]) {
      assert.ok(path.startsWith('/api/admin/'));
      assert.deepEqual(options, { admin: secret });
      assert.ok(!`${path}${JSON.stringify(body)}`.includes(secret));
    }
  });

  it('確認と作成で同じ内容を送り、決定の項目は決定だけに付ける', async () => {
    const { api, sent } = fakeApi(() => ({}));
    await previewProposal(api, decision, draft, secret);
    await createProposal(api, decision, draft, 'token', secret);
    const body = { revision: 7, layer: 'team', name: 'floor', ref: 'answer-plan' };
    assert.deepEqual(sent[0]?.body, { ...body, when: '一覧', rule: '0と表示する' });
    assert.deepEqual(sent[1]?.body, { ...body, when: '一覧', rule: '0と表示する', preview: 'token' });
    await previewProposal(api, study, draft, secret);
    assert.deepEqual(sent[2]?.body, { revision: 7, layer: 'team', name: 'floor' });
  });

  it('提案できる層がなければ理由を示す', async () => {
    const { api } = fakeApi(() => ({ layers: null, documents: null }));
    await assert.rejects(loadLayers(api, study, secret), /GitHub の層がありません/);
  });

  it('作成の成否が分からないときだけ、同じ確認値での照合を案内する', async () => {
    const create = (error: Error) => createProposal(fakeApi(failing(error)).api, study, draft, 'token', secret);
    await assert.rejects(create(new ApiError(0, '応答なし')), /同じ確認値で照合/);
    await assert.rejects(create(new ApiError(504, '期限切れ')), /同じ確認値で照合/);
    const conflict = new ApiError(409, '更新されました');
    await assert.rejects(create(conflict), (error: unknown) => error === conflict);
    const denied = new ApiError(403, '認証が必要です');
    await assert.rejects(create(denied), (error: unknown) => error === denied);
  });
});

describe('関連情報タブの表示', () => {
  const nothing = () => undefined;
  const render = (view: Detail, settings = catalog()) =>
    renderToStaticMarkup(
      createElement(TaskResources, {
        api: fakeApi(failing(new Error('最初の表示では通信しません'))).api,
        detail: view,
        catalog: settings,
        notify: nothing,
        refresh: nothing,
        select: nothing,
        onNew: nothing,
      }),
    );

  it('関連する記録がなければ、案内と検索だけを出す', () => {
    const html = render(detail());
    assert.match(html, /成果はまだありません/);
    assert.match(html, /過去の判断と根拠を検索/);
    assert.doesNotMatch(html, /参照元|成果の引き継ぎ|利用者向けページ|知識の提案/);
  });

  it('記録の判断で停止した成果には、再開ではなく理由への入口を出す', () => {
    const html = render(detail({ outputs: [output({ withdrawn: true, holds: ['decision-1'] })] }));
    assert.match(html, /停止の理由を見る/);
    assert.doesNotMatch(html, /引き継ぎを再開|この成果から依頼|反映内容を確認/);
  });

  it('反映結果が未確認の間は、再送と引き継ぎの変更を出さない', () => {
    const page_pending = { target: 'guide', ref: 'task-a@4', revision: 7, preview: 'token', edition: 'e1' };
    const html = render(detail({ outputs: [output()], page_pending }));
    assert.match(html, /結果を照合.*未反映の保留を解除/);
    assert.doesNotMatch(html, /反映内容を確認|引き継ぎを停止/);
    assert.doesNotMatch(render(detail({ outputs: [output()] })), /保留を解除/);
  });

  it('保留の解除では、自動の確認が見落とすものと、人が探す場所を示す', () => {
    const pending = { target: 'guide', ref: 'task-a@4', revision: 7, preview: 'token', edition: 'e1' };
    const props = { pending, stopped: false, absent: false, onStopped: nothing, onAbsent: nothing };
    const html = renderToStaticMarkup(createElement(ReleaseChecks, props));
    assert.equal(html.match(/type="checkbox"/g)?.length, 2);
    assert.doesNotMatch(html, /checked=""/);
    assert.match(html, /資料版 e1 /);
    assert.match(html, /改名・移動先、変更履歴、ゴミ箱を資料版で探し、どこにもない/);
    assert.match(html, /改名・移動・編集されたページ.*見落とす.*分からないことがあれば解除せず/);
  });

  it('管理用の認証がない画面では、提案の操作を出さずに理由を示す', () => {
    const view = detail({
      study: { ref: 'decision-1', fingerprint: '' },
      outputs: [output({ kind: 'research' })],
      context_versions: [version],
    });
    assert.match(render(view), /Git への提案を確認/);
    const html = render(view, catalog({ manage: false }));
    assert.doesNotMatch(html, /Git への提案を確認/);
    assert.match(html, /管理用の認証を設定した画面が必要です/);
  });

  it('知識案の依頼には、元の依頼がデモでも、今の設定の送信先を示す', () => {
    const entry: Recollection = { ref: 'check-3-1', kind: 'check', title: '検証 1', text: '' };
    const idle = () => Promise.resolve();
    const records: Records = {
      query: '',
      setQuery: nothing,
      results: null,
      record: journal({ id: 'task-a', study_trial: 'task-a@4', study_quote: '残数が負', entries: [entry] }),
      busy: false,
      error: '',
      search: idle,
      open: idle,
      reload: idle,
      back: nothing,
      studyKey: () => 'key-1',
    };
    const form = (demo: boolean, recipients: Catalog['recipients']) =>
      renderToStaticMarkup(
        createElement(RecordsSection, {
          api: fakeApi(failing(new Error('最初の表示では通信しません'))).api,
          records,
          recipients,
          task: detail({ demo }).task,
          anchor: { current: null },
          manage: false,
          notify: nothing,
          refresh: nothing,
          select: nothing,
          onPropose: nothing,
        }),
      );
    for (const demo of [true, false]) {
      const told = form(demo, [{ provider: 'codex', auth: 'subscription' }]);
      assert.match(told, /AI の送信先は Codex（OpenAI、定額契約）です。.*知識案を依頼<\/button>/);
    }
    // デモだけの設定では、サーバーが空の一覧を返す。
    const simulated = form(true, []);
    assert.match(simulated, /知識案を依頼<\/button>/);
    assert.doesNotMatch(simulated, /AI の送信先/);
  });
});

describe('失敗の分類', () => {
  it('応答がない失敗とサーバー側の失敗を、成否不明として扱う', () => {
    assert.equal(isUncertain(new TypeError('connection lost')), true);
    assert.equal(isUncertain(new ApiError(502, '')), true);
    assert.equal(isUncertain(new ApiError(400, '')), false);
    assert.equal(isUncertain(new ApiError(409, '')), false);
  });
});
