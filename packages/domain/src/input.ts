/**
 * The input of a person, from the command line or HTTP. Every check returns a
 * copy without surrounding whitespace and without the choices that nobody made.
 * Use the copy, and never the original, for everything that follows.
 */
export { validateAction } from './input/action.js';
export { issueCriteria } from './input/issue.js';
export { type IssueLocation, parseIssueUrl } from './input/issue-url.js';
export { validateProjectEdit } from './input/project-edit.js';
export {
  validateContextEdit,
  validateFeedback,
  validateKnowledgeRequest,
  validateLearnRequest,
  validateLookup,
} from './input/records.js';
export { requestText, validateNewInput } from './input/request.js';
