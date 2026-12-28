import {newInMemoryMetrics, record, summariseSamples} from './metrics';
import type {Metrics, SampleSummary} from './metrics';
import type {Output} from './output';
export interface Clock {
    readonly currentTime: () => Date;
    readonly monotonicNanoseconds: () => number;
}
export const systemClock: Clock = {currentTime: () => new Date(), monotonicNanoseconds: () => performance.now() * 1_000_000};
export type Profiling = {readonly enabled: false} | {readonly enabled: true; readonly report: (name: string, nanoseconds: number) => void};
export const noProfiling: Profiling = {enabled: false};
export const profileToOutput = (write: Output): Profiling => ({enabled: true, report: (name, duration) => write(name + ' took ' + duration + ' ns\n')});
export const profileToMetrics = (metrics: Metrics): Profiling =>
    metrics.enabled ? {enabled: true, report: (name, duration) => record(metrics, name, duration)} : noProfiling;
export function newInMemoryProfiling() {
    const {metrics, snapshot} = newInMemoryMetrics();
    return {profiling: profileToMetrics(metrics), snapshot: () => snapshot().recordedValues};
}
export function withProfiling<A extends unknown[], R>(
    clock: Clock, profiling: Profiling, name: string, operation: (...args: A) => Promise<R>
): (...args: A) => Promise<R> {
    if (!profiling.enabled) return operation;
    return async (...args) => {
        const start = clock.monotonicNanoseconds();
        try { return await operation(...args); }
        finally { profiling.report(name, clock.monotonicNanoseconds() - start); }
    };
}
/** Synchronous counterpart: preserve the operation's return type and timing boundary. */
export function withSyncProfiling<A extends unknown[], R>(
    clock: Clock, profiling: Profiling, name: string, operation: (...args: A) => R
): (...args: A) => R {
    if (!profiling.enabled) return operation;
    return (...args) => {
        const start = clock.monotonicNanoseconds();
        try { return operation(...args); }
        finally { profiling.report(name, clock.monotonicNanoseconds() - start); }
    };
}
export function formatProfileSummary(samples: ReadonlyMap<string, readonly number[]>): string {
    const summaries: [string, SampleSummary][] = [];
    for (const [name, values] of samples) {
        const summary = summariseSamples(values);
        if (summary) summaries.push([name, summary]);
    }
    summaries.sort(([a, x], [b, y]) => y.sampleTotal - x.sampleTotal || (a < b ? -1 : a > b ? 1 : 0));
    const width = summaries.reduce((n, [name]) => Math.max(n, name.length), 'Operation'.length);
    const row = (name: string, cells: string[]) => '  ' + name.padEnd(width) + ' ' + cells.map((cell, i) => cell.padStart(i === 0 ? 8 : 12)).join(' ');
    const ms = (n: number) => (n / 1_000_000).toFixed(3);
    return ['Profile (ms):', row('Operation', ['Calls', 'Total', 'Mean', 'Min', 'Max']),
        ...summaries.map(([name, s]) => row(name, [String(s.sampleCount), ms(s.sampleTotal), ms(s.sampleTotal / s.sampleCount), ms(s.sampleMinimum), ms(s.sampleMaximum)]))].join('\n') + '\n';
}
