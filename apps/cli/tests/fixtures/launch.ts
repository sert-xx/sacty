import { continueAs } from '../../src/launch.js';

const [directory = ''] = process.argv.slice(2);
await continueAs(directory, 'sacty-manager', ['-config=a b.yaml', 'manager'], new AbortController().signal);
