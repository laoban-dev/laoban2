import type {DocumentObject} from '@laoban/config-discovery';
import type {MigrationDiagnostic} from './migration-inventory';
import {packageCompatibilityCode,packageCompatibilityUnavailable} from './migration-package-compatibility';

const exotic=(d:MigrationDiagnostic)=>d.code===packageCompatibilityCode&&(d.sourceKind==='url'||d.sourceKind==='git');
// Only verified manifest findings justify changing a workspace-wide policy.
// Incomplete previews remain diagnostics; another verified finding may still
// require the compatibility setting.
export function migrationExoticDependencies(workspace:DocumentObject,pnpm:DocumentObject,diagnostics:readonly MigrationDiagnostic[],explicitNpmrc:boolean){
    const findings=diagnostics.filter(exotic);
    const incomplete=new Set(diagnostics.filter(d=>d.code===packageCompatibilityUnavailable).map(d=>d.path));
    const verified=findings.some(d=>!incomplete.has((d.module==='.'?'':d.module+'/')+'package.json'));
    const explicit=explicitNpmrc||['blockExoticSubdeps','block-exotic-subdeps'].some(key=>Object.hasOwn(workspace,key)||Object.hasOwn(pnpm,key));
    if(explicit||!verified)return {workspace,allowed:[],diagnostics,warnings:findings.length&&explicit?
        ['Existing exotic dependency policy retained; review remaining compatibility findings.']:[]};
    return {workspace:{...workspace,blockExoticSubdeps:false},allowed:findings,
        diagnostics:diagnostics.filter(d=>!exotic(d)),warnings:[
            'Set blockExoticSubdeps: false to retain existing non-registry subdependencies. This disables the restriction for the entire workspace; review the listed dependencies.']};
}

// The detector has already removed URL credentials, query strings and
// fragments. Keep each displayed value on one comment line even if authored
// dependency names or paths contain unusual characters.
const oneLine=(value:string|undefined)=>(value??'').replace(/[\x00-\x1f\x7f\u0085\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
export function exoticDependencyComment(findings:readonly MigrationDiagnostic[]):string{
    if(!findings.length)return '';
    const lines=['# Added by Laoban migration to preserve existing dependency behaviour.',
        '# The following non-registry subdependencies prompted blockExoticSubdeps: false.',
        '# This setting disables the restriction for the entire workspace.',
        '# Review these dependencies before removing it.'];
    for(const d of findings)lines.push('#','# Module: '+oneLine(d.module),'# Dependency: '+oneLine(d.dependencyField)+'.'+oneLine(d.dependency),'# Source: '+oneLine(d.source));
    return lines.join('\n')+'\n';
}
export function renderMigrationExoticDependencies(findings:readonly MigrationDiagnostic[]):string[]{
    return findings.length?['Exotic dependency compatibility: blockExoticSubdeps: false (migration default)',
        ...findings.map(d=>'  '+oneLine(d.module)+': '+oneLine(d.dependencyField)+'.'+oneLine(d.dependency)+' = '+oneLine(d.source))]:[];
}
// Preserve leading comments when adopting an existing workspace, including a
// retry after an interrupted migration has already written the root file.
export function leadingWorkspaceComments(bytes:Uint8Array):string{
    const lines=new TextDecoder('utf-8',{fatal:true}).decode(bytes).split(/\r?\n/);
    const leading:string[]=[];
    for(const line of lines){
        if(!/^\s*(?:#|$)/.test(line))break;
        leading.push(line);
    }
    return leading.some(line=>/^\s*#/.test(line))?leading.join('\n').trimEnd()+'\n':'';
}
