import {nonblank} from './delivery/validation';

export const onboardTitle='Onboarding';
export const configPath='.laoban/laoban.yaml';
export const initPath='.laoban/init.yaml';
export const deliveryPath='.laoban/AI_DELIVERY.md';
export const bootstrapSubject='chore: bootstrap Laoban onboarding';

const startMarker='# Laoban onboarding (managed ignore rules)';
const endMarker='# End Laoban onboarding';
export const ignoreBlock=[startMarker,'.laoban/config.yaml','.laoban/sessions/','.laoban/status/','.laoban/profile/',
    '.laoban/results/','.laoban/quality/','.laoban/cache/','.laoban/state/','.laoban/workers/',
    '.laoban/.history.lock','.laoban/metrics-result.json','.log','/review-*.zip','/.review-*/',endMarker].join('\n')+'\n';
export const keepRules=['/.laoban/laoban.yaml','/.laoban/init.yaml','/.laoban/AI_DELIVERY.md',
    '/.laoban/components.yaml','/.laoban/metrics.yaml','/.laoban/debt-types.yaml','/.laoban/debt.yaml',
    '/.laoban/version.yaml','/.laoban/bundles/**','/.laoban/templates/**','/.laoban/reporters/**','/.laoban/tools/**'].join('\n')+'\n';

export function addOnboardIgnores(original:string):string{
    if(original.includes(startMarker)||original.includes(endMarker))throw Error('Existing onboarding ignore block; inspect .gitignore');
    const eol=original.includes('\r\n')?'\r\n':'\n';
    return original+(original&&!original.endsWith('\n')?eol:'')+ignoreBlock.replace(/\n/g,eol);
}
const laobanRule=/^\s*(?:\*\*\/)?\/?\.laoban(?:\/?|\/[^\r\n]*)\s*$/;
const managedRules=new Set(ignoreBlock.trimEnd().split('\n'));
export function removeOnboardIgnores(original:string):string{
    let inBlock=false;
    const retained:string[]=[];
    for(const line of original.split(/(?<=\n)/)){
        const rule=line.trimEnd();
        if(rule===startMarker){if(inBlock)throw Error('Nested Laoban ignore block');inBlock=true;continue;}
        if(rule===endMarker){if(!inBlock)throw Error('Unmatched Laoban ignore block');inBlock=false;continue;}
        if(laobanRule.test(rule)||inBlock&&managedRules.has(rule))continue;
        retained.push(line);
    }
    if(inBlock)throw Error('Unclosed Laoban ignore block');
    return retained.join('');
}

export function projectName(config:unknown,manifest:unknown,fallback:string):string{
    return [config,manifest,fallback].find(nonblank)??'project';
}
export const markerNames=new Set(['module.laoban.yaml','.laobanKeep','.laobanIgnore']);
export const languageMarkers:ReadonlyArray<readonly [RegExp,string]>= [
    [/^package\.json$/,'JavaScript'],[/^tsconfig(?:\..+)?\.json$/,'TypeScript'],
    [/^(?:pom\.xml|build\.gradle(?:\.kts)?)$/,'JVM'],[/\.(?:csproj|fsproj)$/,'.NET'],
    [/^Cargo\.toml$/,'Rust'],[/^go\.mod$/,'Go'],[/^(?:pyproject\.toml|requirements\.txt)$/,'Python']
];
const last=(path:string)=>path.split('/').at(-1)!;
const managerMarkers:ReadonlyArray<readonly [string,readonly string[]]>=[
    ['pnpm',['pnpm-lock.yaml','pnpm-workspace.yaml']],['yarn',['yarn.lock']],['npm',['package-lock.json','npm-shrinkwrap.json']],['bun',['bun.lock','bun.lockb']]
];
export const isOnboardCandidate=(path:string)=>markerNames.has(last(path))||last(path)==='package.details.json'||
    languageMarkers.some(([pattern])=>pattern.test(last(path)))||managerMarkers.some(([,markers])=>markers.includes(last(path)));
export function sourceInventory(paths:readonly string[]){
    const byName=(name:string)=>paths.filter(path=>last(path)===name);
    const candidates=paths.filter(path=>languageMarkers.some(([pattern])=>pattern.test(last(path))));
    return {packageManifests:byName('package.json'),typescriptConfigs:paths.filter(path=>/^tsconfig(?:\..+)?\.json$/.test(last(path))),
        moduleDescriptors:byName('module.laoban.yaml'),legacyDescriptors:byName('package.details.json'),
        packageManagers:managerMarkers.filter(([,markers])=>markers.some(marker=>byName(marker).length)).map(([manager])=>manager),
        languages:[...new Set(languageMarkers.filter(([pattern])=>paths.some(path=>pattern.test(last(path)))).map(([,language])=>language))],
        candidates,metadata:paths.filter(path=>markerNames.has(last(path)))};
}
