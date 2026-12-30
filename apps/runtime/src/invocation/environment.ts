/** Passes on nothing but the search path, so that no setting or secret of this process leaks. */
export function baseEnv(home: string, tmp: string): NodeJS.ProcessEnv {
  const { PATH } = process.env;
  return {
    ...(PATH !== undefined && { PATH }),
    HOME: home,
    TMPDIR: tmp,
    LANG: 'C.UTF-8',
    CI: '1',
    NO_COLOR: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
}
