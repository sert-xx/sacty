// Steps that several scenarios share, in the words of the page.

/** What the bar below a task says once the task waits for a person. */
export const states = {
  ready: '検証済みの差分を確認してください',
  approved: '差分を承認しました',
  blocked: '対応が必要です',
  proposal: '提案への判断が必要です',
  delivered: '成果を保存しました',
  stopped: '納品停止中です。引き継ぎの設定を確認してください',
};

/** Opens what a project uses, without a request. Its rules in force come first. */
export async function openProjects(ui) {
  await ui.click('プロジェクト');
  await ui.dialog('プロジェクトの規約と設定');
}

export function taskSteps({ app, ui }) {
  const steps = {
    /** Fills in the form that is open. What is left out keeps the default of the page. */
    async compose({ project, kind, sources = [], text, title, criteria, context }) {
      if (project) await ui.choose('プロジェクト', project);
      if (kind) await ui.choose('種類', kind);
      for (const ref of sources) await ui.choose('参照する成果を追加', ref);
      if (text) await ui.fill('何を実現したいですか', text);
      if (title) {
        await ui.unfold('タイトル');
        await ui.fill('タイトル（任意）', title);
      }
      if (criteria) {
        if (kind !== 'quick') await ui.unfold('タイトル・受け入れ条件');
        await ui.fill('受け入れ条件', criteria);
      }
      if (context) {
        await ui.unfold('実行の設定・変更範囲');
        await ui.choose('規約', context);
      }
    },
    /** Sends the form that is open and returns the ID of the new task. */
    async send(title) {
      await ui.click('依頼する');
      await ui.closed();
      await ui.heading(title);
      return ui.task();
    },
    /** The first sentence of the text becomes the title, unless there is one. */
    async request(input) {
      await ui.click('新しい依頼');
      await ui.dialog('新しい依頼');
      await steps.compose(input);
      return steps.send(input.title ?? input.text);
    },
    async open(id) {
      await ui.clickOn(`[data-task="${id}"]`);
      await ui.until('依頼が開きません。', async () => ((await ui.task()) === id ? '' : '別の依頼'));
      await ui.heading(app.task(id).input.title);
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
