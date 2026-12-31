import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { projectLabel } from '@/lib/projects';
import type { Catalog, TaskRow } from '@/lib/types';
import { describeRef } from './draft';
import { Section } from './fields';
import { nameOf, type Sent, sentName, type Unfinished } from './unfinished';

interface OtherDraftsProps {
  catalog: Catalog;
  entries: Unfinished[];
  /** 登録できたか分からない依頼なら、送った内容。 */
  sentOf: (id: number) => Sent | undefined;
  /** 引き継ぐ成果の題名を引くための一覧。まだなければ空。 */
  rows: TaskRow[];
  onResume: (entry: Unfinished) => void;
  onDiscard: (entry: Unfinished) => void;
}

/** 別の依頼として書きかけた入力。今の入力とは混ぜず、選んだときだけ切り替える。 */
export function OtherDrafts({ catalog, entries, sentOf, rows, onResume, onDiscard }: OtherDraftsProps) {
  if (!entries.length) return null;
  // 閉じたままでも、確かめるものがあると分かるようにする。
  const unconfirmed = entries.filter(({ id }) => sentOf(id)).length;
  const note = `${entries.length} 件${unconfirmed ? `（登録できたか未確認 ${unconfirmed} 件）` : ''}`;
  return (
    <div className="min-w-0 border-b border-border">
      <Section title="ほかの書きかけ" note={note}>
        <ul className="min-w-0 space-y-1">
          {entries.map((entry) => {
            const sent = sentOf(entry.id);
            const name = sent ? sentName(sent) : nameOf(entry.draft);
            return (
              <li key={entry.id} className="flex min-w-0 items-center gap-1">
                <Button
                  variant="ghost"
                  className="h-auto min-w-0 flex-1 shrink flex-col items-start gap-0 py-1.5 text-left whitespace-normal"
                  onClick={() => onResume(entry)}
                >
                  <span className="wrap-anywhere">{name}</span>
                  <span className="text-xs font-normal wrap-anywhere text-muted-foreground">
                    {placeOf(catalog, rows, entry)}
                    {sent ? ' · 登録できたか未確認' : ''}
                  </span>
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`書きかけ「${name}」を破棄`}
                  onClick={() => onDiscard(entry)}
                >
                  <X aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-muted-foreground">
          この接続の間だけ残します。再読み込みするか接続を替えると消えます。
        </p>
      </Section>
    </div>
  );
}

function placeOf(catalog: Catalog, rows: TaskRow[], { origin, project }: Unfinished): string {
  const place = project ? projectLabel(catalog, project) : 'プロジェクトは未定';
  return origin.length ? `${place} · ${describeRef(rows, origin[0])} から` : place;
}
