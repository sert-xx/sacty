import type { Observation, Report, Reports, Signal } from '@sacty/contracts/policy';
import { ControllerReport, Lens, maxEarlier } from '@sacty/contracts/policy';

import { dictionary, integer, list, lookup, shape, text } from './shape.js';
import { short } from './text.js';

const isSignal = shape<Signal>({ file: text, line: integer, fact: text, impact: text, uncertainty: text }, {});
const isObservation = shape<Observation>({ summary: text, signals: list(isSignal) }, { probe_input: text });
const isReport = shape<Report>({ lens: text, digest: text, summary: text, signals: dictionary(isSignal) }, {});

const maxSignals = 3;
/** These reports are left out when there is nothing to report. */
const controllerLimits: Readonly<Record<ControllerReport, number>> = {
  verification: 2,
  comparison: 1,
  earlier: maxEarlier,
};

export function observerLenses(): Lens[] {
  return Object.values(Lens);
}

function validSignal({ file, line, fact, impact, uncertainty }: Signal): boolean {
  return (
    short(file, 768) &&
    line > 0 &&
    short(fact, 240) &&
    short(impact, 240) &&
    (uncertainty === '' || short(uncertainty, 200))
  );
}

/** A measurement concerns an operation, not an invented source location. */
function validMeasurement({ file, line, fact, impact, uncertainty }: Signal): boolean {
  return file === '' && line === 0 && uncertainty === '' && short(fact, 240) && short(impact, 240);
}

export function validateObservation(value: unknown): asserts value is Observation {
  if (!isObservation(value) || !short(value.summary, 240) || value.signals.length > maxSignals) {
    throw new Error('観測には短い要約と0〜3件の指摘が必要です');
  }
  if (!value.signals.every(validSignal)) throw new Error('指摘には場所、確認した事実と影響が必要です');
}

/**
 * Numbers the signals within one version. Neither a worker nor the order in
 * which reports arrive chooses the lens, the version or the references.
 */
export function bindObservation(observation: Observation, lens: Report['lens'], digest: string): Report {
  const signals = Object.fromEntries(
    observation.signals.map((signal, i) => [`${lens}-${i + 1}`, signal] as const),
  );
  return { lens, digest, summary: observation.summary, signals };
}

function validReport(report: unknown, lens: string, digest: string, least: number, most: number): boolean {
  if (!isReport(report) || digest === '' || report.digest !== digest || report.lens !== lens) return false;
  const count = Object.keys(report.signals).length;
  if (!short(report.summary, 240) || count < least || count > most) return false;
  const valid = lens === ControllerReport.comparison ? validMeasurement : validSignal;
  for (let number = 1; number <= count; number++) {
    const signal = lookup(report.signals, `${lens}-${number}`);
    if (signal === undefined || !valid(signal)) return false;
  }
  return true;
}

/** The lenses without a valid report on this version. */
export function missingReports(reports: Reports | undefined, digest: string): Lens[] {
  return observerLenses().filter(
    (lens) => !validReport(lookup(reports ?? {}, lens), lens, digest, 0, maxSignals),
  );
}

/** Reports whether the observers have finished, before the controller adds its own reports. */
export function completeReports(reports: Reports | undefined, digest: string): boolean {
  return (
    missingReports(reports, digest).length === 0 &&
    Object.keys(reports ?? {}).length === observerLenses().length
  );
}

export function readyForDecision(reports: Reports | undefined, digest: string): boolean {
  if (reports === undefined || missingReports(reports, digest).length > 0) return false;
  const supplied = Object.entries(controllerLimits).filter(([name]) => Object.hasOwn(reports, name));
  return (
    supplied.every(([name, most]) => validReport(lookup(reports, name), name, digest, 1, most)) &&
    Object.keys(reports).length === observerLenses().length + supplied.length
  );
}
