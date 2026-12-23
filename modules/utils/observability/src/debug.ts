import type {Output} from './output.js';
export type Debugging = (system: string) => boolean;
export const noDebugging: Debugging = () => false;
export function debug(enabled: Debugging, write: Output, system: string, message: () => string): void {
    if (enabled(system)) write('[' + system + '] ' + message() + '\n');
}
export function withDebugLogging<A extends unknown[], R>(
    enabled: Debugging, write: Output, system: string, describeInput: (...args: A) => string,
    describeResult: (result: R) => string, operation: (...args: A) => Promise<R>
): (...args: A) => Promise<R> {
    if (!enabled(system)) return operation;
    return async (...args) => {
        write('[' + system + '] ' + describeInput(...args) + '\n');
        const result = await operation(...args);
        write('[' + system + '] ' + describeResult(result) + '\n');
        return result;
    };
}
