'use client';

import { say } from '@/lib/locale';
import { Costs } from './cost-view';
import { EVENTS, nameOf, TECHNICAL_EVENTS } from './labels';
import { eventText, list, operatorLabel, stamp } from './model';
import { Code, Fold, Hint, Prose, Section, TextButton, useNavigation } from './parts';
import type { DetailView, EventView } from './types';

// 本文に書かれた名前と見分けられるよう、本文には混ぜない。
function Operator({ event }: { event: EventView }) {
  const label = operatorLabel(event);
  return (
    label && (
      <p className="min-w-0 text-xs leading-5 font-medium [overflow-wrap:anywhere] text-foreground">{label}</p>
    )
  );
}

function Occurrence({ event }: { event: EventView }) {
  const { text, report } = eventText(event);
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 className="text-sm leading-6 font-semibold">{nameOf(EVENTS, event.kind, event.kind)}</h3>
        <Operator event={event} />
      </div>
      {text && <Prose>{text}</Prose>}
      {report && (
        <Prose>
          {say(`実装担当の説明「${report}」`, `Explanation from the implementing agent: “${report}”`)}
        </Prose>
      )}
    </div>
  );
}

export function History({ view }: { view: DetailView }) {
  const { openTab } = useNavigation();
  const events = list(view.history);
  const important = events.filter((event) => !TECHNICAL_EVENTS.includes(event.kind)).reverse();
  const routine = events.length - important.length;
  return (
    <>
      <Costs view={view} />
      <Section
        title={say('主な出来事', 'Main events')}
        aside={
          <TextButton onClick={() => openTab('resources')}>
            {say('関連情報で原文を検索', 'Search the original text in Related information')}
          </TextButton>
        }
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
                <Occurrence event={event} />
              </li>
            ))}
          </ol>
        ) : (
          <Hint>{say('表示できる出来事はまだありません。', 'There are no events to show yet.')}</Hint>
        )}
        {routine > 0 && (
          <Hint>
            {say(
              `実行環境の準備や引き継ぎなど、定型の処理 ${routine} 件は省いています。下の「技術情報」で読めます。`,
              `Routine steps, such as preparing and handing over the runtime environment, are not listed here (${routine}). You can read them under “Technical details” below.`,
            )}
          </Hint>
        )}
      </Section>
      <Fold
        summary={say(
          `技術情報 · すべての実行記録 ${events.length} 件`,
          `Technical details · All execution records (${events.length})`,
        )}
      >
        <ol className="space-y-1.5">
          {events.map((event) => (
            <li
              key={event.revision}
              className="grid grid-cols-[3rem_minmax(0,1fr)] gap-x-3 text-xs leading-5 sm:grid-cols-[3rem_10rem_minmax(0,1fr)]"
            >
              <Code>r{event.revision}</Code>
              <Code>{event.kind}</Code>
              <div className="col-start-2 min-w-0 [overflow-wrap:anywhere] sm:col-start-3">
                <Operator event={event} />
                {event.detail}
              </div>
            </li>
          ))}
        </ol>
      </Fold>
    </>
  );
}
