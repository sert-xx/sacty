import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { root } from './bundle.js';
import { collectNotices, noticesFile, writeWebNotices } from './notices.js';

const [mode, directory] = process.argv.slice(2);
if (mode === 'web') {
  await writeWebNotices(root);
} else if (mode === 'collect' && directory) {
  await writeFile(path.join(directory, noticesFile), await collectNotices(directory));
} else {
  throw new Error('web か、collect と配布物のディレクトリを指定してください');
}
