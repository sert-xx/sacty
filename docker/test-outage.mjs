// Test-only. How test-provider.mjs treats a synthetic key. The value of the key
// decides, because the balance and the permission of a real key also belong to
// the key. So neither the product nor a request needs a marker for a failure.

/** Works for both CLIs. Any other key belongs to one of them. */
export const commonKey = 'synthetic-api-key-not-valid';

/**
 * ok      answers
 * spent   has no balance from the first request on
 * midway  loses its balance once the CLI has edited the file
 * searched  only for Codex: loses its balance once the lookup has answered
 * slow    answers, but the first reply takes a while
 * each    answers, and every reply reports a usage instead of only the last one
 */
const form = /^synthetic-(claude|codex)-(ok|spent|midway|searched|slow|each)$/;

/** Reads the key that has arrived. An unknown one is refused, and so is the key of the other CLI. */
export function stateOf(headers, cli) {
  const key = headers['x-api-key'] || headers.authorization?.replace(/^Bearer /, '');
  if (key === commonKey) return 'ok';
  const [, owner, state] = form.exec(key) ?? [];
  return owner === cli ? state : 'refused';
}

// The texts are synthetic. Only the CLI turns them into something that the product reads.
const failures = {
  claude: {
    exhausted: anthropic(
      400,
      'invalid_request_error',
      'Your credit balance is too low to access the Anthropic API.',
    ),
    refused: anthropic(403, 'permission_error', 'Your API key has no permission for this resource.'),
  },
  codex: {
    exhausted: openai(429, 'insufficient_quota', 'You exceeded your current quota.'),
    refused: openai(403, 'invalid_request_error', 'You have insufficient permissions for this operation.'),
  },
};

function anthropic(status, type, text) {
  return { status, body: { type: 'error', error: { type, message: `${text} (synthetic)` } } };
}

function openai(status, type, text) {
  const code = type === 'insufficient_quota' ? type : null;
  return { status, body: { error: { message: `${text} (synthetic)`, type, param: null, code } } };
}

/**
 * The status and the body of a failure, or undefined if the provider answers.
 * `reached` tells that the CLI has done what the state waits for.
 */
export function failureOf(state, cli, reached) {
  if (state === 'refused') return failures[cli].refused;
  const waiting = state === 'midway' || state === 'searched';
  return state === 'spent' || (waiting && reached) ? failures[cli].exhausted : undefined;
}
