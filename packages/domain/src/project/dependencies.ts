import type { Check, Problem } from '@sacty/contracts/job';
import type { Task } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';

/**
 * The exit code that docker/sacty-npm.mjs reserves for a source whose package
 * files differ from those installed in the image. No check has run then.
 */
const wrapper = 'sacty-npm';
const mismatch = 78;

/**
 * Whether the image does not fit the source. This can only stop a task, never
 * pass it. The output of the command is not evidence and is ignored.
 */
export function unprepared(checks: readonly Check[]): boolean {
  return checks.some(
    ({ command, exit }) => exit === mismatch && command.some((argument) => argument.includes(wrapper)),
  );
}

/** An edit cannot repair the image, so the message names the steps that help. */
export function unpreparedProblem({ candidate }: Pick<Task, 'candidate'>): Problem {
  const message = candidate?.paths.some(dependencyFile)
    ? '変更後の package.json か package-lock.json が作業イメージの構築時と違うため、検証していません。候補は残し、自動修正はしません。不要な変更なら、元に戻す修正を依頼してください。必要な変更なら、先に対象ブランチへ反映し、その定義でイメージを作り直して登録してから、新しく依頼してください。'
    : '対象の版の package.json か package-lock.json が作業イメージの構築時と違うため、検証していません。この版の定義でイメージを作り直して登録し、新しく依頼してください。source_paths を指定している場合は、定義ファイルを含めてください。';
  return { code: 'environment', message };
}

/** The part of a change that decides which packages its checks need. */
export function dependencyEdits(delta: Delta): Delta {
  return Object.fromEntries(Object.entries(delta).filter(([name]) => dependencyFile(name)));
}

function dependencyFile(name: string): boolean {
  return name === 'package.json' || name === 'package-lock.json' || name.endsWith('/package.json');
}
