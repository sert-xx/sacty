import { findViolations } from './boundaries.js';
import { root } from './bundle.js';

const violations = await findViolations(root);
for (const violation of violations) console.error(violation);
if (violations.length > 0) process.exitCode = 1;
