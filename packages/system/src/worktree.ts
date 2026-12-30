export { apply, checkFiles, compare, createFile, deltaPaths, fileData } from './worktree/files.js';
export {
  collect,
  type Directory,
  materialize,
  openRoot,
  readRegular,
  recover,
  type RegularFile,
  unchanged,
} from './worktree/filesystem.js';
export {
  capture,
  type CaptureOptions,
  diffFor,
  type GitOptions,
  gitTimeoutMs,
  inventory,
  resolve,
  type SourceOptions,
} from './worktree/git.js';
export {
  LimitError,
  limitMessage,
  maxChanges,
  maxFile,
  maxFiles,
  maxPatch,
  maxTotal,
} from './worktree/limits.js';
export {
  createManifest,
  describeFile,
  validateManifest,
  validCommit,
  validSource,
} from './worktree/manifest.js';
export { excluded, inScope, inSources, safePath, validateSourcePaths } from './worktree/paths.js';
