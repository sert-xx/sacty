#!/usr/bin/env node
// Test-only loopback provider. Runs the real CLI against synthetic responses,
// inside a container started with --network none. No production key is needed.
import { createServer } from 'node:http';
import { crc32 } from 'node:zlib';
import { spawn } from 'node:child_process';
import { basename, resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { commonKey, failureOf, stateOf } from './test-outage.mjs';
import { followSkill } from './test-skill.mjs';

const cli = basename(process.argv[1]);
// Several CLIs can run side by side in one container, so each gets a free port.
// Only the settings of a compatible provider already name one.
const fixedPort = 45819;
const port =
  process.env.TRIAL_CODEX_PROVIDER_KEY ||
  process.argv.some((value) => value.includes(`127.0.0.1:${fixedPort}/`))
    ? fixedPort
    : 0;
const slowMs = 15_000;
const file = 'src/stock.mjs';
const original = 'return current - count;';
const fixed = 'return Math.max(0, current - count);';
const kept = 'return current < 0 ? current - count : Math.max(0, current - count);';
const example = existsSync(file);
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const schema = JSON.parse(
  cli === 'codex' ? readFileSync(arg('--output-schema'), 'utf8') : arg('--json-schema'),
);
const writing = example && !schema.properties.verdict && !schema.properties.goal && !schema.properties.signals;
let turn = 0;
let diagnostic = '';
const needsPatch = existsSync('patch-required.txt');
const offline = existsSync('missing-lookup.txt') && existsSync('sample.txt');
// Only looks at the tools. The second file takes away the settings that keep some
// of them out, which shows that the check would find them.
const offers = existsSync('offered-tools.txt');
const loose = existsSync('loose-settings.txt');
const discovery = !offline && !offers && existsSync('lookup.ts') && existsSync('sample.txt');
const lookupArgs = { operation: 'related', pattern: 'lookupTarget' };
// One program with and without the option that a test forbids. Only Codex has a
// shell. The files that appear tell which call has run.
const copies = existsSync('copy-commands.txt')
  ? ['cp -p sample.txt with-option.txt', 'cp sample.txt without-option.txt']
  : [];
let guidePath = '';
// The runtime only names this server if a packed skill has a program.
const skilled = process.argv.some((value) => value.includes('sacty_helper'));
let work;
// What the key of the current request stands for.
let state = 'ok';
let edit;

const heading = '\n依頼と検証のデータ\n';

/** What a person has sent back, as far as the CLI has passed it on. */
function receivedDirection(body) {
  const texts = (body.messages ?? body.input).flatMap(({ content }) =>
    Array.isArray(content) ? content.map(({ text }) => text) : [content],
  );
  const prompt = texts.find((text) => typeof text === 'string' && text.includes(heading));
  return prompt && JSON.parse(prompt.split(heading).at(-1).split('\n')[0]).human_direction;
}

/** Undefined if the direction or the version that it is about has not arrived. */
function chooseEdit(body) {
  const direction = receivedDirection(body);
  const edits = [
    [!direction, original, fixed],
    [direction?.includes('負の在庫は元の計算'), fixed, kept],
    [direction?.includes('負の在庫も 0'), kept, fixed],
  ];
  const [, from, to] = edits.find(([wanted]) => wanted) ?? [];
  if (!from || !readFileSync(file, 'utf8').includes(from)) return undefined;
  // Unfinished work can be told apart if it ever reaches a result.
  return { from, to: state === 'midway' ? to + ' // unfinished' : to };
}

const listing = { server: 'sacty', tool: 'lookup', input: { operation: 'list' } };

/** Whether the lookup has named the sample file. The prompt names it as well, so only results count. */
function hasListed({ input = [] }) {
  return input.some(
    ({ type, output }) => type === 'function_call_output' && JSON.stringify(output).includes(file),
  );
}

/**
 * How many times a reply reports the usage of one attempt. The last one does, so
 * that the amount does not depend on the number of requests. A failure has none,
 * so then it is the reply before it.
 */
function share(last, editing) {
  return last || state === 'each' || (state === 'midway' && editing) ? 1 : 0;
}

// Other workers, goals, the web, images and the apps of an account. The names
// depend on the model, so a namespace counts as well.
const unrequested = new RegExp(
  '(?:^|__)(?:multi_agent|collaboration__|spawn_agent|Agent$|Task$|create_goal|update_goal|' +
    'web_search|image_?gen|codex_apps)',
);
const foreignServer = /^mcp__(?!sacty(?:_helper)?__)/;
/** Some models get this tool, whose programs call most of the others. */
const programTool = /(?:^|__)exec$/;
const program =
  "text('tools: ' + ALL_TOOLS.map(({ name }) => name).join(' '));\n" +
  `text(await tools.mcp__sacty__lookup(${JSON.stringify(lookupArgs)}));`;
const extra = new Set();
let lookupReady = false;

/** Every definition of a request, with its namespace in front. Some models get them as a part of the input. */
function definitions({ input, tools }) {
  const open = (tool, space = '') => {
    const name = space + (tool.name ?? tool.type);
    if (!Array.isArray(tool.tools)) return [{ name, text: tool.description ?? '' }];
    return tool.tools.flatMap((inner) => open(inner, name.replace(/_*$/, '__')));
  };
  const inline = Array.isArray(input) ? input.flatMap((item) => item.tools ?? []) : [];
  return [...(tools ?? []), ...inline].flatMap((tool) => open(tool));
}

/** The names that the program has printed. A definition does not have to mention them. */
function listedTools({ input = [] }) {
  if (!offers) return [];
  return input.flatMap(
    ({ output }) =>
      JSON.stringify(output ?? '')
        .match(/tools: ([\w ]+)/)?.[1]
        .split(' ') ?? [],
  );
}

function inspectTools(body, data) {
  const tools = definitions(body);
  if (cli === 'codex' && tools.length === 0) diagnostic = 'No tool definitions readable';
  const names = tools.map(({ name }) => name);
  // The source is only part of the input once the lookup has returned it.
  lookupReady ||= names.includes('mcp__sacty__lookup') || data.includes('SACTY_DISCOVERY_PROOF');
  // A description may name a server only as an example, so there the server alone does not count.
  const described = tools.flatMap(({ name, text }) =>
    programTool.test(name) ? (text.match(/\b[a-z]+_\w+/g) ?? []) : [],
  );
  const found = [...names, ...listedTools(body)];
  for (const name of [...found, ...described])
    if (unrequested.test(name)) extra.add(name.replace(/^collaboration__/, ''));
  for (const name of found) if (foreignServer.test(name)) extra.add(name);
  if (extra.size > 0) diagnostic = 'Unrequested tools: ' + [...extra].sort().join(' ');
}

// Only the synthetic rule or sample file enables request inspection. Apart from
// the names of tools, never log a header, prompt, tool result or credential,
// including on a test failure.
function inspectFixture(headers, body) {
  const data = JSON.stringify(body);
  // The viewpoint review has no sample file, because it starts in an empty directory.
  if (data.includes('SACTY_EXPECTED_RULE')) inspectTools(body, data);
  if (!existsSync('sample.txt')) return;
  const key = commonKey;
  const usesKey = cli === 'claude' && process.env.ANTHROPIC_API_KEY;
  if (usesKey ? headers['x-api-key'] !== key : headers.authorization !== 'Bearer ' + key)
    diagnostic = 'Unexpected authentication header';
  if (!data.includes('SACTY_EXPECTED_RULE')) diagnostic = 'Selected rule not received';
  if (data.includes('SACTY_HIDDEN_PROJECT_INSTRUCTION')) diagnostic = 'Implicit project instructions';
  if (data.includes(key)) diagnostic = 'Credential in model payload';
  if (discovery) {
    const proof = data.includes('SACTY_DISCOVERY_PROOF');
    if (turn < 2 && proof) diagnostic = 'Source exposed before lookup';
    if (turn >= 2 && (!proof || !data.includes('Stage-start snapshot')))
      diagnostic = 'Missing candidate response';
  }
  if (!offers && (needsPatch || process.env.ANTHROPIC_API_KEY || process.env.CODEX_API_KEY)) {
    const marker = needsPatch ? 'SACTY_PATCH_REMOVED_TAIL' : 'SACTY_CHOSEN_SKILL';
    const entry = needsPatch
      ? /\/tmp\/sacty-[A-Za-z0-9]+\/guide\/\.changes\.patch/
      : /\/tmp\/sacty-[A-Za-z0-9]+\/guide\/selected\/SKILL\.md/;
    if (turn === 0) {
      guidePath = data.match(entry)?.[0] || '';
      if (!guidePath || data.includes(marker)) diagnostic = 'Guide not available on demand';
    } else if (!data.includes(marker)) diagnostic = 'Missing guide contents after read';
  }
}

// The CLI checks an answer against the schema, which only sometimes has this field.
function answer() {
  return schema.properties.unmet ? { ...outcome(), unmet: [] } : outcome();
}

function outcome() {
  if (work) {
    const { text = '', evidence = [] } = work;
    if (schema.properties.dependency) return { summary: text, dependency: '', question: '' };
    // Without evidence the text names a deviation. An open point lets it pass the checks of the runtime.
    const unknowns = evidence.length > 0 ? [] : [text];
    return { reason: 'スキルの手順で調べました。', answer: text, evidence, assumptions: [], unknowns };
  }
  if (discovery && turn < 3) return { summary: 'Missing lookup turn' };
  if (needsPatch)
    return {
      verdict: diagnostic || turn < 2 ? 'unsure' : 'pass',
      summary: diagnostic || '削除行を確認しました。',
      findings: [],
    };
  if (schema.properties.dependency) {
    // Not a lasting deviation, because a later turn can still bring the lookup.
    const missing = offers && !lookupReady && 'Lookup not available';
    return { summary: diagnostic || missing || 'ローカルの応答を確認しました。', dependency: '', question: '' };
  }
  if (diagnostic) return { summary: diagnostic };
  if (schema.properties.goal || schema.properties.proposal) {
    const proposal = {
      goal: '出庫後の残数を負にしない',
      criteria: ['在庫不足のとき0を返す'],
      approach: ['計算結果に下限を設ける'],
      excludes: [],
      question: '',
      parallel: false,
    };
    if (schema.properties.goal) return proposal;
    return {
      reason: '在庫表示の変更なので、着手前の提案を出します。',
      page: null,
      inspect: false,
      use_inspection: '',
      answer: '',
      evidence: [],
      assumptions: [],
      unknowns: [],
      epic: null,
      proposal,
    };
  }
  if (schema.properties.signals) return { summary: '変更後の下限を照合しました。', signals: [] };
  if (schema.properties.responses)
    return {
      verdict: 'pass',
      action: '変更と検証を照合し、残数の下限を確認しました。',
      responses: [],
      corrections: [],
    };
  if (schema.properties.verdict) {
    const ok = readFileSync(file, 'utf8').includes(fixed);
    return {
      verdict: ok ? 'pass' : 'unsure',
      summary: ok ? '残数の下限を確認しました。' : '変更がありません。',
      findings: [],
    };
  }
  throw Error('Unsupported fixture schema');
}

// Only emit a model tool request. The provider never edits the file itself.
// In a real CLI test the resulting patch proves the requested tool ran.
function claudeBlock(message) {
  const names = message.tools?.map((tool) => tool.name) || [];
  const call = (name, input) => ({ type: 'tool_use', id: 'toolu_fixture_' + turn, name, input });
  if (work?.step) {
    const { server: from, tool, input } = work.step;
    return call(from ? `mcp__${from}__${tool}` : tool, input);
  }
  if (guidePath && turn === 1)
    return call('Read', { file_path: guidePath, ...(needsPatch ? { offset: 129, limit: 1 } : {}) });
  if (discovery && turn === 2) return call('mcp__sacty__lookup', lookupArgs);
  if (edit && turn === 1) return call('Read', { file_path: resolve(file) });
  if (edit && turn === 2)
    return call('Edit', { file_path: resolve(file), old_string: edit.from, new_string: edit.to });
  if (names.includes('StructuredOutput')) return call('StructuredOutput', answer());
  return { type: 'text', text: JSON.stringify(answer()) };
}

function anthropic(message, send, end) {
  const block = claudeBlock(message);
  const tool = block.type === 'tool_use';
  const text = tool ? JSON.stringify(block.input) : block.text;
  const reason = tool ? 'tool_use' : 'end_turn';
  const times = share(!tool || block.name === 'StructuredOutput', block.name === 'Edit');
  const usage = {
    input_tokens: 6000 * times,
    cache_read_input_tokens: 3000 * times,
    cache_creation_input_tokens: 1000 * times,
    cache_creation: { ephemeral_5m_input_tokens: 1000 * times, ephemeral_1h_input_tokens: 0 },
    output_tokens: 1000 * times,
  };
  const meta = {
    id: 'msg_fixture_' + turn,
    type: 'message',
    role: 'assistant',
    model: message.model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage,
  };
  if (!message.stream) {
    end({ ...meta, content: [block], stop_reason: reason });
    return;
  }
  // The output that the end reports already includes this first token.
  send('message_start', { message: { ...meta, usage: { ...usage, output_tokens: times } } });
  send('content_block_start', {
    index: 0,
    content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' },
  });
  send('content_block_delta', {
    index: 0,
    delta: tool ? { type: 'input_json_delta', partial_json: text } : { type: 'text_delta', text },
  });
  send('content_block_stop', { index: 0 });
  send('message_delta', {
    delta: { stop_reason: reason, stop_sequence: null },
    usage: { output_tokens: usage.output_tokens },
  });
  send('message_stop', {});
  end();
}

// Bedrock transports the same Anthropic events as base64 chunks framed in
// the Amazon EventStream format. These messages never leave the container.
function bedrockFrame(event) {
  const header = (name, value) =>
    Buffer.concat([
      Buffer.from([name.length]),
      Buffer.from(name),
      Buffer.from([7, 0, value.length]),
      Buffer.from(value),
    ]);
  const headers = Buffer.concat([
    header(':event-type', 'chunk'),
    header(':message-type', 'event'),
    header(':content-type', 'application/json'),
  ]);
  const data = Buffer.from(JSON.stringify({ bytes: Buffer.from(JSON.stringify(event)).toString('base64') }));
  const frame = Buffer.alloc(16 + headers.length + data.length);
  frame.writeUInt32BE(frame.length, 0);
  frame.writeUInt32BE(headers.length, 4);
  frame.writeUInt32BE(crc32(frame.subarray(0, 8)), 8);
  headers.copy(frame, 12);
  data.copy(frame, 12 + headers.length);
  frame.writeUInt32BE(crc32(frame.subarray(0, -4)), frame.length - 4);
  return frame;
}

function responses(message, send, end) {
  // Fail the scope review exactly once. This is legal JSON and matches the
  // wire schema, but a change request with no evidence is not actionable.
  const input = JSON.stringify(message.input ?? []).replaceAll('\\"', '"');
  const missingEvidence =
    schema.properties.findings && input.includes('"lens":"scope"') && !input.includes('"repair":');
  const missingSummary =
    schema.properties.signals && input.includes('"lens":"scope"') && !input.includes('"repair":');
  const text = JSON.stringify(
    missingSummary
      ? { summary: '', signals: [] }
      : missingEvidence
        ? { verdict: 'change', summary: '根拠が欠けた試験結果です。', findings: [] }
        : answer(),
  );
  const item = {
    id: 'msg_fixture_' + turn,
    type: 'message',
    role: 'assistant',
    status: 'in_progress',
    content: [],
  };
  const content = { type: 'output_text', text, annotations: [] };
  const finished = { ...item, status: 'completed', content: [content] };
  const response = {
    id: 'resp_fixture_' + turn,
    object: 'response',
    model: message.model,
    status: 'in_progress',
    output: [],
  };
  send('response.created', { response });
  const lookup = discovery && turn === 2 && { server: 'sacty', tool: 'lookup', input: lookupArgs };
  // The guide and the lookup take the first two turns.
  const copy = copies[turn - 3] && { command: copies[turn - 3] };
  const step = work?.step || lookup || copy;
  // Input includes what the cache has served.
  const usage = {
    input_tokens: 10_000,
    input_tokens_details: { cached_tokens: 3000, cache_write_tokens: 0 },
    output_tokens: 1000,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 11_000,
  };
  const editing = edit && !guidePath && !step && turn === 1;
  if ((offers || editing) && turn === 1 && definitions(message).some(({ name }) => programTool.test(name))) {
    // Newer models expose shell tools only through functions.exec.
    const patch =
      editing && `*** Begin Patch\n*** Update File: ${file}\n@@\n-  ${edit.from}\n+  ${edit.to}\n*** End Patch`;
    const input = editing ? `text(await tools.apply_patch(${JSON.stringify(patch)}));` : program;
    // Whether a call has to repeat the namespace is up to the CLI. It refuses the other form.
    const output = [{}, { namespace: 'functions' }].map((space, index) => ({
      id: 'ctc_fixture_' + index,
      type: 'custom_tool_call',
      ...space,
      name: 'exec',
      call_id: 'call_fixture_' + index,
      input,
      status: 'completed',
    }));
    for (const [index, call] of output.entries()) {
      send('response.output_item.added', { output_index: index, item: call });
      send('response.output_item.done', { output_index: index, item: call });
    }
    const report = editing && share(false, true) ? { usage } : {};
    send('response.completed', { response: { ...response, status: 'completed', output, ...report } });
    end();
    return;
  }
  if (((edit || guidePath) && turn === 1) || step) {
    const names = message.tools?.map((v) => v.name) || [];
    const name = names.includes('exec_command')
      ? 'exec_command'
      : names.includes('shell_command')
        ? 'shell_command'
        : 'shell';
    const command = step
      ? step.command
      : guidePath
        ? (needsPatch ? 'tail -n 1 ' : 'cat ') + guidePath
        : "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/stock.mjs\n@@\n-  " +
          edit.from +
          '\n+  ' +
          edit.to +
          '\n*** End Patch\nPATCH';
    const opts =
      name === 'exec_command'
        ? { cmd: command }
        : { command: name === 'shell' ? ['sh', '-c', command] : command };
    const args = JSON.stringify(step?.server ? step.input : opts);
    const call = {
      id: 'fc_fixture_' + turn,
      type: 'function_call',
      ...(step?.server ? { namespace: 'mcp__' + step.server, name: step.tool } : { name }),
      call_id: 'call_fixture_' + turn,
      arguments: '',
      status: 'in_progress',
    };
    const complete = { ...call, arguments: args, status: 'completed' };
    send('response.output_item.added', { output_index: 0, item: call });
    send('response.function_call_arguments.delta', { output_index: 0, item_id: call.id, delta: args });
    send('response.function_call_arguments.done', { output_index: 0, item_id: call.id, arguments: args });
    send('response.output_item.done', { output_index: 0, item: complete });
    const report = share(false, !step && !guidePath) ? { usage } : {};
    send('response.completed', {
      response: { ...response, status: 'completed', output: [complete], ...report },
    });
    end();
    return;
  }
  send('response.output_item.added', { output_index: 0, item });
  send('response.content_part.added', {
    output_index: 0,
    item_id: item.id,
    content_index: 0,
    part: { ...content, text: '' },
  });
  send('response.output_text.delta', { output_index: 0, item_id: item.id, content_index: 0, delta: text });
  send('response.output_text.done', { output_index: 0, item_id: item.id, content_index: 0, text });
  send('response.content_part.done', { output_index: 0, item_id: item.id, content_index: 0, part: content });
  send('response.output_item.done', { output_index: 0, item: finished });
  send('response.completed', { response: { ...response, status: 'completed', output: [finished], usage } });
  end();
}

const server = createServer(async (req, res) => {
  try {
    // The fixture serves Responses over HTTP/SSE only. A transport probe
    // carries no model input and must not consume a synthetic model turn.
    if (req.headers.upgrade) {
      res.writeHead(426, { Connection: 'close' }).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    const path = new URL(req.url, 'http://localhost').pathname;
    const bedrock = path.startsWith('/model/') && path.endsWith('/invoke-with-response-stream');
    if (bedrock) {
      body.stream = true;
      body.model = decodeURIComponent(path.split('/')[2]);
      if (!process.env.CLAUDE_CODE_USE_BEDROCK || body.model !== arg('--model'))
        diagnostic = 'Unexpected Bedrock configuration';
    }
    const fn =
      bedrock || path.endsWith('/messages') ? anthropic : path.endsWith('/responses') ? responses : null;
    if (!fn) {
      res.writeHead(404).end('{}');
      return;
    }
    let seq = 0;
    const send = (type, data) => {
      if (bedrock) {
        if (!res.headersSent)
          res.writeHead(200, {
            'Content-Type': 'application/vnd.amazon.eventstream',
            'x-amzn-bedrock-content-type': 'application/json',
          });
        res.write(bedrockFrame({ type, ...data }));
        return;
      }
      if (!res.headersSent)
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(
        'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data, sequence_number: seq++ }) + '\n\n',
      );
    };
    const end = (data) => {
      if (data) res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(data ? JSON.stringify(data) : '');
    };
    state = stateOf(req.headers, cli);
    const edited = edit !== undefined && readFileSync(file, 'utf8').includes(edit.to);
    const failure = failureOf(state, cli, state === 'searched' ? hasListed(body) : edited);
    if (failure) {
      res.writeHead(failure.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(failure.body));
      return;
    }
    // A CLI that ends meanwhile must not wait for this.
    if (state === 'slow' && turn === 0) await sleep(slowMs, undefined, { ref: false });
    inspectFixture(req.headers, body);
    if (skilled) work = followSkill(body);
    else if (state === 'searched') work = turn === 0 ? { step: listing } : { text: 'Lookup not carried out' };
    turn++;
    if (writing && turn === 1) edit = chooseEdit(body);
    fn(body, send, end);
  } catch {
    res.writeHead(400).end('{}');
  }
});
server.listen(port, '127.0.0.1', () => {
  const loopback = 'http://127.0.0.1:' + server.address().port;
  const args = process.argv.slice(2);
  if (offline) {
    const i = args.findIndex((v) => v.includes('/usr/local/bin/sacty-runtime') && v.includes('"candidates"'));
    if (i < 0) throw Error('No optional lookup to disconnect');
    args[i] = args[i].replace('/usr/local/bin/sacty-runtime', '/missing-sacty-runtime');
  }
  if (loose) {
    for (let i = args.length - 1; i > 0; i--)
      if (args[i - 1] === '-c' && /^(?:features\.(?!apps|plugins)|agents\.)/.test(args[i]))
        args.splice(i - 1, 2);
    // An app would need an account and a network, so a second server stands for it.
    const setting = args.find((v) => v.startsWith('mcp_servers.sacty='));
    if (!setting) throw Error('No lookup to repeat');
    args.splice(1, 0, '-c', setting.replace('sacty=', 'other='));
  }
  const bedrock = process.env.AWS_BEARER_TOKEN_BEDROCK;
  if (bedrock && process.env.AWS_REGION !== 'us-east-2') diagnostic = 'Unexpected Bedrock region';
  if (cli === 'codex' && process.env.CODEX_API_KEY)
    args.splice(1, 0, '-c', 'openai_base_url="' + loopback + '/v1"');
  if (cli === 'codex' && bedrock) {
    const i = args.findIndex((v) => v.startsWith('model_providers.sacty='));
    if (i < 0) throw new Error('Missing Bedrock configuration');
    const base =
      /https:\/\/bedrock-(?:runtime\.us-east-2\.amazonaws\.com\/openai|mantle\.us-east-2\.api\.aws(?:\/openai)?)\/v1"/;
    args[i] = args[i].replace(base, loopback + '/v1"');
  }
  const child = spawn('/usr/local/bin/' + cli, args, {
    stdio: 'inherit',
    env: {
      ...process.env,
      [bedrock ? 'ANTHROPIC_BEDROCK_BASE_URL' : 'ANTHROPIC_BASE_URL']: loopback,
      // Stands for every setting of the CLI. A helper of a skill reports it if it arrives there.
      HARMLESS_TEST_VALUE: 'synthetic',
    },
  });
  child.on('exit', (code) => {
    server.closeAllConnections();
    server.close();
    process.exitCode = code ?? 1;
  });
});
