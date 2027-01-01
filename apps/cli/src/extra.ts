import { reassign } from './extra/staffing.js';
import { auditCommands } from './extra/audit.js';
import { operationCommands } from './extra/operations.js';
import { bundleCommands } from './extra/bundles.js';
import { automationCommands } from './extra/automation.js';
import { reviewCommands } from './extra/reviews.js';
import { HelpRequest } from './extra/arguments.js';
import type { Command, ExtraContext } from './extra/command.js';
import { develop } from './extra/develop.js';
import { decisions } from './extra/decisions.js';
import { contextEdit, knowledge, learn } from './extra/knowledge.js';
import { pagePreview, pagePublish, pageReconcile, pageRelease } from './extra/pages.js';
import { artifact, feedback, recall, sharing } from './extra/records.js';

export type { ExtraContext } from './extra/command.js';

const commands: ReadonlyMap<string, Command> = new Map<string, Command>([
  ['recall', recall],
  ['feedback', feedback],
  ['learn', learn],
  ['develop', develop],
  ...reviewCommands,
  ...automationCommands,
  ...bundleCommands,
  ...operationCommands,
  ...auditCommands,
  ['reassign', reassign],
  ['knowledge', knowledge],
  ['context-edit', contextEdit],
  ['page-preview', pagePreview],
  ['page-publish', pagePublish],
  ['page-reconcile', pageReconcile],
  ['page-release', pageRelease],
  ['sharing', sharing],
  ['artifact', artifact],
  ['decisions', decisions],
]);

/**
 * Runs a command that reads or assesses records, shares results or edits
 * guidance. Returns false, without any effect, if the command is not one of them.
 */
export async function runExtra(cmd: string, args: readonly string[], context: ExtraContext): Promise<boolean> {
  const command = commands.get(cmd);
  if (command === undefined) return false;
  try {
    await command.run(args, context);
  } catch (error) {
    if (!(error instanceof HelpRequest)) throw error;
    context.write(`${command.usage}\n`);
  }
  return true;
}
