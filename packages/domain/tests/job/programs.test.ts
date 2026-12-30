import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { File } from '@sacty/contracts/worktree';

import { programs } from '../../src/job/programs.js';

const file = (content: string, executable?: boolean): File => ({
  data: Buffer.from(content, 'latin1').toString('base64'),
  ...(executable !== undefined && { executable }),
});

test('only an executable file that starts without a shell is a program', () => {
  const pack = {
    'skills/stock/scripts/count.sh': file('#!/bin/sh\n', true),
    'skills/stock/bin/audit': file('\x7fELF\x02\x01', true),
    'skills/stock/scripts/audit.mjs': file('export {};\n', true),
    'skills/stock/scripts/late.sh': file('\n#!/bin/sh\n', true),
    'skills/stock/empty': file('', true),
    'skills/stock/scripts/read.sh': file('#!/bin/sh\n'),
    'skills/stock/scripts/off.sh': file('#!/bin/sh\n', false),
  };
  assert.deepEqual(programs(pack), ['skills/stock/bin/audit', 'skills/stock/scripts/count.sh']);
  assert.deepEqual(programs({}), []);
});
