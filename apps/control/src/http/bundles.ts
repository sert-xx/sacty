import type { Service } from '@sacty/application/service';
import type { BundleRequest } from '@sacty/contracts/bundles';
import { requestShape, approvalShape } from '@sacty/domain/bundles/plan';
import { exact } from '@sacty/domain/job/shape';
import { integer, text } from '@sacty/domain/policy/shape';
import { readJson, requestKey } from './request.js';
import { json } from './reply.js';
import type { Routes } from './router.js';

const retry = exact<{ revision: number; name: string }>({ revision: integer, name: text }, {});
export function bundleRoutes(service: Service): Routes {
  return {
    'POST /api/bundles': async ({ request, creator, signal }) => {
      const key = requestKey(request);
      const input = await readJson(request, requestShape);
      return json(201, await service.startBundle(input as BundleRequest, key, creator, signal));
    },
    'POST /api/tasks/{}/bundle-approve': async ({ request, creator, signal, name }) =>
      json(200, await service.approveBundle(name, await readJson(request, approvalShape), creator, signal)),
    'POST /api/tasks/{}/combination-retry': async ({ request, creator, signal, name }) => {
      const input = await readJson(request, retry);
      return json(200, await service.retryCombination(name, input.revision, input.name, creator, signal));
    },
  };
}
