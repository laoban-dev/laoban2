import {valueOrThrow} from '@laoban/errors'
import type {ErrorsOr} from '@laoban/errors'
import type {Output} from '@laoban/observability'

/** Domain diagnostics remain structured up to the presentation boundary. */
export function reportOutcome<T>(result: ErrorsOr<T>, errorOutput: Output): T {
    for (const warning of result.warnings ?? []) errorOutput('Warning: ' + warning + '\n')
    return valueOrThrow(result)
}
