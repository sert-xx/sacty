'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { say } from '@/lib/locale';
import { StartOperation } from '../operations/start';
import { Automation } from '../automation';
import type { NewTaskProps } from './index';

/** Keep the draft mounted while the user manages recurring rules or an operator-defined action. */
export function IntakeTools(props: NewTaskProps) {
  const [open, setOpen] = useState<'rules' | 'operations'>();
  const close = () => setOpen(undefined);
  const label = say('自動受付の管理', 'Manage intake');
  const other = say('登録済みの操作', 'Registered actions');
  const select = (id: string) => {
    close();
    props.onCreated(id);
  };
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="button" variant="outline" onClick={() => setOpen('rules')}>
          {label}
        </Button>
        {props.catalog.has_operations && (
          <Button size="sm" type="button" variant="outline" onClick={() => setOpen('operations')}>
            {other}
          </Button>
        )}
      </div>
      <Dialog
        open={!!open}
        onOpenChange={(v) => {
          if (!v) close();
        }}
      >
        <DialogContent className="sm:max-w-4xl" onSubmit={(event) => event.stopPropagation()}>
          <DialogTitle>{open === 'rules' ? label : other}</DialogTitle>
          {open === 'rules' ? (
            <Automation {...props} onCreated={select} onCancel={close} mode="rules" />
          ) : open === 'operations' ? (
            <StartOperation {...props} onCreated={select} onCancel={close} />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
