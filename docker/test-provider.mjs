#!/usr/bin/env node
// Test-only loopback provider. Runs the real CLI against synthetic responses,
// inside a container started with --network none. No production key is needed.
import { createServer } from 'node:http';
import { crc32 } from 'node:zlib';
import { spawn } from 'node:child_process';
import { basename, resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { followSkill } from './test-skill.mjs';

const cli = basename(process.argv[1]);
const port = 45819;
const file = 'src/stock.mjs';
const original = 'return current - count;';
const fixed = 'return Math.max(0, current - count);';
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
const discovery = !offline && existsSync('lookup.ts') && existsSync('sample.txt');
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
// Only the synthetic sample file enables request inspection. Never log a
// header, prompt, tool result or credential, including on a test failure.
function inspectFixture(headers, body) {
  if (!existsSync('sample.txt')) return;
  const key = 'synthetic-api-key-not-valid';
  const usesKey = cli === 'claude' && process.env.ANTHROPIC_API_KEY;
  if (usesKey ? headers['x-api-key'] !== key : headers.authorization !== 'Bearer ' + key)
    diagnostic = 'Unexpected authentication header';
  const data = JSON.stringify(body);
  if (!data.includes('SACTY_EXPECTED_RULE')) diagnostic = 'Selected rule not received';
  if (data.includes('SACTY_HIDDEN_PROJECT_INSTRUCTION')) diagnostic = 'Implicit project instructions';
  if (data.includes(key)) diagnostic = 'Credential in model payload';
  if (discovery) {
    const proof = data.includes('SACTY_DISCOVERY_PROOF');
    if (turn < 2 && proof) diagnostic = 'Source exposed before lookup';
    if (turn >= 2 && (!proof || !data.includes('Stage-start snapshot')))
      diagnostic = 'Missing candidate response';
  }
  const tools = body.tools || [];
  if (
    tools.some(
      ({ name, type }) =>
        /^(multi_agent|spawn_agent|Agent$|Task$|create_goal|update_goal)/.test(name) || type === 'web_search',
    )
  )
    diagnostic = 'Unrequested orchestration tools available';
  if (needsPatch || process.env.ANTHROPIC_API_KEY || process.env.CODEX_API_KEY) {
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
  if (schema.properties.dependency)
    return { summary: diagnostic || 'ローカルの応答を確認しました。', dependency: '', question: '' };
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
  if (writing && turn === 1) return call('Read', { file_path: resolve(file) });
  if (writing && turn === 2)
    return call('Edit', { file_path: resolve(file), old_string: original, new_string: fixed });
  if (names.includes('StructuredOutput')) return call('StructuredOutput', answer());
  return { type: 'text', text: JSON.stringify(answer()) };
}

function anthropic(message, send, end) {
  const block = claudeBlock(message);
  const tool = block.type === 'tool_use';
  const text = tool ? JSON.stringify(block.input) : block.text;
  const reason = tool ? 'tool_use' : 'end_turn';
  const meta = {
    id: 'msg_fixture_' + turn,
    type: 'message',
    role: 'assistant',
    model: message.model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 8, output_tokens: 2 },
  };
  if (!message.stream) {
    end({ ...meta, content: [block], stop_reason: reason });
    return;
  }
  send('message_start', { message: meta });
  send('content_block_start', {
    index: 0,
    content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' },
  });
  send('content_block_delta', {
    index: 0,
    delta: tool ? { type: 'input_json_delta', partial_json: text } : { type: 'text_delta', text },
  });
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 15 } });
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
  if (((writing || guidePath) && turn === 1) || step) {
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
          original +
          '\n+  ' +
          fixed +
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
    send('response.completed', { response: { ...response, status: 'completed', output: [complete] } });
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
  send('response.completed', {
    response: {
      ...response,
      status: 'completed',
      output: [finished],
      usage: { input_tokens: 8, output_tokens: 15, total_tokens: 23 },
    },
  });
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
    inspectFixture(req.headers, body);
    if (skilled) work = followSkill(body);
    turn++;
    fn(body, send, end);
  } catch {
    res.writeHead(400).end('{}');
  }
});
server.listen(port, '127.0.0.1', () => {
  const loopback = 'http://127.0.0.1:' + port;
  const args = process.argv.slice(2);
  if (offline) {
    const i = args.findIndex((v) => v.includes('/usr/local/bin/sacty-runtime') && v.includes('"candidates"'));
    if (i < 0) throw Error('No optional lookup to disconnect');
    args[i] = args[i].replace('/usr/local/bin/sacty-runtime', '/missing-sacty-runtime');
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
