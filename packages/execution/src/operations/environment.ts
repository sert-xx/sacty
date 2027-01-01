import type { CallOptions, CallResult } from '../cli.js';

export type Container = 'worker' | 'proxy';
export type Execute = (container: Container, options: CallOptions) => Promise<CallResult>;
export type Visit = (execute: Execute) => Promise<unknown>;
export const proxyPath = '/usr/local/bin/sacty-proxy';
export const lifetime = 180;
