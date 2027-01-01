import { digest } from '@sacty/contracts/digest';
import type { ExternalOperations } from '@sacty/contracts/operations';
import { validateNewInput } from '@sacty/domain/input';
import {
  allowedValue,
  choiceOf,
  isOperationDecision,
  isOperationRequest,
  locate,
} from '@sacty/domain/operations';
import { ApplicationError, checkInput } from '../errors.js';
import { checkKey } from '../intake.js';
import { openRequest } from '../intake/open.js';
import { prepareTask } from '../intake/prepare.js';
import type { Dependencies } from '../service.js';
import { manualKey } from '../tasks.js';

export function operations(deps: Dependencies): ExternalOperations {
  const { tasks } = deps;
  return {
    async operations(signal) {
      const { config } = await deps.settings(signal);
      if (!deps.operate) return [];
      return Object.keys(config.operations ?? {}).flatMap((name) => {
        const location = locate(config, name);
        return location ? [choiceOf(name, location)] : [];
      });
    },
    async startOperation(request, key, by, signal) {
      checkKey(key);
      if (!isOperationRequest(request)) throw new ApplicationError('invalid');
      const identity = { key: manualKey(by, key), input_hash: digest({ operation: request }) };
      const known = await tasks.find(identity.key);
      if (known) {
        if (known.input_hash !== identity.input_hash) throw new ApplicationError('conflict');
        return known.task;
      }
      const settings = await deps.settings(signal);
      const { config } = settings;
      const { connection, instruction, intent, previous, value } = request;
      const location = locate(config, connection);
      if (!location || !deps.operate) throw new ApplicationError('scope', 'この接続を利用できません');
      const choice = choiceOf(connection, location);
      if (choice.binding !== request.binding)
        throw new ApplicationError('conflict', '対象と操作の内容をもう一度確認してください');
      if (value !== undefined && !allowedValue(choice, value))
        throw new ApplicationError('invalid', '登録された変更値から選んでください');
      if (previous) {
        const { task } = await tasks.get(previous);
        if (task.state !== 'delivered' || task.operation?.choice.binding !== choice.binding)
          throw new ApplicationError('scope', '同じ接続と対象の完了済み依頼を指定してください');
      }
      const input = checkInput(() =>
        validateNewInput({
          project: choice.project,
          backend: location.registration.backend,
          title: choice.label,
          request: instruction,
          mode: 'research',
        }),
      );
      const opened = await openRequest(deps, config, input, signal);
      if (opened.place.project.source !== 'notes')
        throw new ApplicationError('scope', 'リポジトリを使わないプロジェクトで依頼してください');
      const { task, change } = await prepareTask(deps, settings, { ...opened, creator: by }, signal);
      if (
        !task.notes_only ||
        task.stage !== 'respond' ||
        !locate(config, connection, { ...task, created: 0, revision: 0, updated: 0 })
      )
        throw new ApplicationError('scope', '接続とプロジェクトの利用範囲を確認してください');
      task.operation = {
        choice,
        step: 'inspect',
        intent,
        ...(previous && { previous }),
        ...(value && { requested: value }),
      };
      change.event = { kind: 'operation_created', detail: choice.label + ' (' + connection + ')' };
      signal?.throwIfAborted();
      return (await tasks.create(identity, task, change)).task;
    },
    async decideOperation(id, decision, by, signal) {
      if (!isOperationDecision(decision)) throw new ApplicationError('invalid');
      const stored = await tasks.get(id);
      const next = structuredClone(stored.task);
      if (next.revision !== decision.revision) throw new ApplicationError('conflict');
      const op = next.operation;
      const { action } = decision;
      if (!op || next.active || next.after) throw new ApplicationError('action');
      const mayCancel =
        action === 'cancel' &&
        !op.attempt &&
        next.state === 'queued' &&
        (op.step === 'inspect' || op.step === 'prepare');
      if (next.state !== 'blocked' && !mayCancel) throw new ApplicationError('action');
      if (action === 'abandon') {
        const attempt = op.attempt;
        if (
          op.step !== 'pending' ||
          !attempt ||
          attempt.key !== decision.attempt ||
          deps.now() < attempt.until + 600000
        )
          throw new ApplicationError('action', '送信期限の10分後に対象を確認してください');
        const page = await deps.store.page(attempt.destination);
        if (
          !page ||
          page.body.pending !== attempt.key ||
          page.body.project !== next.input.project ||
          page.body.origin !== next.definition?.url
        )
          throw new ApplicationError('conflict');
        const body = { ...page.body };
        delete body.pending;
        next.state = 'canceled';
        delete next.problem;
        op.unresolved = true;
        op.step = 'done';
        const detail = '外部の状況を人が確認し、反映不明のまま終了しました。再送していません';
        op.notice = detail;
        delete op.noticeCode;
        signal?.throwIfAborted();
        return (
          await tasks.save(stored, next, {
            by,
            page: { ...page, body },
            event: { kind: 'operation_abandoned', detail },
          })
        ).task;
      }
      next.state = 'queued';
      delete next.problem;
      delete op.notice;
      delete op.noticeCode;
      let detail: string;
      if (action === 'reconcile' && op.step === 'pending') {
        detail = '送信せず、反映済みか確認します';
      } else if (
        action === 'cancel' &&
        !op.attempt &&
        (mayCancel || op.step === 'retry' || op.step === 'question')
      ) {
        next.state = 'canceled';
        detail = 'この依頼の外部操作を取りやめました';
      } else if (action === 'replace' && op.step === 'question' && op.intent === 'replace' && op.before) {
        if (!allowedValue(op.choice, decision.value)) throw new ApplicationError('invalid');
        op.requested = decision.value;
        op.proposed = decision.value;
        op.step = 'prepare';
        delete op.stale;
        detail = '確認済みの版に対する変更内容を指定しました';
      } else if (action === 'retry' && op.step === 'retry' && !op.attempt) {
        op.step = 'inspect';
        detail = '最新の版を読み直して操作をやり直します';
      } else throw new ApplicationError('action');
      signal?.throwIfAborted();
      return (await tasks.save(stored, next, { by, event: { kind: 'operation_' + action, detail } })).task;
    },
  };
}
