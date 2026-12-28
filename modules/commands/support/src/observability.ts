import {systemClock, defaultExecutionContext, formatMetrics, formatProfileSummary, isFocused, newInMemoryMetrics, newInMemoryProfiling, noMetrics, noProfiling, parseFocus, selectFocused} from '@laoban/observability';
import type {ExecutionContext, Output, Clock} from '@laoban/observability';

export interface GlobalOptions {readonly metrics?: boolean; readonly profile?: boolean; readonly debug?: boolean; readonly focus?: string}
export const observationSystems = {clean: 'Empty directory cleanup', config: 'Configuration acquisition and canonicalisation', files: 'Directory walking, file selection and reading', git: 'Git processes launched by local script commands', impact: 'Historical module acquisition and impact analysis', 'module-graph': 'Module dependency graph construction', modules: 'Module and component selection', scripts: 'Effective script resolution', update: 'Template update planning and application', variables: 'Module context construction', zip: 'ZIP archive creation and writing'} as const;
export function parseSystemFocus(input: string) {
    const names = parseFocus(input);
    const normalized = new Set([...names].map(name => name.startsWith('laoban:') ? name.slice(7) : name));
    const unknown = [...normalized].filter(name => !Object.hasOwn(observationSystems, name));
    if (unknown.length) throw new Error('Unknown focus system(s): ' + unknown.join(', ') + '. Available systems: ' + Object.keys(observationSystems).join(', '));
    return normalized;
}
/** Per-invocation collection, never process-global; report even when the action fails. */
export async function runWithObservability<R>(options: GlobalOptions, output: Output, action: (context: ExecutionContext) => Promise<R>, clock: Clock = systemClock): Promise<R> {
    const focus = parseSystemFocus(options.focus ?? '');
    const metrics = options.metrics ? newInMemoryMetrics() : undefined;
    const profile = options.profile ? newInMemoryProfiling() : undefined;
    const context: ExecutionContext = {
        ...defaultExecutionContext(output), clock,
        debugging: system => !!options.debug && isFocused(focus, system),
        explicitlyFocused: system => focus.size > 0 && isFocused(focus, system),
        metrics: selectFocused(focus, noMetrics, metrics?.metrics ?? noMetrics),
        profiling: selectFocused(focus, noProfiling, profile?.profiling ?? noProfiling)
    };
    try { return await action(context); }
    finally {
        try { if (metrics) output(formatMetrics(metrics.snapshot())); }
        finally { if (profile) output(formatProfileSummary(profile.snapshot())); }
    }
}

export const observationOptions = [
        {flags: '--metrics', description: 'Display metrics'},
        {flags: '--profile', description: 'Display profiling summary'},
        {flags: '--debug', description: 'Display debugging'},
        {flags: '--focus <systems>', description: 'Comma-separated observation systems (' + Object.keys(observationSystems).join(', ') + '; default: all)'}
    ];
