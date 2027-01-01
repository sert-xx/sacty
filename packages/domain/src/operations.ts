import type { Invocation, Baseline } from '@sacty/contracts/operations';
import type { PageReceipt } from '@sacty/contracts/task';
import type { Page } from '@sacty/contracts/policy';
import { validatePage } from './policy/consultation.js';
import { namePattern, type Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import { sameRepository } from '@sacty/contracts/git-url';
import type {
  Location,
  OperationChoice,
  OperationDecision,
  OperationRequest,
  Reading,
} from '@sacty/contracts/operations';
import type { Task } from '@sacty/contracts/task';
import { exact, oneOf, text } from './job/shape.js';
import { integer, lookup } from './policy/shape.js';
import { short } from './policy/text.js';
import { gitFeatures, pageTargets } from './project/features.js';

export const isHash = (value: unknown): value is string => text(value) && /^[0-9a-f]{64}$/.test(value);
export const isName = (value: unknown): value is string => text(value) && namePattern.test(value);
export const isLine = (value: unknown): value is string =>
  text(value) && short(value, 500) && value.trim() === value;
/** A blank field is a valid starting point but never a command to clear a value. */
export const readableValue = (value: unknown): value is string => value === '' || isLine(value);
export const isReading = exact<Reading>({ value: readableValue, version: text }, {});
const receipt = exact<PageReceipt>(
  { id: text, version: text, url: text, edition: text, text_hash: isHash, body_hash: isHash },
  {},
);
function document(value: unknown): value is Page {
  try {
    validatePage(value);
    return true;
  } catch {
    return false;
  }
}
const baseline = exact<Baseline>({ previous: receipt, original: document }, {});
const invocation = exact<Invocation>(
  {
    connection: isName,
    route: oneOf('disabled', 'standard', 'external'),
    destination: isHash,
    key: isHash,
    action: oneOf('inspect', 'replace', 'reconcile'),
    until: integer,
  },
  { page: baseline, before: isReading, value: isLine },
);
export function isInvocation(value: unknown): value is Invocation {
  return (
    invocation(value) &&
    (value.action === 'inspect'
      ? value.value === undefined && value.before === undefined
      : !!value.before && !!value.value)
  );
}
const request = exact<OperationRequest>(
  { connection: isName, binding: isHash, instruction: text, intent: oneOf('inspect', 'replace', 'suggest') },
  { value: isLine, previous: isName },
);
export function isOperationRequest(input: unknown): input is OperationRequest {
  return (
    request(input) &&
    input.instruction.trim() !== '' &&
    input.instruction.length <= 4000 &&
    !input.instruction.includes('\0') &&
    !/\p{Bidi_Control}/u.test(input.instruction) &&
    (input.intent === 'replace' || input.value === undefined)
  );
}
export const isOperationDecision = (input: unknown): input is OperationDecision =>
  exact({ revision: integer, action: oneOf('abandon'), attempt: isHash, verified: oneOf(true) }, {})(input) ||
  exact({ revision: integer, action: oneOf('replace'), value: isLine }, {})(input) ||
  exact({ revision: integer, action: oneOf('retry', 'reconcile', 'cancel') }, {})(input);
export function allowedValue(choice: Pick<OperationChoice, 'values'>, value: unknown): value is string {
  return isLine(value) && (!choice.values || choice.values.includes(value));
}

/** A registration tied to a Git project cannot be reassigned by reusing the same short name. */
export function locate(config: Config, connection: string, task?: Task): Location | undefined {
  const registration = lookup(config.operations ?? {}, connection);
  if (!registration) return;
  const { project, project_url, resource, adapter } = registration;
  const backend = lookup(config.backends ?? {}, registration.backend);
  if (!backend || backend.kind === 'http' || Object.hasOwn(config.registration_faults ?? {}, project)) return;
  const url = lookup(config.registrations ?? {}, project);
  const direct = lookup(config.projects, project);
  if (url ? !project_url || direct || !sameRepository(url, project_url) : !direct || project_url !== undefined)
    return;
  if (direct && direct.source !== 'notes') return;
  if (
    task &&
    (task.input.project !== project ||
      task.input.backend !== registration.backend ||
      (url && !sameRepository(task.definition?.url ?? '', url)))
  )
    return;
  if (adapter === 'json-field') return { backend, registration };
  const pages = task
    ? pageTargets(config, task)
    : url
      ? gitFeatures(config, project, url)?.pages
      : direct?.pages;
  const page = lookup(pages ?? {}, resource);
  if (page?.provider !== 'confluence') return;
  return { backend, registration, page };
}

export function choiceOf(connection: string, location: Location): OperationChoice {
  const { project, label, effect, adapter, values } = location.registration;
  return {
    connection,
    project,
    label,
    effect,
    adapter,
    ...(values && { values }),
    binding: digest([connection, location]),
  };
}

export function fieldDestination(resource: string, field: string) {
  return digest(['json-field', resource, field]);
}

/** A quoted literal is interpretable as an immediate update only through this narrow, explicit form.
 * Free prose, alternatives, quoted source material and all AI guesses remain suggestions. */
export function directed(instruction: string, proposed: string): boolean {
  const value = instruction.trim();
  return [
    `「${proposed}」に変更`,
    `「${proposed}」に変更してください`,
    `「${proposed}」に更新してください`,
    `Set to "${proposed}"`,
    `Replace with "${proposed}"`,
  ].includes(value.replace(/[.。]$/u, ''));
}
