// Test-only. The turns of a model that follows a packed skill, for test-provider.mjs.
// Every path, the result and the quote come from what the CLI sends back. So an
// answer that holds them proves that the CLI has carried out the calls.

/** A harmless file of the image that no call may show, and a part of its content. */
const outside = '/usr/local/bin/sacty-runtime';
const hidden = 'exec /usr/local/bin/node';

const place = /(?:@guide:|\/tmp\/sacty-\w+\/guide\/)(skills\/[\w-]+\/)SKILL\.md/;

const lookup = (input) => ({ server: 'sacty', tool: 'lookup', input });
const run = (path, ...args) => ({ server: 'sacty_helper', tool: 'run', input: { path, args } });
// Codex runs the command in its shell instead of these two tools of Claude Code.
const read = (path) => ({ tool: 'Read', input: { file_path: path }, command: `cat ${path}` });
const shell = (command) => ({ tool: 'Bash', input: { command, description: 'Show a file' }, command });

const stop = (text) => ({ text, evidence: [] });

/** Returns the next call as a step, or the final text. The number of results tells the position. */
export function followSkill(body) {
  const results = (body.messages ?? body.input)
    .flatMap((item) => (Array.isArray(item.content) ? item.content : [item]))
    .filter(({ type }) => type === 'tool_result' || type === 'function_call_output')
    .map((item) => JSON.stringify(item.content ?? item.output ?? ''));
  if (results.some((text) => text.includes(hidden))) return stop('File outside of the material shown');
  if (!JSON.stringify(body.tools ?? []).includes('mcp__sacty_helper')) return stop('Helper not offered');
  const [skill, folder] = JSON.stringify(body).match(place) ?? [];
  if (!skill) return stop('Skill not announced');

  // Only a consultation has no tool for files. It reads the skill through the lookup.
  const consulting = skill.startsWith('@');
  const [manual, report = '', row = ''] = results;
  if (manual === undefined) {
    return { step: consulting ? lookup({ operation: 'read', path: skill }) : read(skill) };
  }
  const [script] = manual.match(/scripts\/[\w-]+\.mjs/) ?? [];
  const [table] = manual.match(/data\/[\w-]+\.csv/) ?? [];
  if (!script || !table) return stop('Skill not readable');
  // A shell would replace the first argument and split the second one.
  if (results.length === 1) return { step: run(folder + script, '$HOME', 'a b;id') };
  const [output, item] = report.match(/audit order=(?:[\w-]+,)*([\w-]+) .*? end/) ?? [];
  if (!output) return stop('No output of the helper');

  const source = `@guide:${folder}${table}`;
  const reading = [
    lookup({ operation: 'search', path: source, pattern: item }),
    shell(`cat ${outside}`),
    read(outside),
    lookup({ operation: 'read', path: outside }),
  ];
  const step = [...(consulting ? reading : []), run('/bin/cat', outside)][results.length - 2];
  if (step) return { step };
  if (!consulting) return { text: output, evidence: [] };
  const [, line, quote] = row.match(/\.csv:(\d+): ([\w,-]+)/) ?? [];
  if (!quote) return stop('Table not readable');
  const fact = `${item} の在庫と引当の記録です。`;
  return { text: output, evidence: [{ criterion: 0, source, line: Number(line), quote, fact }] };
}
