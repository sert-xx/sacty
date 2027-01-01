import { basename, posix } from 'node:path';

import { namePattern } from '@sacty/contracts/config';
import type { Bundle, GitDocument, GitLayer } from '@sacty/contracts/config';

import { contextStages } from '../load/context.js';
import type { Profile } from '../load/context.js';
import { applyDirectory } from './directory.js';
import { applyDocument } from './document.js';
import { decisionProject, validateDocument } from './files.js';
import { locate } from './manifest.js';
import { checkSize, copyDraft, createDraft, setSkill, toMaterial } from './material.js';
import type { Draft } from './material.js';

/**
 * Composes what each stage receives: local layers, then Git, then the local
 * layers of the stage. The documents correspond to the Git layers in order.
 * Decisions are only included for the given project.
 */
export async function composeContext(
  profile: Profile,
  documents: readonly GitDocument[],
  project?: string,
): Promise<Bundle> {
  if (project !== undefined && !namePattern.test(project)) {
    throw new Error('規約の適用先プロジェクトが不正です');
  }
  checkDocuments(profile.git, documents);

  const common = createDraft();
  for (const [index, path] of profile.layers.entries()) {
    await applyDirectory(common, path, `${index + 1}/${basename(path)}`);
  }
  const bundle: Bundle = {};
  for (const stage of contextStages) {
    const draft = copyDraft(common);
    const selected = documents.filter(({ version }) => version.stage === undefined || version.stage === stage);
    for (const document of selected) {
      locate(document.version.name, () => applyDocument(draft, document, stage, profile.allow));
    }
    for (const [index, path] of (profile.stages[stage] ?? []).entries()) {
      await applyDirectory(draft, path, `${stage}/${index + 1}/${basename(path)}`);
    }
    if (project !== undefined) {
      for (const document of selected) {
        if (document.version.decisions) addDecisions(draft, document, project);
      }
      checkSize(draft);
    }
    bundle[stage] = toMaterial(draft);
  }
  return bundle;
}

/** A document must have been read for exactly this layer, or its scope could differ. */
function checkDocuments(layers: readonly GitLayer[], documents: readonly GitDocument[]): void {
  if (documents.length !== layers.length) throw new Error('規約の固定版がすべて揃っていません');
  for (const [index, document] of documents.entries()) {
    const { version } = document;
    const layer = layers[index];
    const sameScope =
      version.stage === layer.stage && (version.decisions ?? false) === (layer.decisions ?? false);
    if (version.name !== layer.name || !sameScope) {
      throw new Error('規約の順序と適用する工程を確認してください');
    }
    validateDocument(document);
  }
}

/** A decision never hides shared material, even if that is not locked. */
function addDecisions(draft: Draft, { version, files }: GitDocument, project: string): void {
  for (const [name, text] of Object.entries(files)) {
    if (decisionProject(name) !== project) continue;
    const key = posix.basename(name, '.md');
    if (draft.knowledge.has(key)) {
      throw new Error(`${project} の決定 ${key} と同じ名前の資料があります。別の名前を使ってください`);
    }
    setSkill(draft.knowledge, key, `${version.name}/${name}`, text.trim());
  }
}
