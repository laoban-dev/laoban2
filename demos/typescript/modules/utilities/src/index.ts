/** Format a name without imposing greeting-specific policy. */
export function normaliseName(name: string): string {
    return name.trim();
}

export function exclaim(message: string): string {
    return message + '!';
}
