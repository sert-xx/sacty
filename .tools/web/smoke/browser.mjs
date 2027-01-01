// One Playwright MCP session. Every input goes through its tools, as a person's
// would go through the browser. page.mjs only locates and reads.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pageTools } from './page.mjs';

const target = '[data-smoke-target]';
const soon = 30_000;
// Several containers run one after another before a task is ready.
export const work = 180_000;
const sizes = {
  wide: { width: 1400, height: 1000 },
  narrow: { width: 390, height: 844 },
  // The narrowest page that has to keep every word and control in reach.
  compact: { width: 320, height: 640 },
};
// Scenarios provoke these on purpose. Any other error in the console fails.
const provoked = ['401', '403', '409', 'ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_RESET', 'ERR_EMPTY_RESPONSE'];

async function startMcp(origin, out, secrets) {
  const child = spawn(
    process.execPath,
    [
      resolve('.tools/web/node_modules/@playwright/mcp/cli.js'),
      '--headless',
      ...['--browser', 'chrome'],
      '--isolated',
      ...['--allowed-origins', origin],
      ...['--timeout-action', '30000'],
      ...['--output-dir', out],
      ...['--image-responses', 'omit'],
      ...['--codegen', 'none'],
      ...['--snapshot-mode', 'none'],
    ],
    { cwd: out, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  let seq = 0;
  async function rpc(method, params) {
    const id = ++seq;
    send({ id, method, params });
    for (;;) {
      const line = await replies.next();
      assert(!line.done, 'Playwright MCP が終了しました。');
      const reply = JSON.parse(line.value);
      if (reply.id !== id) continue;
      if (reply.error) throw new Error('Playwright MCP のエラー　' + method);
      return reply.result;
    }
  }
  await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'sacty-v2-smoke', version: '1' },
  });
  send({ method: 'notifications/initialized', params: {} });
  return {
    async call(name, args = {}) {
      const result = await rpc('tools/call', { name: 'browser_' + name, arguments: args });
      const raw = result.content.map((part) => part.text || '').join('\n');
      const text = secrets.reduce((value, secret) => value.replaceAll(secret, '[redacted]'), raw);
      if (result.isError || text.includes('### Error')) throw new Error(text.slice(0, 900));
      return text;
    },
    close() {
      child.stdin.end();
      setTimeout(() => child.kill(), 2000).unref();
    },
  };
}

