'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { say } from '@/lib/locale';
import { StartOperation } from '../operations/start';
import { StartReview } from '../reviews/start';
import { StartBundle } from '../bundles/create';
import { Automation } from '../automation';
import { NewTask, type NewTaskProps } from './index';

export function RequestEntry(props: NewTaskProps) {
  const [mode, setMode] = useState<'request' | 'bundle' | 'review' | 'jira' | 'rules' | 'operation'>('request');
  if (props.initialRefs.length || props.initialMode) return <NewTask {...props} />;
  const options = {
    request: say('新しい依頼', 'New request'),
    bundle: say('複数リポジトリ', 'Multiple repositories'),
    review: say('PR レビュー', 'Review a PR'),
    jira: 'Jira',
    operation: say('外部作業', 'External action'),
    rules: say('自動受付・予定', 'Intake & schedules'),
  };
  return (
    <>
      <div
        className="mb-4 flex w-fit max-w-full flex-wrap gap-1 rounded-lg bg-muted p-1"
        role="group"
        aria-label={say('依頼の入口', 'Request type')}
      >
        {(['request', 'bundle', 'review', 'jira', 'operation', 'rules'] as const).map((key) => (
          <Button
            key={key}
            type="button"
            size="sm"
            aria-pressed={mode === key}
            variant={mode === key ? 'default' : 'ghost'}
            onClick={() => setMode(key)}
          >
            {options[key]}
          </Button>
        ))}
      </div>
      {mode === 'request' ? (
        <NewTask {...props} />
      ) : mode === 'bundle' ? (
        <StartBundle {...props} />
      ) : mode === 'operation' ? (
        <StartOperation {...props} />
      ) : mode === 'review' ? (
        <StartReview {...props} />
      ) : (
        <Automation key={mode} {...props} mode={mode} />
      )}
    </>
  );
}
