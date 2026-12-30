#!/usr/bin/env node
// Runs the checked out version on one operation: qty items leave a stock of one.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const { qty } = JSON.parse(readFileSync(0, 'utf8'));
const { remaining } = await import(pathToFileURL(join(process.cwd(), 'src/stock.mjs')).href);
// Leaves the test enough time to stop the command line during a measurement.
await sleep(3_000);
console.log(JSON.stringify({ qty: remaining(1, qty) }));
