import { auditing } from './audit/service.js';
import { staffing } from './decisions/staffing.js';
import { bundles } from './bundles/approval.js';
import { createAutomation } from './automation/service.js';
import { reviewIntake } from './reviews/intake.js';
import { reviewPosting } from './reviews/post.js';
import { repairs } from './reviews/repair.js';
import { operations } from './operations/service.js';
import { createDecisions } from './decisions.js';
import { createEngine } from './engine.js';
import { createGuidance } from './guidance.js';
import { createIntake } from './intake.js';
import { createDevelopment } from './intake/development.js';
import { createPagePublishing } from './pages.js';
import type { Ports } from './ports.js';
import { createProjectEditing } from './project-editing.js';
import { createRecords } from './records.js';
import type { ConsoleService, Dependencies } from './service.js';
import { openTasks } from './tasks.js';

/** Creates everything that the command line and the HTTP API can do from the same parts. */
export function createService(ports: Ports): ConsoleService {
  const deps: Dependencies = { ...ports, tasks: openTasks(ports.store) };
  const automation = createAutomation(deps);
  const { develop, confirmDevelopment } = createDevelopment(deps);
  return {
    develop,
    ...bundles(deps),
    ...staffing(deps),
    ...auditing(deps),
    ...operations(deps),
    ...reviewIntake(deps),
    ...reviewPosting(deps),
    ...repairs(deps),
    ...createIntake(deps),
    ...createDecisions({ ...deps, confirmDevelopment }),
    ...createRecords(deps),
    ...createGuidance(deps),
    ...createProjectEditing(deps),
    ...createPagePublishing(deps),
    ...automation.service,
    ...createEngine(deps, automation.check, { ...deps, tasks: openTasks(ports.store, true) }),
  };
}
