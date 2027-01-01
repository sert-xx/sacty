// What the smoke test runs, and in which order.
import { parseArgs } from 'node:util';
import { consult, sources } from './consult.mjs';
import { contexts } from './contexts.mjs';
import { correction } from './correction.mjs';
import { delivery } from './delivery.mjs';
import { decision, examples, knowledge, preparation } from './knowledge.mjs';
import { language } from './language.mjs';
import { list } from './list.mjs';
import { proposal } from './proposal.mjs';
import { inspection, page } from './publish.mjs';
import { questions, repair } from './questions.mjs';
import { reconnect } from './reconnect.mjs';
import { boundaries, connect, mistakes } from './start.mjs';

/**
 * A scenario needs the earlier ones whose tasks or page it builds on. Its input
 * is taken from their results. The page starts with the form of a request only
 * while there is no task, so most of them need the first delivery.
 */
export const scenarios = [
  { run: connect, needs: [] },
  { run: boundaries, needs: ['connect'] },
  { run: contexts, needs: ['connect'] },
  { run: mistakes, needs: ['connect'] },
  { run: delivery, needs: ['connect'] },
  { run: correction, needs: ['delivery'], input: (done) => ({ other: done.delivery }) },
  { run: consult, needs: ['delivery'] },
  {
    run: sources,
    needs: ['delivery', 'consult'],
    input: (done) => ({ parent: done.consult.parent, trial: done.delivery }),
  },
  { run: page, needs: ['consult'], input: (done) => done.consult },
  { run: inspection, needs: ['delivery'] },
  { run: questions, needs: ['delivery'] },
  { run: repair, needs: ['delivery'] },
  { run: proposal, needs: ['delivery'] },
  { run: preparation, needs: ['delivery'] },
  { run: examples, needs: ['delivery'] },
  { run: knowledge, needs: ['examples'], input: (done) => ({ task: done.examples }) },
  { run: decision, needs: ['examples'], input: (done) => ({ task: done.examples }) },
  // The change of this task waits for its approval, also after a new condition.
  { run: list, needs: ['examples'], input: (done) => ({ ready: done.examples }) },
  { run: reconnect, needs: ['delivery'], input: (done) => ({ task: done.delivery }) },
  // The one before signs out, so this one can begin without a connection.
  { run: language, needs: ['delivery', 'reconnect'], input: (done) => ({ task: done.delivery }) },
];

/**
 * Everything, unless the arguments name the first or the last scenario of a
 * part. What the part builds on is added, and nothing within a scenario is left
 * out. A name that does not exist is an error.
 */
export function select(args) {
  const { values } = parseArgs({ args, options: { from: { type: 'string' }, to: { type: 'string' } } });
  const names = scenarios.map(({ run }) => run.name);
  const { from = names[0], to = names.at(-1) } = values;
  for (const name of [from, to]) {
    if (!names.includes(name)) {
      throw new Error(`「${name}」というシナリオはありません。指定できる名前: ${names.join(', ')}`);
    }
  }
  const part = names.slice(names.indexOf(from), names.indexOf(to) + 1);
  if (part.length === 0) throw new Error(`「${to}」は「${from}」より前のシナリオです。`);

  const chosen = new Set(part);
  // Needs come earlier in the list, so one pass from its end also finds theirs.
  for (const { run, needs } of scenarios.toReversed()) {
    if (chosen.has(run.name)) needs.forEach((name) => chosen.add(name));
  }
  return scenarios.filter(({ run }) => chosen.has(run.name));
}
