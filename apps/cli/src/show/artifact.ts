import { archiveText } from '@sacty/application/outputs/text';
import type { Artifact } from '@sacty/contracts/task';

const maxCitations = 4;

/**
 * The result itself, in the words of the archived text. An empty field has no
 * line there, which leaves the request and most citations to the artifact command.
 */
export function overviewLines(artifact: Artifact): string[] {
  const { base, content, inspection, title, trial } = artifact;
  const { evidence } = content;
  const text = archiveText({
    ...artifact,
    title: trial === undefined ? '' : title,
    base: inspection === undefined ? '' : base,
    request: '',
    criteria: undefined,
    corrections: undefined,
    from: undefined,
    content: { ...content, evidence: evidence.slice(0, maxCitations) },
  });
  const lines = text.trimEnd().split('\n');
  const left = evidence.length - maxCitations;
  return left > 0 ? [...lines, `残りの根拠 ${left} 件は原文とあわせて確認できます。`] : lines;
}
