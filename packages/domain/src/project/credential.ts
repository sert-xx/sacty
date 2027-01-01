// Every pattern starts at a fixed text or at the start of a line, so that a long
// text without a match does not take long either.
const credentials: readonly RegExp[] = [
  // HTTPS needs no user for Git. Elsewhere, a user alone is no secret.
  /https?:\/\/[^\s/?#'"]*@/i,
  /:\/\/[^\s/?#:@'"]*:[^\s/?#@'"]+@/,
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/,
  /\b(?:gh[oprsu]_|github_pat_|glpat-|xox[a-z]-|sk-)[\w-]{16,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  // A field with such a name. One that only opens a section has no value on its line.
  /^[ \t]*(?:- +)?(?:\{[ \t]*)?['"]?[\w.-]*(?:token|password|passwd|secret|api[_-]?key)s?['"]?[ \t]*:[ \t]*[^\s#{[&|>]/im,
];

/**
 * Whether a text from Git seems to hold a credential. A definition has no place
 * for one, but a person can have written it there by mistake. It only finds the
 * usual forms, so it is a reason to hide a text and never a proof that it is safe.
 */
export function holdsCredential(text: string): boolean {
  return credentials.some((pattern) => pattern.test(text));
}
