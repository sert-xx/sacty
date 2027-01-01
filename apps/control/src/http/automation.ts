import { ApplicationError } from '@sacty/application/errors';
import type { Service } from '@sacty/application/service';
import { action, register, subscription, ticket } from '@sacty/domain/automation/inputs';
import { exact } from '@sacty/domain/job/shape';
import { integer } from '@sacty/domain/policy/shape';
import { readJson } from './request.js';
import { json } from './reply.js';
import type { Routes } from './router.js';

const version = exact<{ revision: number }>({ revision: integer }, {});
const empty = exact<Record<never, never>>({}, {});
export function automationRoutes(service: Service): Routes {
  return {
    'GET /api/inbox': async ({ signal }) => json(200, await service.inbox(signal)),
    'POST /api/intake/preview': async ({ request, signal }) => {
      const spec = await readJson(request, subscription);
      if (spec.kind !== 'schedule')
        throw new ApplicationError('scope', '外部からの受付のプレビューには管理用の接続が必要です');
      return json(200, await service.previewSubscription(spec, signal));
    },
    'POST /api/admin/intake/preview': async ({ request, signal }) =>
      json(200, await service.previewSubscription(await readJson(request, subscription), signal)),
    'POST /api/schedules': async ({ request, creator, signal }) => {
      const data = await readJson(request, register);
      if (data.subscription.kind !== 'schedule')
        throw new ApplicationError('scope', '外部からの受付には管理用の登録が必要です');
      return json(200, await service.subscribe(data, creator, signal));
    },
    'POST /api/admin/intake': async ({ request, creator, signal }) =>
      json(200, await service.subscribe(await readJson(request, register), creator, signal)),
    'POST /api/intake/action': async ({ request, creator, signal }) =>
      json(200, await service.changeRule(await readJson(request, action), creator, signal, 'schedule')),
    'POST /api/admin/intake/action': async ({ request, creator, signal }) =>
      json(200, await service.changeRule(await readJson(request, action), creator, signal)),
    'POST /api/intake/poll': async ({ request, signal }) => {
      await readJson(request, empty);
      return json(200, await service.poll(signal));
    },
    'POST /api/jira': async ({ request, creator, signal }) =>
      json(200, await service.importTicket(await readJson(request, ticket), creator, signal)),
    'POST /api/tasks/{}/jira-resend': async ({ request, creator, signal, name }) =>
      json(
        200,
        await service.confirmReport(name, (await readJson(request, version)).revision, creator, signal, true),
      ),
    'POST /api/tasks/{}/jira-report': async ({ request, creator, signal, name }) =>
      json(
        200,
        await service.confirmReport(name, (await readJson(request, version)).revision, creator, signal),
      ),
    'POST /api/tasks/{}/issue-retry': async ({ request, creator, signal, name }) =>
      json(200, await service.retryIssue(name, (await readJson(request, version)).revision, creator, signal)),
  };
}
