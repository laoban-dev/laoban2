import type {SourceFacts,SourceLocation,SourceText,LanguageSourceAnalyser} from '@laoban/source-analysis';
export type {SourceFacts,SourceLocation,SourceText,ClassFact,ImportFact,GlobalFact} from '@laoban/source-analysis';
import {errors, value, isValue} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {buildGraph} from '@laoban/graph';
import type {GraphEdge} from '@laoban/graph';
import {cyclicComponents} from '@laoban/topological-sort';
import {parseMembership,checkMembership} from './membership';
import {object,parseDependencyPolicies,selectedComponentLink,checkRoleDependencies,forbiddenRoleLink} from './dependency-policies';
import type {ComponentGraphSelection,DependencyPolicyConfig,RoleDependencies} from './dependency-policies';
import {checkComponentOwnership,checkRequiredModuleFiles,componentDirectories,parseRequiredModuleFiles} from './module-conventions';
import type {ModuleFileFacts} from './module-conventions';
export {object} from './dependency-policies';
export {isPortableArchitecturePath} from './module-conventions';
export type {ModuleFileFacts} from './module-conventions';

export const policies = ['components', 'membership', 'hexagonal', 'no-classes', 'no-implementation-inheritance', 'language-conformance', 'publish-dependency', 'role-dependency', 'component-ownership', 'required-module-files'] as const;
export type Policy = typeof policies[number];
export const requiresArchitectureSources=(policy:Policy):boolean=>!['components','membership','publish-dependency','role-dependency','component-ownership','required-module-files'].includes(policy);
export type Role = 'behaviour' | 'adapter' | 'composition';
export type Scope = 'production' | 'peer' | 'development';
export interface DependencyFact {readonly name:string; readonly scope:Scope}
export interface LanguageFacts extends SourceFacts {readonly dependencies:readonly DependencyFact[]; readonly nonConformingFiles?:readonly string[]}
export interface ArchitectureModule {
    readonly name:string;
    readonly file:string;
    readonly directory:string;
    readonly component:string|null;
    readonly language:string|null;
    readonly role?:string|null;
    readonly resolved:unknown;
    readonly links:readonly DependencyFact[];
}
export interface LanguageAcquirer extends LanguageSourceAnalyser<SourceFacts> {
    /** Classify authored paths independently of production-only source analysis. */
    readonly nonConformingSourceFile?:(moduleRelativeFile:string)=>boolean;
    readonly dependencies:(module:ArchitectureModule,read:(workspaceFile:string)=>Promise<ErrorsOr<SourceText>>)=>
        ErrorsOr<readonly DependencyFact[]>|Promise<ErrorsOr<readonly DependencyFact[]>>;
}
export interface ClassException {readonly file:string; readonly name:string; readonly why:string}
export interface PolicyConfig extends DependencyPolicyConfig {
    readonly policies:readonly Policy[];
    readonly classWhitelist:readonly ClassException[];
    readonly inheritanceWhitelist:readonly ClassException[];
    readonly roles?:readonly string[];
    readonly requireRole?:boolean;
    readonly requireComponent?:boolean;
    readonly requiredModuleFiles?:readonly string[];
}
export interface Violation {
    readonly policy:Policy;
    readonly code:string;
    readonly message:string;
    readonly module?:string;
    readonly file?:string;
    readonly line?:number;
}
export interface ApprovedException {readonly policy:Policy; readonly file:string; readonly name:string; readonly why:string}
export interface ArchitectureReport {
    readonly policies:readonly Policy[];
    readonly moduleCount:number;
    readonly violations:readonly Violation[];
    readonly exceptions:readonly ApprovedException[];
}
const nonBlank = (v:unknown):v is string => typeof v==='string' && v.trim().length>0;
const portableFile=(file:string)=>!file.includes('\\')&&!file.includes(':')&&file.split('/').every(p=>p!==''&&p!=='.'&&p!=='..');

