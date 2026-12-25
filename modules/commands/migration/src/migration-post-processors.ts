/** V2 intentionally retires V1's environment preflight. The file itself
 * still follows normal source resolution, templating and ownership rules. */
export function isRetiredLegacyPostProcessor(processor:unknown):boolean{
    return typeof processor==='string'&&/^checkEnv\([^()]*\)$/.test(processor);
}
