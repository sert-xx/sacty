import type { Service } from '@sacty/application/service';
import type { ReviewRequest, ReviewSelection } from '@sacty/contracts/reviews';
import { exact, text } from '@sacty/domain/job/shape';
import { integer, list } from '@sacty/domain/policy/shape';
import { json } from './reply.js';
import { queryValue, readJson } from './request.js';
import type { Routes } from './router.js';

const requestReview = exact<ReviewRequest>(
  { project: text, url: text },
  { target: text, backend: text, preview: text },
);
const selection = exact<ReviewSelection>({ revision: integer, selected: list(text) }, { omitted: text });
const version = exact<{ revision: number }>({ revision: integer }, {});
const confirmation = exact<{ revision: number; digest: string }>({ revision: integer, digest: text }, {});
const within = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(180_000)]);

export function reviewRoutes(service: Service): Routes {
  return {
    'GET /api/projects/{}/github': async ({ name, query, signal }) =>
      json(
        200,
        await service.diagnoseRepository(name, queryValue(query, 'target') || undefined, within(signal)),
      ),
    'POST /api/reviews': async ({ request, creator, signal }) =>
      json(200, await service.reviewPull(await readJson(request, requestReview), creator, within(signal))),
    'POST /api/tasks/{}/review-refresh': async ({ request, name, creator, signal }) =>
      json(
        200,
        await service.refreshReview(name, (await readJson(request, version)).revision, creator, within(signal)),
      ),
    'POST /api/tasks/{}/review-post': async ({ request, name, creator, signal }) =>
      json(200, await service.postReview(name, await readJson(request, selection), creator, within(signal))),
    'POST /api/tasks/{}/review-stop': async ({ request, name, creator }) =>
      json(200, await service.stopReviewPost(name, (await readJson(request, version)).revision, creator)),
    'POST /api/tasks/{}/review-reconcile': async ({ request, name, creator, signal }) =>
      json(
        200,
        await service.reconcileReview(
          name,
          (await readJson(request, version)).revision,
          creator,
          within(signal),
        ),
      ),
    'POST /api/tasks/{}/review-repair': async ({ request, name, creator, signal }) =>
      json(200, await service.repairPull(name, await readJson(request, selection), creator, within(signal))),
    'POST /api/tasks/{}/repair-patch': async ({ request, name, creator }) => {
      const { revision, digest } = await readJson(request, confirmation);
      return json(200, await service.collectRepair(name, revision, digest, creator));
    },
    'POST /api/tasks/{}/repair-append': async ({ request, name, creator, signal }) => {
      const { revision, digest } = await readJson(request, confirmation);
      return json(200, await service.appendRepair(name, revision, digest, creator, within(signal)));
    },
  };
}
