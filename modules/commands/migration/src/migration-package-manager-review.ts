/** Inspect these paths in this order; their presence is advice, not a failure.
 * Never read their contents just to report retention. */
export const retainedPackageManagerPaths=['yarn.lock','package-lock.json','.yarnrc','.yarnrc.yml','.npmrc','pnpm-lock.yaml'] as const;
type RetainedPath=typeof retainedPackageManagerPaths[number];

const rollback=(path:RetainedPath)=>path+' retained for rollback; no lockfile imported or generated.';
const settings=(path:RetainedPath)=>path+' retained unchanged; review registry, authentication and package manager settings.';

const retainedWarnings:Record<RetainedPath,string>={
    'yarn.lock':rollback('yarn.lock'),
    'package-lock.json':rollback('package-lock.json'),
    '.yarnrc':settings('.yarnrc'),
    '.yarnrc.yml':settings('.yarnrc.yml'),
    '.npmrc':settings('.npmrc'),
    'pnpm-lock.yaml':'Existing pnpm lockfile retained; check it against regenerated manifests before installation.'
};

export const retainedPackageManagerWarning=(path:RetainedPath)=>retainedWarnings[path];

export const packageManagerFollowUpWarnings=(includeFollowUp:boolean)=>includeFollowUp?[
    'Module package manifests are not edited here; run Laoban 2 update to generate workspace:* links before pnpm install.'
]:[];