export function parseArchitectureConfig(raw:unknown):ErrorsOr<PolicyConfig> {
    const empty={policies:[],classWhitelist:[],inheritanceWhitelist:[]};
    if(raw===undefined||raw===false)return value(empty);
    if(!object(raw))return errors('architecture: expected an object or false');
    const allowed=new Set<string>(policies);
    const requested=raw.policies===undefined?[]:raw.policies;
    if(!Array.isArray(requested)||!requested.every(p=>typeof p==='string'&&allowed.has(p)))
        return errors('architecture.policies: expected an array of known policies: '+policies.join(', '));
    const problems:string[]=[];
    for(const key of Object.keys(raw))if(!['policies','classWhitelist','inheritanceWhitelist','roles','requireRole','requireComponent','roleDependencies','componentGraph','requiredModuleFiles'].includes(key))
        problems.push('architecture: unknown field '+key);
    const whitelist=(key:string):ClassException[]=>{
        if(!Object.hasOwn(raw,key))return [];
        const entries=raw[key];
        if(!Array.isArray(entries)){problems.push('architecture.'+key+': expected an array');return [];}
        const valid:ClassException[]=[];
        for(const entry of entries){
            if(!object(entry)||!nonBlank(entry.file)||!portableFile(entry.file)||!nonBlank(entry.name)||!nonBlank(entry.why))
                problems.push('architecture.'+key+': expected workspace-relative file, class name and why');
            else valid.push({file:entry.file,name:entry.name,why:entry.why});
        }
        return valid;
    };
    const classWhitelist=whitelist('classWhitelist'), inheritanceWhitelist=whitelist('inheritanceWhitelist');
    const membership=parseMembership(raw);
    if(!isValue(membership))problems.push(...membership.errors);
    const dependencyPolicies=parseDependencyPolicies(raw,isValue(membership)?membership.value.roles??[]:[]);
    if(!isValue(dependencyPolicies))problems.push(...dependencyPolicies.errors);
    const requiredFiles=parseRequiredModuleFiles(raw.requiredModuleFiles);
    if(!isValue(requiredFiles))problems.push(...requiredFiles.errors);
    if(problems.length||!isValue(membership)||!isValue(dependencyPolicies)||!isValue(requiredFiles))return errors(...problems);
    const config={policies:[...new Set(requested as Policy[])],classWhitelist,inheritanceWhitelist,...membership.value,...dependencyPolicies.value,...(requiredFiles.value?{requiredModuleFiles:requiredFiles.value}:{})};
    return validateArchitecturePolicies(config,config.policies);
}

/** Metrics configuration owns policy selection when present. Validate before measuring or ratcheting. */
export function validateArchitecturePolicies(config:PolicyConfig,enabled:readonly string[],
                                             definitions?:ReadonlyMap<string,unknown>):ErrorsOr<PolicyConfig>{
    if(enabled.includes('role-dependency')&&!config.roleDependencies)
        return errors('architecture.roleDependencies: required when role-dependency is enabled; configure it in .laoban/laoban.yaml');
    if(enabled.includes('required-module-files')&&!config.requiredModuleFiles?.length)
        return errors('architecture.requiredModuleFiles: required when required-module-files is enabled; configure it in .laoban/laoban.yaml');
    if(definitions){
        const directories=componentDirectories(definitions,enabled.includes('component-ownership'));
        if(!isValue(directories))return directories;
    }
    return value(config);
}
const issue=(policy:Policy,code:string,message:string,module?:ArchitectureModule,source?:SourceLocation):Violation=>({
    policy,code,message,...(module?{module:module.name,file:module.file}:{}),...(source?{file:source.file,line:source.line}:{})
});
export function parseRole(raw:unknown):ErrorsOr<Role>{
    if(raw===undefined||raw===null)return value('behaviour');
    if(raw==='behaviour'||raw==='adapter'||raw==='composition')return value(raw);
    return errors('role: hexagonal policy expects behaviour, adapter, composition or no role');
}
const hexagonalPermissions:RoleDependencies={behaviour:['behaviour'],adapter:['behaviour'],composition:['behaviour','adapter']};
function cycleIssues(policy:Policy,code:string,vertices:readonly string[],edges:readonly GraphEdge<string,boolean>[]):Violation[]{
    const graph=buildGraph(vertices.map(v=>[v,v] as const),edges);
    return isValue(graph)?cyclicComponents(graph.value).map(c=>issue(policy,code,c.join(', '))):
        graph.errors.map(e=>issue(policy,code,e));
}
export function checkComponents(modules:readonly ArchitectureModule[],definitions:ReadonlyMap<string,unknown>,validateMembership=true,selection:ComponentGraphSelection={}){
    const selected=selectedComponentLink(selection);
    const problems:Violation[]=[];
    const approved=new Map<string,ApprovedException>();
    const permitted=new Map<string,Set<string>>();
    const seen=new Map<string,ArchitectureModule>();
    for(const [name,raw] of definitions){
        const fields=object(raw)?raw:{};
        const deps=fields.dependsOn;
        if(!Array.isArray(deps)||!deps.every(nonBlank)){
            problems.push(issue('components','invalid-component',name+': dependsOn must be an array of component names'));
            permitted.set(name,new Set());continue;
        }
        permitted.set(name,new Set(deps));
        for(const dep of new Set(deps))if(!definitions.has(dep))
            problems.push(issue('components','unknown-component',name+' depends on unknown component '+dep));
    }
    const declared:GraphEdge<string,boolean>[]=[];
    for(const [name,raw] of definitions){
        if(!object(raw)||!Object.hasOwn(raw,'exceptions'))continue;
        if(!Array.isArray(raw.exceptions)||!raw.exceptions.every(e=>object(e)&&nonBlank(e.from)&&nonBlank(e.to)&&nonBlank(e.why)))
            problems.push(issue('components','invalid-component-exception',name+': exceptions must identify from, to and why'));
    }
    for(const [name,deps] of permitted)for(const dep of deps)if(definitions.has(dep))declared.push([name,dep,true]);
    problems.push(...cycleIssues('components','declared-component-cycle',[...definitions.keys()],declared));
    for(const module of modules)seen.set(module.name,module);
    if(validateMembership)problems.push(...checkMembership({requireComponent:true},modules,definitions,'components'));
    const observed=new Map<string,GraphEdge<string,boolean>>(),links=new Map<string,GraphEdge<string,boolean>>();
    for(const module of modules)for(const dep of module.links){
        const target=seen.get(dep.name);
        if(!target){problems.push(issue('components','unknown-module',module.name+' -> '+dep.name+' ('+dep.scope+')',module));continue;}
        links.set(JSON.stringify([module.name,target.name]),[module.name,target.name,true]);
        if(!selected(module,target,dep))continue;
        const a=module.component,b=target.component;
        if(a===null||b===null||a===b||!definitions.has(a)||!definitions.has(b))continue;
        observed.set(JSON.stringify([a,b]),[a,b,true]);
        if(!permitted.get(a)?.has(b)){
            const raw=definitions.get(a);
            const exceptions=object(raw)&&Array.isArray(raw.exceptions)?raw.exceptions:[];
            const exception=exceptions.find(e=>object(e)&&e.from===module.name&&e.to===target.name&&nonBlank(e.why));
            if(object(exception)&&nonBlank(exception.why))
                approved.set(JSON.stringify([module.name,target.name]),{policy:'components',file:module.file,name:module.name+' -> '+target.name,why:exception.why});
            else problems.push(issue('components','forbidden-component-dependency',module.name+' ('+a+') -> '+target.name+' ('+b+', '+dep.scope+')',module));
        }
    }
    problems.push(...cycleIssues('components','module-cycle',[...seen.keys()],[...links.values()]),
        ...cycleIssues('components','observed-component-cycle',[...definitions.keys()],[...observed.values()]));
    return {violations:problems,exceptions:[...approved.values()]};
}
/** Publication sees the module dictionary, not generated manifests. Missing
 * publish defaults to true; only an explicit boolean true also enables it. */
