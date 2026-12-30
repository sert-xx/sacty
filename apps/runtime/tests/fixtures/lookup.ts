import { serveSources } from '../../src/sources.js';

const [mode = '', index = ''] = process.argv.slice(2);
await serveSources(mode, index);