export async function openBrowser({ origin, out, secrets }) {
  const mcp = await startMcp(origin, out, secrets);
  const { call } = mcp;

  async function run(name, ...args) {
    const source = `() => JSON.stringify({ value: (${pageTools})().${name}(...${JSON.stringify(args)}) })`;
    const text = await call('evaluate', { function: source });
    const line = text.match(/### Result\s+([^\n]+)/)?.[1];
    assert(line, '画面を読み取れません　' + name);
    const result = JSON.parse(line);
    return (typeof result === 'string' ? JSON.parse(result) : result).value;
  }

  /** Waits until probe has no more complaint. The last one explains a failure. */
  async function until(what, probe, limit = soon) {
    const end = Date.now() + limit;
    for (;;) {
      const complaint = await probe();
      if (!complaint) return;
      if (Date.now() > end) {
        throw new Error(what + '　' + complaint + '\n' + JSON.stringify(await run('state'), null, 2));
      }
      await delay(150);
    }
  }
  const mark = (kind, name, within) =>
    until(`「${name}」を操作できません。`, () => run('locate', kind, name, within));
  async function press(kind, name, within) {
    await mark(kind, name, within);
    // A refresh can move a task into another group between locating and clicking.
    // An unscoped CSS locator survives replacement of the marked DOM node.
    await call('click', { target: kind === 'css' && !within ? name : target });
  }
  const capture = (name) => call('take_screenshot', { filename: name + '.png', type: 'png' });
  const all = (parts) => (Array.isArray(parts) ? parts : [parts]);
  // What every screen has to say it is written in.
  let speaking = 'ja';

  // Without a place, names and text refer to the open dialog or the whole page.
  const ui = {
    run,
    until,
    capture,
    visit: (url) => call('navigate', { url }),
    /** Loads the page anew. Its errors are checked first, in case the browser only keeps those of the last load. */
    async reload(url) {
      await ui.quiet();
      await ui.visit(url);
    },
    key: (key) => call('press_key', { key }),
    resize: (size) => call('resize', sizes[size]),
    click: (name, within) => press('button', name, within),
    toggle: (label, within) => press('field', label, within),
    clickOn: (selector, within) => press('css', selector, within),
    async tab(name) {
      await press('tab', name);
      await until(`「${name}」に切り替わりません。`, async () => ((await run('chosen')) ? '' : '未選択'));
    },
    async unfold(name, within) {
      await mark('summary', name, within);
      if (await run('unfolded')) return;
      await call('click', { target });
      await until(`「${name}」が開きません。`, async () => ((await run('unfolded')) ? '' : '閉じたまま'));
    },
    async fill(label, value, within) {
      await mark('field', label, within);
      await call('fill_form', { fields: [{ target, type: 'textbox', name: label, value }] });
      await until(`「${label}」に入力できません。`, async () =>
        (await run('holds', value)) ? '' : '値が違います',
      );
    },
    async choose(label, value, within) {
      await until(`「${label}」で ${value} を選べません。`, async () => {
        const complaint = await run('locate', 'field', label, within);
        return complaint || ((await run('offers', value)) ? '' : '選択肢がありません');
      });
      await call('select_option', { target, values: [value] });
    },
    /** Chooses ja, en or browser. The name of the control changes with it, so its place finds it. */
    async language(choice) {
      await mark('css', '#language');
      await call('select_option', { target, values: [choice] });
      await ui.speaks(choice);
    },
    /** Waits for a language that is chosen already, such as after a reload. */
    async speaks(choice) {
      speaking = choice === 'browser' ? await run('preferred') : choice;
      await until(`表示言語が ${choice} になりません。`, async () => {
        const now = await run('language');
        return now.choice === choice && now.lang === speaking ? '' : JSON.stringify(now);
      });
    },
    /**
     * Fails on Japanese in the English page, except in the data that the page only quotes. The titles
     * are those that the button to the next task may show as its tooltip.
     */
    translated: (data = [], within, titles = []) =>
      until(
        '英語になっていない文言があります。',
        async () => (await run('untranslated', data, within, titles)).join('\n'),
        3000,
      ),

    read: (selector, within) => run('read', selector, within),
    count: (selector, within) => run('count', selector, within),
    async field(label, within) {
      const field = await run('field', label, within);
      assert(field, `「${label}」を 1 つに決められません。`);
      return field;
    },
    /** Waits for a value that the page sets by itself. */
    holds: (label, value) =>
      until(`「${label}」が ${JSON.stringify(value)} になりません。`, async () => {
        const field = await run('field', label);
        return field?.value === value ? '' : JSON.stringify(field?.value);
      }),
    see: (parts, within, limit) =>
      until('表示されません。', async () => (await run('missing', all(parts), within)).join(' / '), limit),
    gone: (parts, within) =>
      until('表示が残っています。', async () => {
        const missing = await run('missing', all(parts), within);
        return all(parts)
          .filter((part) => !missing.includes(part))
          .join(' / ');
      }),
    /** Quoted text must stay text, whatever it looks like. */
    async literal(text, within) {
      await ui.see(text, within);
      for (const [, tag] of text.matchAll(/<(\w+)/g)) {
        assert.equal(await run('count', tag, within), 0, `${text} が要素として解釈されています。`);
      }
    },
    /** A click scrolls to its target. This does not, so it notices a button that a person has to look for. */
    reachable: (names, within) =>
      until('すぐに押せない操作があります。', async () =>
        (await run('unreachable', all(names), within)).join(' / '),
      ),
    async absent(kind, names, within) {
      for (const name of all(names)) {
        assert.equal(await run('matches', kind, name, within), 0, `「${name}」は表示しない操作です。`);
      }
    },

    heading: (title) =>
      until(`「${title}」が開きません。`, async () => {
        const [now = ''] = await run('read', '#pane h1');
        return now.startsWith(title) ? '' : now || '見出しなし';
      }),
    status: (text, limit = work) =>
      until(
        `「${text}」になりません。`,
        async () => {
          const [now = ''] = await run('read', '[role=status]', '#footer');
          return now === text ? '' : now || '状態なし';
        },
        limit,
      ),
    dialog: (title) =>
      until(`「${title}」が開きません。`, async () => {
        const { dialog } = await run('state');
        return dialog.startsWith(title) ? '' : dialog || 'ダイアログなし';
      }),
    closed: () => until('ダイアログが閉じません。', async () => (await run('state')).dialog),
    async escape() {
      await ui.key('Escape');
      await ui.closed();
    },
    focused: (name) =>
      until(`「${name}」にフォーカスがありません。`, async () => {
        const { focus } = await run('state');
        return focus.startsWith(name) ? '' : focus || 'フォーカスなし';
      }),
    task: async () => (await run('state')).task,

    /** Checks the language, names, focus, structure and overflow, then keeps an image. */
    async screen(name) {
      const problems = async () => (await run('audit', speaking)).join('\n');
      await until(`${name} の表示に問題があります。`, problems, 3000);
      await capture(name);
    },
    /** With a kind and a name in top, the images begin at that control. */
    async screens(name, top) {
      for (const size of ['narrow', 'wide']) {
        await ui.resize(size);
        if (top) await until(`「${top[1]}」を表示できません。`, () => run('reveal', ...top));
        await ui.screen(`${name}-${size}`);
      }
    },
    /** Fails on an exception or an unexpected response in the page. A scenario can expect more of them. */
    async quiet(expected = []) {
      const logs = await call('console_messages', { level: 'error' });
      const known = [...logs.matchAll(/status of (\d{3})|net::(ERR_\w+)/g)].map(
        (found) => found[1] ?? found[2],
      );
      const unexpected = known.filter((name) => !provoked.includes(name) && !expected.includes(name));
      assert.deepEqual(unexpected, [], '想定しない応答があります。');
      assert.equal(Number(logs.match(/Errors: (\d+)/)?.[1]), known.length, logs.slice(0, 900));
    },
  };
  await ui.resize('wide');
  return { ui, close: mcp.close };
}
