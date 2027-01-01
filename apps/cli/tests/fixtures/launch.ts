import { continueAs, type Sibling } from '../../src/launch.js';

const [directory = '', program = 'sacty-manager'] = process.argv.slice(2);
const { signal } = new AbortController();
await continueAs(directory, program as Sibling, ['-config=a b.yaml', 'manager'], signal);
