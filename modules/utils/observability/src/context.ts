import {consoleOutput} from './output.js';
import type {Output} from './output.js';
import {debug, noDebugging} from './debug.js';
import type {Debugging} from './debug.js';
import {noMetrics} from './metrics.js';
import type {Metrics} from './metrics.js';
import {systemClock, noProfiling} from './profiling.js';
import type {Clock, Profiling} from './profiling.js';

export interface ExecutionContext {
    readonly output: Output;
    readonly debugging: Debugging;
    readonly metrics: (system: string) => Metrics;
    readonly profiling: (system: string) => Profiling;
    readonly explicitlyFocused: Debugging;
    readonly clock: Clock;
}
export const defaultExecutionContext: ExecutionContext = {
    output: consoleOutput, debugging: noDebugging, metrics: () => noMetrics,
    profiling: () => noProfiling, explicitlyFocused: () => false, clock: systemClock
};
export const withOutput = (context: ExecutionContext, output: Output): ExecutionContext => ({...context, output});
export const logMessage = (context: ExecutionContext, message: string) => context.output(message + '\n');
export const debugMessage = (context: ExecutionContext, system: string, message: () => string) =>
    debug(context.debugging, context.output, system, message);
