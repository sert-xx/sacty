// Run only the bundled demo in a separate journal and a fresh Playwright MCP
// profile. The application is driven through the same UI a user sees. Every
// scenario lives in smoke/ and leaves the page wide, in Japanese and without a
// dialog. Once there is a task, it also leaves the list or a task open, not a
// form. Only reconnect signs out at its end, where language begins.
//
// Without an argument, every scenario runs. While working on some of them,
// --from NAME and --to NAME run that part and what it builds on.
import { openBrowser } from './smoke/browser.mjs';
import { scenarios, select } from './smoke/scenarios.mjs';
import { prepare } from './smoke/setup.mjs';
import { taskSteps } from './smoke/tasks.mjs';

async function exercise(app, ui, selected) {
  const tools = { app, ui, steps: taskSteps({ app, ui }) };
  const done = {};
  for (const { run, input } of selected) {
    done[run.name] = await run(tools, input?.(done));
    console.log('PASS ·', run.name);
  }
  await ui.quiet();
  app.untouched();
}

const selected = select(process.argv.slice(2));
const app = await prepare();
let browser;
try {
  await app.launch();
  const secrets = [app.token, app.nextToken, app.adminToken];
  browser = await openBrowser({ origin: app.origin, out: app.screens, secrets });
  await exercise(app, browser.ui, selected);
  if (selected.length < scenarios.length) {
    const count = `${selected.length} / ${scenarios.length}`;
    console.log('PARTIAL ·', count, '全件の合格ではありません。引数なしで全件を確認してください。');
  }
} catch (error) {
  // The page shows more than the message. A closed browser must not hide it.
  await browser?.ui.capture('failure').catch(() => {});
  throw error;
} finally {
  browser?.close();
  await app.close();
  console.log('Journal and screenshots:', app.out);
}
