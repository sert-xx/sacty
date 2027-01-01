import type { Task } from '@sacty/contracts/task';
import type { Dependencies } from '../service.js';
import { book } from './registry.js';

/** A source edit is an observation. Reading it never changes an approved input or consumes a task revision. */
export async function observe(deps: Dependencies, task: Task, title: string, request: string): Promise<void> {
  const current = await book(deps).read('drift', task.id);
  const past = current?.body.change;
  if ((past?.title ?? task.input.title) === title && (past?.request ?? task.input.request) === request) return;
  const matches = task.input.title === title && task.input.request === request;
  const change = matches ? undefined : { title, request, at: deps.now() };
  await book(deps).commit([{ kind: 'drift', id: task.id, revision: current?.revision ?? 0, body: { change } }]);
}
