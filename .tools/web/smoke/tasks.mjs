// Steps that several scenarios share, in the words of the page.
import assert from 'node:assert/strict';

/** What the bar below a task says once the task waits for a person. */
export const states = {
  ready: '検証済みの差分を確認してください',
  approved: '差分を承認しました',
  blocked: '対応が必要です',
  proposal: '提案への判断が必要です',
  delivered: '成果を保存しました',
  stopped: '納品停止中です。引き継ぎの設定を確認してください',
};

/** A request is written on the whole page. Controls around it can have similar names. */
export const form = '#pane form';

/** The kinds that the form offers at once, by the names that it gives them. */
export const kinds = { ask: '依頼文から自動で選ぶ', plan: '開発 · 提案を先に承認' };

/** Any other kind takes one more choice. */
export async function chooseKind(ui, kind) {
  if (Object.hasOwn(kinds, kind)) return ui.toggle(kinds[kind], form);
  await ui.toggle('ほかの種類', form);
  await ui.choose('種類を指定', kind, form);
}

/** Opens what a project reads, sends and writes, without a request. */
export async function openProjects(ui) {
  await ui.click('プロジェクト');
  await ui.dialog('プロジェクト');
}

export function taskSteps({ app, ui }) {
  const steps = {
    /** The list already knows a title before the task has arrived with its operations. */
    async arrive(title) {
      await ui.heading(title);
      await ui.until('依頼の内容が出ません。', async () =>
        (await ui.count('#footer [role=status]')) ? '' : '読み込み中',
      );
    },
    async back() {
      await ui.clickOn('.back-link');
      await ui.heading('依頼の一覧');
    },
    /** Opens a task from the list, also while another one is open. */
    async open(id) {
      if (await ui.task()) await steps.back();
      await ui.clickOn(`.task-row[data-task="${id}"]`);
      await steps.arrive(app.task(id).input.title);
      assert.equal(await ui.task(), id);
    },

    /** Opens the form of a request. It continues what this connection has not sent yet. */
    async begin() {
      await ui.click('新しい依頼');
      await ui.heading('新しい依頼');
    },
    /** Opens the form with the version that the named control stands for. Nothing is sent. */
    async derive(name, within) {
      await ui.click(name, within);
      await ui.heading('この成果から依頼');
    },
    /** Leaves the form unsent, back to the task with this title, or to the list without one. */
    async leave(title) {
      await ui.click('戻る', form);
      await (title ? steps.arrive(title) : ui.heading('依頼の一覧'));
    },
    /** Fills in the form that is open. What is left out keeps the default of the page. */
    async compose({ project, kind, sources = [], text, title, criteria, context }) {
      if (project) await ui.choose('プロジェクト', project, form);
      if (kind) await chooseKind(ui, kind);
      for (const ref of sources) await ui.choose('参照する成果を追加', ref, form);
      if (text) await ui.fill('何を実現したいですか', text, form);
      if (title) {
        await ui.unfold('タイトル', form);
        await ui.fill('タイトル（任意）', title, form);
      }
      if (criteria) {
        if (kind !== 'quick') await ui.unfold('タイトル・受け入れ条件', form);
        await ui.fill('受け入れ条件', criteria, form);
      }
      if (context) {
        await ui.unfold('実行の設定・変更範囲', form);
        await ui.choose('規約', context, form);
      }
    },
    /** Sends the form that is open. The page goes on to the new task, whose ID is returned. */
    async send(title) {
      await ui.click('依頼する', form);
      await steps.arrive(title);
      return ui.task();
    },
    /**
     * There are several projects, so the page leaves the choice to a person. The
     * first sentence of the text becomes the title, unless there is one.
     */
    async request({ project = 'stock', ...input }) {
      await steps.begin();
      await steps.compose({ project, ...input });
      return steps.send(input.title ?? input.text);
    },

    /** How far a task has come, and what it runs on, is folded below every tab. */
    async stages() {
      await ui.unfold('進み方と実行条件');
      return ui.read('[aria-label="進行状況"] li');
    },
    /** Opens the dialog of an operation below the task. */
    async act(name, title = name) {
      await ui.click(name, '#footer');
      await ui.dialog(title);
    },
    async submit(name) {
      await ui.click(name);
      await ui.closed();
    },
    async accept() {
      await ui.status(states.ready);
      await steps.act('差分を承認');
      await steps.submit('差分を承認');
      await ui.status(states.approved);
    },
    /** Saves the patch and returns the function that it leads to in a fresh clone. */
    async savePatch(name) {
      await ui.click('パッチを保存', '#footer');
      const { remaining } = await app.apply(name, await app.takePatch());
      return remaining;
    },
  };
  return steps;
}
