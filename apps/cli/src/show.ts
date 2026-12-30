import type { Config } from '@sacty/contracts/config';

import type { Command, CommandContext } from './command.js';
import { invalid, splitTask } from './extra/arguments.js';
import { printJson, printLines } from './extra/output.js';
import { CommandOptions } from './options.js';
import { detailLines } from './show/detail.js';
import { changeLines, guidanceLines } from './show/guidance.js';

export const show: Command = {
  usage: 'show ID\nshow ID -context [-compare]',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    const options = new CommandOptions();
    const guidance = options.flag('context');
    const compare = options.flag('compare');
    options.parse(rest);
    const { service, signal } = context;
    if (compare.value) {
      if (!guidance.value) throw invalid('-compare は show ID -context -compare の形で指定してください');
      const changes = await service.decisionChanges(id, signal);
      if (context.json) printJson(context, changes);
      else printLines(context, changeLines(changes));
      return;
    }
    if (guidance.value) {
      const material = await service.snapshotContext(id, signal);
      if (context.json) printJson(context, material);
      else printLines(context, guidanceLines(material));
      return;
    }
    const detail = await service.detail(id, signal);
    if (context.json || context.remote) printJson(context, detail);
    else printLines(context, detailLines(detail, await currentConfig(context)));
  },
};

/** The settings only add suggestions. A stored task stays readable without them. */
async function currentConfig({ service, signal }: CommandContext): Promise<Config | undefined> {
  try {
    return (await service.current(signal)).config;
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}
