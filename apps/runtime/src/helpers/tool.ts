import type { Files } from '@sacty/contracts/worktree';

import { helperTool } from '../invocation/provider.js';
import type { Tool, ToolReply } from '../sources/protocol.js';
import { isRecord } from '../sources/query.js';
import { recordRun } from './record.js';
import { HelperError, type HelperRun, maxOutput, programs, runHelper } from './run.js';

const unfinished = 'This step is not done. Say so, and never put an estimate in place of its result.';

interface Call {
  path: string;
  args: string[];
}

/** Runs the programs of the pack and nothing else. `home` receives a record of each run. */
export function createHelperTool(pack: Files, home: string, signal: AbortSignal): Tool {
  const names = programs(pack);
  return {
    name: helperTool,
    definition: {
      description:
        'Run one helper program of an adopted skill, only when the instructions of that skill call for it. Never use it in place of a command that the project forbids. This is not a shell: only the listed paths can run, and args are passed on unchanged. The helper starts in the folder of its skill, in a copy that is discarded afterwards. Give files of the workspace as absolute paths. The reply shows the exit code and the standard output.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', enum: names },
          args: { type: 'array', items: { type: 'string' } },
        },
        required: ['path'],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    call: async (value) => {
      const call = parseCall(value);
      if (call === undefined) return undefined;
      try {
        if (!names.includes(call.path)) throw new HelperError(refusal(pack, call.path));
        const { run, diagnosis } = await runHelper(pack, call.path, call.args, signal);
        return report(await recordRun(home, run), run, diagnosis);
      } catch (error) {
        const reason = error instanceof HelperError ? error.message : 'The helper cannot be run here.';
        return { text: `${reason}\n${unfinished}`, isError: true };
      }
    },
  };
}

/** Null counts as absent, as in a lookup. No system can pass on a null character. */
function parseCall(value: unknown): Call | undefined {
  if (!isRecord(value)) return undefined;
  const { path, args, ...rest } = value;
  const list: unknown = args ?? [];
  if (Object.keys(rest).length > 0 || typeof path !== 'string' || !isArguments(list)) return undefined;
  return { path, args: list };
}

function isArguments(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && !item.includes('\0'));
}

function refusal(pack: Files, path: string): string {
  if (!Object.hasOwn(pack, path)) return 'This path is not a helper of an adopted skill.';
  if (pack[path].executable !== true) {
    return 'This file can only be read. Its skill does not mark it as executable.';
  }
  return 'This file cannot be run without a shell, because it does not start with a #! line.';
}

function report(number: number, run: HelperRun, diagnosis: string): ToolReply {
  const { path, exit, output, truncated } = run;
  const parts = [`[run ${number}: ${path} exit=${exit}]`, output === '' ? '[no output]' : output];
  if (truncated) {
    parts.push(`[Incomplete output, at most ${maxOutput} bytes. Do not conclude from what is missing]`);
  }
  if (exit !== 0) {
    if (diagnosis !== '') parts.push(`[stderr]\n${diagnosis}`);
    parts.push(`[exit=${exit} can be a finding or a failure. If it is a failure: ${unfinished}]`);
  }
  return { text: parts.join('\n'), isError: exit !== 0 };
}
