/* global document, getComputedStyle, innerHeight, innerWidth, location, NodeFilter, window */

// Runs inside the page. browser.mjs sends this function as source, so it must
// not refer to anything outside itself. It finds controls by the name a person
// or a screen reader gets, and never operates them.
export function pageTools() {
  const tidy = (value) => (value ?? '').replace(/\s+/g, ' ').trim();
  const shown = (el) => el.checkVisibility({ visibilityProperty: true });
  const list = (root, selector) => [...(root?.querySelectorAll(selector) ?? [])];
  const dialogs = () => list(document, '[role=dialog]:not([data-closed], [data-ending-style])').filter(shown);
  const front = () => dialogs().at(-1) ?? document.body;
  const scope = (within) => (within ? document.querySelector(within) : front());
  const marked = () => document.querySelector('[data-smoke-target]');
  const kinds = {
    button: 'button:not([role=tab])',
    tab: '[role=tab]',
    summary: 'summary',
    field: 'input, select, textarea',
  };

  // Text in closed details and hidden tabs is left out.
  const words = (root, skipped) => {
    if (!root) return '';
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let text = '';
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement;
      const outside = skipped && parent.closest(skipped);
      if (shown(parent) && !(outside && root.contains(outside))) text += walker.currentNode.data;
    }
    return tidy(text);
  };

  const named = (el) => {
    const ids = el.getAttribute('aria-labelledby');
    if (ids)
      return tidy(
        ids
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent)
          .join(' '),
      );
    const labels = [...(el.labels ?? [])].map((label) => label.textContent);
    const label = tidy(el.getAttribute('aria-label')) || tidy(labels.join(' '));
    if (label) return label;
    return (el.matches(kinds.field) ? '' : words(el, '[aria-hidden=true]')) || tidy(el.title);
  };

  // An exact name wins, then the beginning, then any part of it.
  const find = (kind, wanted, within) => {
    const want = tidy(wanted);
    const all = list(scope(within), kinds[kind])
      .filter(shown)
      .map((el) => ({ el, name: named(el) }));
    const tests = [(name) => name === want, (name) => name.startsWith(want), (name) => name.includes(want)];
    for (const test of tests) {
      const found = all.filter(({ name }) => test(name));
      if (found.length) return found.map(({ el }) => el);
    }
    return [];
  };
  const matching = (kind, wanted, within) =>
    kind === 'css' ? list(scope(within), wanted).filter(shown) : find(kind, wanted, within);

  const names = (issues) => {
    const controls = 'a[href], button, input, select, textarea, summary, [tabindex="0"]';
    for (const el of list(front(), controls)) {
      if (shown(el) && !el.closest('[aria-hidden=true]') && !named(el)) {
        issues.push('名前のない部品　' + el.outerHTML.slice(0, 160));
      }
    }
    for (const el of list(front(), '[aria-labelledby], [aria-describedby]')) {
      const ids = [el.getAttribute('aria-labelledby'), el.getAttribute('aria-describedby')].filter(Boolean);
      for (const id of ids.flatMap((value) => value.split(/\s+/))) {
        if (!document.getElementById(id)) issues.push('参照先のない説明　' + el.outerHTML.slice(0, 160));
      }
    }
    const ids = list(document, '[id]').map((el) => el.id);
    for (const id of new Set(ids.filter((value, index) => ids.indexOf(value) !== index))) {
      issues.push('重複した id　' + id);
    }
  };

  const structure = (issues, lang) => {
    if (document.documentElement.lang !== lang) issues.push(`文書の言語が ${lang} ではありません`);
    if (!tidy(document.title)) issues.push('文書の題名がありません');
    if (list(document, 'main').length !== 1) issues.push('main が 1 つではありません');
    const dialog = dialogs().at(-1);
    if (!dialog) return;
    if (!named(dialog)) issues.push('ダイアログに名前がありません');
    if (!dialog.contains(document.activeElement)) issues.push('フォーカスがダイアログの外にあります');
    const box = dialog.getBoundingClientRect();
    if (box.left < -1 || box.top < -1 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1) {
      issues.push('ダイアログが画面からはみ出しています');
    }
  };

  // Code, tables of a patch and the tabs scroll by themselves on purpose. A
  // person can reach them with the keyboard. Nothing else may scroll sideways.
  const overflow = (issues) => {
    const wide = (el) => el.scrollWidth > el.clientWidth + 1;
    if (wide(document.documentElement)) issues.push('画面全体が横にあふれています');
    for (const el of list(document, 'header, main, body *')) {
      if (!wide(el) || !shown(el) || el.matches('textarea, input, select, [tabindex="0"], [role=tablist]'))
        continue;
      const bar = el.matches('body header, main');
      if (bar || ['auto', 'scroll'].includes(getComputedStyle(el).overflowX)) {
        issues.push('横にあふれた領域　' + el.outerHTML.slice(0, 160));
      }
    }
  };

  const real = () => (window.smokeFetch ??= window.fetch);
  const pathOf = (input) => new URL(String(input), location.href).pathname;

  // Until restore, whatever the page reads has to wait. It keeps the version that it shows, while
  // its actions go to the real server at once.
  const hold = (losesFirst) => {
    const fetch = real();
    const { promise: released, resolve: release } = Promise.withResolvers();
    const replies = [];
    window.smokeHold = { release, replies };
    window.fetch = async (...args) => {
      if ((args[1]?.method ?? 'GET') === 'GET') await released;
      const reply = await fetch(...args);
      if (!pathOf(args[0]).endsWith('/actions')) return reply;
      replies.push(reply.status);
      if (losesFirst && replies.length === 1) throw new TypeError('connection lost');
      return reply;
    };
  };

  return {
    /** Marks the only match for the next MCP call. Returns why it cannot be used. */
    locate(kind, wanted, within) {
      const found = matching(kind, wanted, within);
      if (found.length !== 1) return `該当 ${found.length} 件`;
      if (found[0].matches(':disabled, [aria-disabled=true]')) return '操作できない状態';
      marked()?.removeAttribute('data-smoke-target');
      found[0].setAttribute('data-smoke-target', '');
      return '';
    },
    /** Scrolls the only match to the top, a field with its label, so that an image shows what follows it. */
    reveal(kind, wanted, within) {
      const found = matching(kind, wanted, within);
      if (found.length !== 1) return `該当 ${found.length} 件`;
      const [el] = found;
      (kind === 'field' ? el.parentElement : el).scrollIntoView({ block: 'start' });
      return '';
    },
    /** How far below the edge of the window the only match begins, or null. */
    top(kind, wanted, within) {
      const found = matching(kind, wanted, within);
      return found.length === 1 ? Math.round(found[0].getBoundingClientRect().top) : null;
    },
    /** The buttons that a person cannot press at once: missing, disabled, outside of the window or covered. */
    unreachable: (wanted, within) =>
      wanted.filter((name) => {
        const [el, ...more] = find('button', name, within);
        if (!el || more.length || el.matches(':disabled, [aria-disabled=true]')) return true;
        const { left, top, width, height } = el.getBoundingClientRect();
        return !el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      }),
    unfolded: () => Boolean(marked()?.parentElement?.open),
    chosen: () => marked()?.getAttribute('aria-selected') === 'true',
    holds: (value) => marked()?.value === value,
    offers: (value) => [...(marked()?.options ?? [])].some((option) => option.value === value),
    matches: (kind, wanted, within) => find(kind, wanted, within).length,
    field(label, within) {
      const [el, ...more] = find('field', label, within);
      if (!el || more.length) return null;
      return {
        value: el.type === 'password' ? '' : el.value,
        empty: !el.value,
        checked: Boolean(el.checked),
        disabled: el.matches(':disabled'),
        valid: el.checkValidity(),
        options: [...(el.options ?? [])].map((option) => option.value),
        // What a closed list shows. The value alone does not tell what a person reads.
        text: tidy(el.selectedOptions?.[0]?.text),
      };
    },
    missing(parts, within) {
      const text = words(scope(within));
      return parts.filter((part) => !text.includes(tidy(part)));
    },
    read: (selector, within) =>
      list(scope(within), selector)
        .filter(shown)
        .map((el) => words(el)),
    /** Counts elements in the document, whether they are visible or not. */
    count: (selector, within) => list(scope(within), selector).length,
    state() {
      const active = document.activeElement;
      return {
        task: new URLSearchParams(location.search).get('task') ?? '',
        dialog: dialogs().length ? named(front()) : '',
        focus: active && active !== document.body ? named(active).slice(0, 200) : '',
        footer: words(document.querySelector('#footer')),
        alerts: list(document, '[role=alert]')
          .filter(shown)
          .map((el) => words(el)),
      };
    },
    /** Where a credential can be found outside the memory of the page. */
    traces(secret) {
      const places = {
        sessionStorage: window.sessionStorage,
        localStorage: window.localStorage,
        url: { href: location.href },
      };
      return Object.keys(places).filter((name) =>
        Object.values({ ...places[name] }).some((value) => String(value).includes(secret)),
      );
    },
    audit(lang) {
      const issues = [];
      structure(issues, lang);
      names(issues);
      overflow(issues);
      return issues;
    },
    /** The choice that the page offers, and the language that it says it is written in. */
    language: () => ({
      choice: document.querySelector('#language')?.value,
      lang: document.documentElement.lang,
    }),
    /** What a page without a choice has to use: the first of the two that the browser prefers, or English. */
    preferred: () =>
      window.navigator.languages
        .map((tag) => tag.toLowerCase().split('-')[0])
        .find((name) => ['ja', 'en'].includes(name)) ?? 'en',
    /** The name of the only match, for a field whose wording depends on the language. */
    called(selector, within) {
      const [el, ...more] = matching('css', selector, within);
      return el && !more.length ? named(el) : '';
    },
    /**
     * Japanese on the English page, in text, options and descriptions. Data keeps its own language.
     * What is left after taking it away is wording that nobody translated. The titles of other tasks
     * are data in one place only: as the whole tooltip of the button that leads to the next task.
     * Anywhere else the same words may be wording of the page, so they still count.
     */
    untranslated(data, within, titles = []) {
      const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
      const known = data
        .map(tidy)
        .filter((value) => japanese.test(value))
        .sort((a, b) => b.length - a.length);
      const root = scope(within);
      const found = within ? [] : [document.title];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const parent = walker.currentNode.parentElement;
        // The options of a closed list are not drawn, but a person reads them on opening it.
        const drawn = shown(parent.closest('select') ?? parent);
        if (drawn && !parent.closest('body [lang=ja]')) found.push(walker.currentNode.data);
      }
      const others = titles.map(tidy);
      const quotes = (el, name) =>
        name === 'title' && el.id === 'next-attention' && others.includes(tidy(el.getAttribute(name)));
      const attributes = ['aria-label', 'title', 'placeholder'];
      for (const el of list(root, attributes.map((name) => `[${name}]`).join())) {
        if (!shown(el)) continue;
        const own = attributes.filter((name) => !quotes(el, name));
        found.push(...own.map((name) => el.getAttribute(name)));
      }
      const rest = found.map((text) => known.reduce((left, value) => left.replaceAll(value, ''), tidy(text)));
      return [...new Set(rest.filter((text) => japanese.test(text)))];
    },
    /** Keeps the page from noticing what others change, until restore. */
    holdReads: () => hold(false),
    /** Also drops the next reply to an action, after the server has stored it. */
    loseReply: () => hold(true),
    /** Adds a sample to what this page reads about one task. The server keeps its own. */
    overlay(id, sample) {
      const fetch = real();
      window.fetch = async (...args) => {
        const reply = await fetch(...args);
        if (pathOf(args[0]) !== `/api/tasks/${id}` || !reply.ok) return reply;
        const body = JSON.stringify({ ...(await reply.json()), ...sample });
        return new Response(body, { headers: { 'Content-Type': 'application/json' } });
      };
    },
    /** Notes whatever the page sends, until restore. Nothing is held back or changed. */
    watchWrites() {
      const fetch = real();
      const sent = [];
      window.smokeHold = { release: () => {}, replies: sent };
      window.fetch = (...args) => {
        const { method = 'GET', body = 'null' } = args[1] ?? {};
        if (method !== 'GET') sent.push({ path: pathOf(args[0]), body: JSON.parse(body) });
        return fetch(...args);
      };
    },
    /**
     * Ends all of these. Returns how the server answered each action while reads had to wait, or what
     * the page has sent while it was watched.
     */
    restore() {
      window.fetch = real();
      window.smokeHold?.release();
      return window.smokeHold?.replies;
    },
  };
}