const publishable=(module:ArchitectureModule):boolean=>
    object(module.resolved)&&(module.resolved.publish===undefined||module.resolved.publish===true);

export function checkPublishDependencies(modules:readonly ArchitectureModule[]):Violation[]{
    const byName=new Map(modules.map(module=>[module.name,module]));
    const violations:Violation[]=[];
    for(const module of modules.filter(publishable))for(const dependency of module.links){
        if(dependency.scope==='development')continue;
        const target=byName.get(dependency.name);
        if(!target)violations.push(issue('publish-dependency','unknown-module',
            module.name+' -> '+dependency.name+' ('+dependency.scope+')',module));
        else if(!publishable(target))violations.push(issue('publish-dependency','unpublished-dependency',
            module.name+' is publishable but depends on non-publishable '+target.name+' ('+dependency.scope+')',module));
    }
    return violations;
}

function hexagonalImports(module:ArchitectureModule,role:Role,modules:readonly ArchitectureModule[],facts:LanguageFacts|undefined):Violation[]{
    const violations:Violation[]=[];
    const declared=new Set(module.links.filter(d=>d.scope!=='development').map(d=>d.name));
    const external=new Set((facts?.dependencies??[]).filter(d=>d.scope!=='development').map(d=>d.name));
    for(const source of facts?.imports??[]){
        const internal=modules.some(m=>m.name===source.name);
        if(source.builtin){
            if(role!=='adapter')violations.push(issue('hexagonal','external-import',role+' module imports '+source.name,module,source));
        }else if(internal){
            if(source.name!==module.name&&!declared.has(source.name))
                violations.push(issue('hexagonal','undeclared-import','Undeclared production import '+source.name,module,source));
        }else if(!external.has(source.name))violations.push(issue('hexagonal','undeclared-import','Undeclared external import '+source.name,module,source));
    }
    return violations;
}

