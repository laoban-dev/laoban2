/** Empty focus means unrestricted. Names are flat and case-sensitive. */
export type Focus = ReadonlySet<string>;
export const parseFocus = (input: string): Focus =>
    new Set(input.split(',').map(name => name.trim()).filter(Boolean));
export const isFocused = (focus: Focus, system: string): boolean => focus.size === 0 || focus.has(system);
export const selectFocused = <T>(focus: Focus, disabled: T, enabled: T) =>
    (system: string): T => isFocused(focus, system) ? enabled : disabled;
