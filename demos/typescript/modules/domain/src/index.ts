import { normaliseName } from '@demo/utilities';

/** The domain supplies the greeting and its default recipient. */
export function greeting(name: string): string {
    return `Hello, ${normaliseName(name) || 'world'}`;
}
