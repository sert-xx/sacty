// Writes app.ts and its dependencies to one file, so that the container needs
// neither the repository nor its packages.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { bundle } from '../../node/bundle.js';

const target = process.argv[2];
if (!target) throw new Error('出力先を指定してください');
await writeFile(target, await bundle(path.join(import.meta.dirname, 'app.ts')));
