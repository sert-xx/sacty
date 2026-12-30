/** The rules and knowledge of each stage. Reading them from Git is left to the caller. */
export { compareDecisions } from './context/compare.js';
export { composeContext } from './context/compose.js';
export {
  commitPattern,
  contextFile,
  type ContextStage,
  decisionProject,
  layerIncludes,
  maxLayer,
  maxLayerFiles,
  skillProject,
} from './context/files.js';
export { decodeText, maxText } from './context/normalize.js';
