/** Guidance in the format sacty-v1. Reading the layers and their inheritance is left to the caller. */
export { type Composition, composeSactyV1, defaultVersion, readerVersion } from './sacty-v1/compose.js';
export { type Layer, type LayerEntry, LayerError } from './sacty-v1/layer.js';
export { filesToOpen, usesPath } from './sacty-v1/layout.js';
