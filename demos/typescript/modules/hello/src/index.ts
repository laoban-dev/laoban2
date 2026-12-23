import { greeting } from '@demo/domain';
import { exclaim } from '@demo/utilities';

export function greet(name: string): string {
    return exclaim(greeting(name));
}
