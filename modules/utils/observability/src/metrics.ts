export type Metrics = {readonly enabled: false} | {
    readonly enabled: true;
    readonly increment: (name: string, amount: number) => void;
    readonly record: (name: string, value: number) => void;
};
export const noMetrics: Metrics = {enabled: false};
export function increment(metrics: Metrics, name: string, amount = 1): void {
    if (metrics.enabled) metrics.increment(name, amount);
}
export function record(metrics: Metrics, name: string, value: number): void {
    if (metrics.enabled) metrics.record(name, value);
}
export interface MetricSnapshot {
    readonly counterValues: ReadonlyMap<string, number>;
    readonly recordedValues: ReadonlyMap<string, readonly number[]>;
}
export function newInMemoryMetrics(): {metrics: Metrics; snapshot: () => MetricSnapshot} {
    const counters = new Map<string, number>();
    const samples = new Map<string, number[]>();
    const metrics: Metrics = {
        enabled: true,
        increment(name, amount) { counters.set(name, (counters.get(name) ?? 0) + amount); },
        record(name, value) {
            const values = samples.get(name);
            if (values) values.push(value); else samples.set(name, [value]);
        }
    };
    return {metrics, snapshot: () => ({
        counterValues: new Map(counters),
        recordedValues: new Map([...samples].map(([name, values]) => [name, [...values]]))
    })};
}
/** Counts attempts, and failures classified by the caller or thrown by the operation. */
export function withMetrics<A extends unknown[], R>(
    metrics: Metrics, name: string, succeeded: (result: R) => boolean, operation: (...args: A) => Promise<R>
): (...args: A) => Promise<R> {
    if (!metrics.enabled) return operation;
    return async (...args) => {
        metrics.increment(name, 1);
        let result: R;
        try { result = await operation(...args); }
        catch (error) { metrics.increment(name + '.failure', 1); throw error; }
        if (!succeeded(result)) metrics.increment(name + '.failure', 1);
        return result;
    };
}
export interface SampleSummary {
    readonly sampleCount: number;
    readonly sampleTotal: number;
    readonly sampleMinimum: number;
    readonly sampleMaximum: number;
}
export function summariseSamples(samples: readonly number[]): SampleSummary | undefined {
    const first = samples[0];
    if (first === undefined) return undefined;
    let total = first, min = first, max = first;
    for (let i = 1; i < samples.length; i++) {
        const n = samples[i]!;
        total += n; min = Math.min(min, n); max = Math.max(max, n);
    }
    return {sampleCount: samples.length, sampleTotal: total, sampleMinimum: min, sampleMaximum: max};
}
const sorted = <T>(values: ReadonlyMap<string, T>) => [...values].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
export function formatMetrics(snapshot: MetricSnapshot): string {
    return ['Metrics:', ...sorted(snapshot.counterValues).map(([name, value]) => '  ' + name + ': ' + value),
        ...sorted(snapshot.recordedValues).map(([name, values]) => '  ' + name + ': ' + JSON.stringify(values))].join('\n') + '\n';
}
