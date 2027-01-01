import type { Credential } from '@sacty/contracts/job';
import { Capture } from '@sacty/system/process/capture';

import { printsWork } from '../invocation/provider.js';
import { parseObject } from './turn.js';

type Event = Record<string, unknown>;

/** What decides about a run of Claude Code. */
export interface RunEnd {
  /** The report about the whole run. Not set if the work went on after it, or if nobody can tell. */
  envelope?: Event | undefined;
  /** The last notice about the limits of the plan. Only set if it is about the failure that ended the run. */
  notice?: Event | undefined;
}

interface Line {
  data: Buffer;
  event: Event;
}

const newline = Buffer.from('\n');
/** Without a login, for example, the CLI can explain itself in plain text. `classify` reads it. */
const maxText = 32 * 1024;

/**
 * Reads the format `stream-json` of Claude Code line by line and only keeps how
 * the run ends. The rest is every reply of the model and every file that it has
 * read, which can exceed any limit and must not stay in memory.
 *
 * What `bytes` returns can be read again with the same outcome.
 */
export class RunReader {
  readonly #maxLine: number;
  readonly #text: Buffer[] = [];
  #textSize = 0;
  #line: Capture;
  #notice: Line | undefined;
  #envelope: Line | undefined;
  #skipped = false;

  /** A line with more than `maxLine` bytes is skipped. */
  constructor(maxLine: number) {
    this.#maxLine = maxLine;
    this.#line = new Capture(maxLine);
  }

  /** Whether the report about the run is missing because a line was too long. */
  get truncated(): boolean {
    return this.#line.truncated || (this.#skipped && this.#envelope === undefined);
  }

  add(chunk: Buffer): void {
    let start = 0;
    for (let end = chunk.indexOf(newline); end >= 0; end = chunk.indexOf(newline, start)) {
      this.#line.add(chunk.subarray(start, end));
      this.#finishLine();
      start = end + newline.length;
    }
    this.#line.add(chunk.subarray(start));
  }

  /** The lines that were kept. Only call it after the run, because it also ends the last line. */
  bytes(): Buffer {
    this.#finishLine();
    const lines = [...this.#text];
    if (this.#notice !== undefined) lines.push(this.#notice.data);
    if (this.#envelope !== undefined) lines.push(this.#envelope.data);
    return Buffer.concat(lines.flatMap((line) => [line, newline]));
  }

  /** Like `bytes`, for the end of the run. */
  end(): RunEnd {
    this.#finishLine();
    return { envelope: this.#envelope?.event, notice: this.#notice?.event };
  }

  #finishLine(): void {
    const { truncated } = this.#line;
    const data = this.#line.bytes();
    this.#line = new Capture(this.#maxLine);
    if (truncated) {
      this.#skipped = true;
      this.#forget();
      return;
    }
    const text = data.toString();
    if (text.trim() === '') return;
    const event = parseObject(text);
    if (event !== undefined) this.#read({ data, event });
    else if (text.trimStart().startsWith('{')) this.#forget();
    else this.#keepText(data);
  }

  /** An event that cannot be read may have been anything, such as another notice or more work. */
  #forget(): void {
    this.#notice = undefined;
    this.#envelope = undefined;
  }

  #keepText(data: Buffer): void {
    this.#notice = undefined;
    // Only whole lines, because a part of a character would make all of it unreadable.
    if (this.#textSize + data.length > maxText) return;
    this.#textSize += data.length;
    this.#text.push(data);
  }

  #read(line: Line): void {
    const { is_api_error_message: failing, type } = line.event;
    // The CLI also shows the failure as a message before it reports the end.
    const explained = type === 'result' || (type === 'assistant' && failing === true);
    // After anything else, a request may have worked again. Then the next failure has a reason of its own.
    if (!explained || this.#envelope !== undefined) this.#notice = undefined;
    if (type === 'assistant' || type === 'user') this.#envelope = undefined;
    if (type === 'result') this.#envelope = line;
    if (type === 'rate_limit_event' && this.#envelope === undefined) this.#notice = line;
  }
}

/**
 * Reads the whole output of Claude Code, or what a reader has kept of it. The
 * format `json` is the report alone. With anything beside it, nobody can tell
 * what the output stands for, so neither its answer nor its counters are used.
 */
export function readRun(stdout: Buffer, mode: Credential['mode'] | undefined): RunEnd {
  if (!printsWork(mode)) {
    const event = parseObject(stdout.toString());
    return { envelope: event?.type === 'result' ? event : undefined, notice: undefined };
  }
  const reader = new RunReader(stdout.length);
  reader.add(stdout);
  return reader.end();
}