function hexagonalLinks(module:ArchitectureModule,role:Role,roles:ReadonlyMap<string,Role>,modules:readonly ArchitectureModule[]):Violation[]{
    const violations:Violation[]=[];
    for(const dependency of module.links)if(dependency.scope!=='development'){
        const target=roles.get(dependency.name);
        if(!target&&!modules.some(m=>m.name===dependency.name))violations.push(issue('hexagonal','unknown-module',module.name+' -> '+dependency.name,module));
        violations.push(...forbiddenRoleLink('hexagonal',hexagonalPermissions,module,role,target,dependency));
    }
    return violations;
}

function hexagonalExternals(module:ArchitectureModule,role:Role,facts:LanguageFacts|undefined):Violation[]{
    if(role==='adapter')return [];
    return [
        ...(facts?.dependencies??[]).filter(dependency=>dependency.scope!=='development').map(dependency=>
            issue('hexagonal','external-dependency',role+' module declares '+dependency.scope+' dependency '+dependency.name,module)),
        ...(facts?.globals??[]).map(source=>issue('hexagonal','external-global',role+' module references external global '+source.name,module,source))
    ];
}

function checkHexagonal(modules:readonly ArchitectureModule[],facts:ReadonlyMap<string,LanguageFacts>):Violation[]{
    const roles=new Map<string,Role>(),violations:Violation[]=[];
    for(const module of modules){
        const role=parseRole(module.role);
        if(isValue(role))roles.set(module.name,role.value);
        else violations.push(issue('hexagonal','invalid-role',role.errors.join('; '),module));
    }
    for(const module of modules){
        const role=roles.get(module.name);
        if(!role)continue;
        const evidence=facts.get(module.name);
        violations.push(...hexagonalLinks(module,role,roles,modules),...hexagonalExternals(module,role,evidence),
            ...hexagonalImports(module,role,modules,evidence));
    }
    return violations;
}

export function evaluateArchitecture(config:PolicyConfig,modules:readonly ArchitectureModule[],definitions:ReadonlyMap<string,unknown>,
                                     facts:ReadonlyMap<string,LanguageFacts>,acquisitionViolations:readonly Violation[]=[],moduleFiles:ModuleFileFacts=new Map()):ArchitectureReport {
    const violations:Violation[]=[...acquisitionViolations];
    const exceptions:ApprovedException[]=[];
    const enabled=new Set(config.policies);
    if(enabled.has('components')){
        const checked=checkComponents(modules,definitions,!enabled.has('membership'),config.componentGraph);
        violations.push(...checked.violations);exceptions.push(...checked.exceptions);
    }
    if(enabled.has('membership'))violations.push(...checkMembership(config,modules,definitions));
    if(enabled.has('component-ownership'))violations.push(...checkComponentOwnership(modules,definitions));
    if(enabled.has('required-module-files'))violations.push(...(config.requiredModuleFiles?.length?
        checkRequiredModuleFiles(modules,config.requiredModuleFiles,moduleFiles):
        [issue('required-module-files','acquisition-failed','architecture.requiredModuleFiles: required when required-module-files is enabled')]));
    if(enabled.has('role-dependency'))violations.push(...(config.roleDependencies?checkRoleDependencies(modules,config.roleDependencies):
        [issue('role-dependency','acquisition-failed','architecture.roleDependencies: required when role-dependency is enabled')]));
    if(enabled.has('publish-dependency'))violations.push(...checkPublishDependencies(modules));
    if(enabled.has('language-conformance'))for(const module of modules)
        for(const file of new Set(facts.get(module.name)?.nonConformingFiles??[]))
            violations.push({...issue('language-conformance','non-conforming-source',
                'Source file does not conform to module language '+module.language,module),file});
    if(enabled.has('hexagonal'))violations.push(...checkHexagonal(modules,facts));
    const checks=[['no-classes',config.classWhitelist],['no-implementation-inheritance',config.inheritanceWhitelist]] as const;
    for(const [policy,whitelist] of checks)if(enabled.has(policy))
        for(const module of modules)for(const declaration of facts.get(module.name)?.classes??[]){
            if(policy==='no-implementation-inheritance'&&!declaration.extendsImplementation)continue;
            const exception=whitelist.find(e=>e.file===declaration.file&&e.name===declaration.name);
            if(exception)exceptions.push({policy,...exception});
            else violations.push(issue(policy,policy==='no-classes'?'class':'implementation-inheritance',
                (declaration.name??'<anonymous>')+(policy==='no-classes'?' is a class':' extends a class'),module,declaration));
        }
    return {policies:config.policies,moduleCount:modules.length,violations,exceptions};
}
