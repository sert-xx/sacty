import path from 'node:path';
import { externalizeDirectory } from './csp';

await externalizeDirectory(path.resolve(import.meta.dirname, '../out'));
