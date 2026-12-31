# Runs inside an image after check.sh and in the same way. Prints one line of JSON
# about what the image really contains. Arguments: the name in scripts/images.sh,
# the reference that was given for the image, its ID, and the SHA-256 of the
# program that is distributed along with it.
set -eu
exec node --input-type=module - "$@" <<'JS'
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [name, image, id, distributed] = process.argv.slice(-4);
const program = readFileSync('/usr/local/lib/sacty/runtime.mjs');
const runtime = createHash('sha256').update(program).digest('hex');
if (runtime !== distributed) {
  console.error(`${image} の Runtime が手元の bin/sacty-runtime と違います。版をそろえて構築し直すか、同じ版のイメージを使ってください。`);
  process.exit(1);
}

const make = ['make', '--version'];
const native = { make, 'g++': ['g++', '--version'] };
const languages = {
  base: {},
  nodejs: native,
  // Playwright only accepts its own build of Chromium, so its version covers both.
  'nodejs-playwright': { ...native, playwright: ['sacty-playwright', 'playwright', '--version'] },
  java: { java: ['java', '--version'], maven: ['mvn', '--version'] },
  go: { go: ['go', 'version'], make, gcc: ['gcc', '--version'] },
  python: { python: ['python3', '--version'], pip: ['pip', '--version'] },
};
const commands = {
  node: ['node', '--version'],
  npm: ['npm', '--version'],
  git: ['git', '--version'],
  gh: ['gh', '--version'],
  rg: ['rg', '--version'],
  tini: ['/usr/bin/tini', '--version'],
  codex: ['codex', '--version'],
  claude: ['claude', '--version'],
  ...languages[name],
};

// The first line as it is. Licenses and details of the build follow on others.
function version([command, ...args]) {
  const output = execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const [line] = output.trim().split('\n');
  if (!line) throw new Error(`${command} does not report a version`);
  return line;
}

const cpu = process.arch === 'x64' ? 'amd64' : process.arch;
const tools = Object.fromEntries(Object.entries(commands).map(([tool, command]) => [tool, version(command)]));
console.log(
  JSON.stringify({ name: `sacty-${name}`, image, id, platform: `linux/${cpu}`, runtime_sha256: runtime, tools }),
);
JS
