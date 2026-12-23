/** Convert a supplied value, preserving absence. Conversion is not validation. */
export function optionalValue<Input, Output>(convert: (value: Input) => Output): (value: Input | undefined) => Output | undefined {
    return value => value === undefined ? undefined : convert(value)
}

/** Supply a default only for absent input, not for empty strings, zero or false. */
export function defaultedValue<Input, Output>(convert: (value: Input) => Output, fallback: Output): (value: Input | undefined) => Output {
    return value => value === undefined ? fallback : convert(value)
}

/** Project parsed flags into a typed request. Each field owns its conversion;
 * undefined results are omitted (not installed as own properties).
 * The field functions may rename inputs or use more than one input. Keep domain
 * validation and contextual defaults in the command/application, not here. */
export function normaliseOptions<Raw extends object, Result extends object>(fields: {
    readonly [Key in keyof Result]-?: (raw: Raw) => Result[Key]
}): (raw: Raw) => Result {
    return raw => {
        const entries = Object.entries(fields) as [string, (raw: Raw) => unknown][]
        return Object.fromEntries(entries.map(([key, convert]) => [key, convert(raw)] as const)
            .filter(([, value]) => value !== undefined)) as Result
    }
}
