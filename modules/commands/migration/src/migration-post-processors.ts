/** V2 intentionally retires V1's environment preflight. The file itself
 * still follows normal source resolution, templating and ownership rules. */
export function isRetiredLegacyPostProcessor(processor:unknown):boolean{
    return typeof processor==='string'&&/^checkEnv\([^()]*\)$/.test(processor);
}

/** Shared recognition; inventory reports input presence, conversion applies layers. */
export const legacyPackageJsonPostProcessor=(processor:unknown)=>
    typeof processor==='string'?/^packageJson\(([^()]*)\)$/.exec(processor):null;
