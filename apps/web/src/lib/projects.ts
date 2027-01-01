import { say } from './locale';
import { lookup } from './lookup';
import type { Catalog, RegisteredProject } from './types';

type Registrations = Pick<Catalog, 'registered'>;
type Projects = Registrations & { projects: Readonly<Record<string, unknown>> };

/** Git の URL で登録したプロジェクト。設定に直接書いたプロジェクトなら undefined。 */
export function registration({ registered }: Registrations, name: string): RegisteredProject | undefined {
  return lookup(registered ?? {}, name);
}

/** 設定に直接書いたものを先に、Git で登録したものを後に並べる。 */
export function projectNames({ projects, registered }: Projects): string[] {
  return [...Object.keys(projects).sort(), ...Object.keys(registered ?? {}).sort()];
}

/**
 * 選ぶ前に使うプロジェクト。Git で登録したものは、選ぶと Git を読むので、選ばれるまで決めない。
 */
export function initialProject({ projects }: Projects): string {
  return Object.keys(projects).sort()[0] ?? '';
}

/** 表示名は重なることがあるため、最後に確かめた表示名に登録名を添える。 */
export function projectLabel(catalog: Registrations, name: string): string {
  const entry = registration(catalog, name);
  const title = entry?.checked?.title;
  const label = title && title !== name ? say(`${title}（${name}）`, `${title} (${name})`) : name;
  return entry?.fault ? `${label} · ${say('今は使えません', 'currently unavailable')}` : label;
}
