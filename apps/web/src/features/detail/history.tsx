'use client';

import { EVENTS, nameOf, TECHNICAL_EVENTS } from './labels';
import { list, stamp } from './model';
import { Code, Fold, Hint, Prose, Section, TextButton, useNavigation } from './parts';
import type { DetailView } from './types';

export function History({ view }: { view: DetailView }) {
  const { openTab } = useNavigation();
  const events = list(view.history);
  const important = events.filter((event) => !TECHNICAL_EVENTS.includes(event.kind)).reverse();
  return (
    <>
      <Section
        title="主な出来事"
        aside={<TextButton onClick={() => openTab('resources')}>関連情報で原文を検索</TextButton>}
      >
        {important.length ? (
          <ol>
            {important.map((event) => (
              <li
                key={event.revision}
                className="grid gap-x-4 gap-y-0.5 border-b border-border py-3 last:border-b-0 sm:grid-cols-[8rem_minmax(0,1fr)]"
              >
                <time
                  dateTime={new Date(event.at).toISOString()}
                  className="text-xs leading-6 text-muted-foreground"
                >
                  {stamp(event.at)}
                </time>
                <div className="min-w-0">
                  <h3 className="text-sm leading-6 font-semibold">{nameOf(EVENTS, event.kind, event.kind)}</h3>
                  {event.detail && <Prose>{event.detail}</Prose>}
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <Hint>表示できる出来事はまだありません。</Hint>
        )}
      </Section>
      <Fold summary={`すべての実行記録 · ${events.length} 件`}>
        <ol className="space-y-1.5">
          {events.map((event) => (
            <li
              key={event.revision}
              className="grid grid-cols-[3rem_minmax(0,1fr)] gap-x-3 text-xs leading-5 sm:grid-cols-[3rem_10rem_minmax(0,1fr)]"
            >
              <Code>r{event.revision}</Code>
              <Code>{event.kind}</Code>
              <span className="col-start-2 [overflow-wrap:anywhere] sm:col-start-3">{event.detail}</span>
            </li>
          ))}
        </ol>
      </Fold>
    </>
  );
}
