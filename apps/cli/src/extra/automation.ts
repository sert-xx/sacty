import { parseJson } from '@sacty/contracts/json';
import { checkInput } from '@sacty/application/errors';
import { registration, validateRule, ruleAction, ticketRequest } from '@sacty/domain/automation/inputs';
import type { RuleView } from '@sacty/contracts/automation';
import type { Command, ExtraContext } from './command.js';
import { invalid, Options, splitTask } from './arguments.js';
import { printJson, printLines, printTask } from './output.js';

function describe(rule: RuleView): string[] {
  const spec = rule.subscription;
  const head =
    spec.kind === 'schedule' ? spec.title : spec.kind === 'github' ? spec.match : spec.site + ' ' + spec.space;
  return [
    rule.id + ' r' + rule.revision + ' ' + spec.project + ' ' + head + ' · ' + (rule.paused ? '休止' : '有効'),
    ...(rule.problem ? [rule.problem] : []),
    ...rule.upcoming.map((at) => '  ' + new Date(at).toISOString()),
    ...rule.history.slice(0, 5).map((e) => '  ' + e.key + ' ' + e.detail + ' ' + (e.task ?? '')),
  ];
}
function overview(poll: boolean): Command {
  return {
    usage: poll ? 'poll' : 'inbox',
    async run(args, ctx) {
      new Options().parse(args);
      const data = poll ? await ctx.service.poll(ctx.signal) : await ctx.service.inbox(ctx.signal);
      if (ctx.json) return printJson(ctx, data);
      printLines(ctx, [
        ...data.rules.flatMap(describe),
        ...data.choices.map((c) => c.key + ' ' + c.receipt + ' ' + c.targets.join(', ')),
        ...data.sites.map((s) => 'Jira ' + s.name + ' ' + s.projects.join(', ')),
      ]);
    },
  };
}
async function read(ctx: ExtraContext) {
  const data = await ctx.read(512 * 1024);
  return checkInput(() => parseJson(data));
}
const preview: Command = {
  usage: 'intake-preview < subscription.json',
  async run(args, ctx) {
    new Options().parse(args);
    const input = await read(ctx);
    const info = await ctx.service.previewSubscription(
      checkInput(() => validateRule(input)),
      ctx.signal,
    );
    if (ctx.json) return printJson(ctx, info);
    printLines(ctx, [
      '確認値 ' + info.digest,
      '該当 ' + info.matches.length + ' 件',
      ...info.upcoming.map((t) => new Date(t).toISOString()),
      ...info.matches.map((m) => m.key + ' ' + m.title + ' ' + (m.eligible ? m.fingerprint : m.reason)),
    ]);
  },
};
const subscribe: Command = {
  usage: 'subscribe < registration.json',
  async run(args, ctx) {
    new Options().parse(args);
    const input = await read(ctx);
    const rule = await ctx.service.subscribe(
      checkInput(() => registration(input)),
      ctx.creator,
      ctx.signal,
    );
    if (ctx.json) return printJson(ctx, rule);
    printLines(ctx, describe(rule));
  },
};
const change: Command = {
  usage: 'intake-action ID -rev N -action pause|resume|run|scan',
  async run(args, ctx) {
    const [id, ...rest] = args;
    const options = new Options(),
      rev = options.integer('rev'),
      act = options.text('action');
    options.parse(rest);
    const result = await ctx.service.changeRule(
      checkInput(() => ruleAction({ id, revision: rev.value, action: act.value })),
      ctx.creator,
      ctx.signal,
    );
    if (ctx.json) return printJson(ctx, result);
    printLines(ctx, describe(result));
  },
};
const jira: Command = {
  usage:
    'jira -project NAME -site NAME -ticket KEY_OR_URL [-target NAME] [-backend NAME] [-report] [-receipt ID] [-retry ID]',
  async run(args, ctx) {
    const opts = new Options(),
      site = opts.text('site'),
      project = opts.text('project'),
      ticket = opts.text('ticket'),
      target = opts.text('target'),
      backend = opts.text('backend'),
      report = opts.flag('report'),
      receipt = opts.text('receipt'),
      retry = opts.text('retry');
    opts.parse(args);
    const data = checkInput(() =>
      ticketRequest({
        site: site.value,
        project: project.value,
        ticket: ticket.value,
        target: target.value || undefined,
        backend: backend.value || undefined,
        report: report.value || undefined,
        receipt: receipt.value || undefined,
        retry: retry.value || undefined,
      }),
    );
    const found = await ctx.service.importTicket(data, ctx.creator, ctx.signal);
    if (ctx.json) return printJson(ctx, found);
    if ('task' in found) return printTask(ctx, found.task);
    printLines(ctx, [
      found.choice.title,
      '対象を選んで同じ依頼を続けます。 -receipt ' +
        found.choice.receipt +
        ' -target ' +
        found.choice.targets.join('|'),
    ]);
  },
};
function confirm(name: 'jira-report' | 'issue-retry'): Command {
  return {
    usage: name + ' ID -rev N' + (name === 'jira-report' ? ' [-missing]' : ''),
    async run(args, ctx) {
      const [id, rest] = splitTask(args);
      const opts = new Options(),
        rev = opts.integer('rev'),
        missing = name === 'jira-report' ? opts.flag('missing') : undefined;
      opts.parse(rest);
      if (rev.value < 1) throw invalid('-rev を指定してください');
      const result =
        name === 'jira-report'
          ? await ctx.service.confirmReport(id, rev.value, ctx.creator, ctx.signal, missing?.value)
          : await ctx.service.retryIssue(id, rev.value, ctx.creator, ctx.signal);
      return printTask(ctx, result);
    },
  };
}
export const automationCommands = new Map<string, Command>([
  ['inbox', overview(false)],
  ['poll', overview(true)],
  ['intake-preview', preview],
  ['subscribe', subscribe],
  ['intake-action', change],
  ['jira', jira],
  ['jira-report', confirm('jira-report')],
  ['issue-retry', confirm('issue-retry')],
]);
