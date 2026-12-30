import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ArchitectureModule,DependencyFact,Scope,Violation} from './policies';

export type RoleDependencies=Readonly<Record<string,readonly string[]>>;
export interface ComponentGraphSelection {
    readonly includeScopes?:readonly Scope[];
    readonly excludeScopes?:readonly Scope[];
    readonly excludeRoles?:readonly string[];
}
export interface DependencyPolicyConfig {
    readonly roleDependencies?:RoleDependencies;
    readonly componentGraph?:ComponentGraphSelection;
}
export const object=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const scopes:readonly Scope[]=['production','peer','development'];

function validateNames(path:string,raw:unknown,allowed:readonly string[]):string[]{
    if(!Array.isArray(raw))return [path+': expected an array'];
    const unknown=raw.filter(name=>!allowed.includes(name));
    const duplicates=raw.filter((name,i)=>raw.indexOf(name)!==i);
    return [
        ...unknown.map(name=>path+': unknown name '+JSON.stringify(name)+'; allowed: '+allowed.join(', ')),
        ...duplicates.map(name=>path+': duplicate name '+JSON.stringify(name))
    ];
}
function matrixProblems(raw:unknown,roles:readonly string[]):string[]{
    const path='architecture.roleDependencies';
    if(!object(raw))return [path+': expected a mapping from roles to allowed target roles'];
    return [
        ...(!roles.length?[path+': declare architecture.roles first']:[]),
        ...Object.keys(raw).filter(role=>!roles.includes(role)).map(role=>path+': unknown source role '+JSON.stringify(role)),
        ...roles.filter(role=>!Object.hasOwn(raw,role)).map(role=>path+': missing row for '+JSON.stringify(role)),
        ...Object.entries(raw).flatMap(([role,targets])=>validateNames(path+'.'+role,targets,roles))
    ];
}
function selectionProblems(raw:unknown,roles:readonly string[]):string[]{
    const path='architecture.componentGraph';
    if(!object(raw))return [path+': expected an object'];
    const allowed:Readonly<Record<string,readonly string[]>>={includeScopes:scopes,excludeScopes:scopes,excludeRoles:roles};
    return Object.entries(raw).flatMap(([key,entries])=>Object.hasOwn(allowed,key)?
        validateNames(path+'.'+key,entries,allowed[key]!):[path+': unknown field '+key]);
}

export function parseDependencyPolicies(raw:Record<string,unknown>,roles:readonly string[]):ErrorsOr<DependencyPolicyConfig>{
    const {roleDependencies,componentGraph}=raw;
    const problems=[
        ...(roleDependencies===undefined?[]:matrixProblems(roleDependencies,roles)),
        ...(componentGraph===undefined?[]:selectionProblems(componentGraph,roles))
    ];
    return problems.length?errors(...problems):value({
        ...(roleDependencies===undefined?{}:{roleDependencies:roleDependencies as RoleDependencies}),
        ...(componentGraph===undefined?{}:{componentGraph:componentGraph as ComponentGraphSelection})
    });
}

export const selectedComponentLink=(selection:ComponentGraphSelection)=>
    (from:ArchitectureModule,to:ArchitectureModule,dependency:DependencyFact):boolean=>
        (selection.includeScopes??scopes).includes(dependency.scope)&&
        !selection.excludeScopes?.includes(dependency.scope)&&
        !selection.excludeRoles?.includes(from.role??'')&&!selection.excludeRoles?.includes(to.role??'');

/** Unclassified endpoints are handled by membership, not by the permission matrix. */
export function forbiddenRoleLink(policy:'role-dependency'|'hexagonal',permissions:RoleDependencies,
                                  module:ArchitectureModule,from:string,to:string|undefined,dep:DependencyFact):Violation[]{
    if(to===undefined||!Object.hasOwn(permissions,from)||!Object.hasOwn(permissions,to)||permissions[from]!.includes(to))return [];
    return [{policy,code:'forbidden-role-dependency',
        message:from+' '+module.name+' -> '+to+' '+dep.name+' ('+dep.scope+')',module:module.name,file:module.file}];
}

export function checkRoleDependencies(modules:readonly ArchitectureModule[],permissions:RoleDependencies):Violation[]{
    const roles=new Map(modules.map(m=>[m.name,m.role??undefined]));
    return modules.flatMap(module=>module.links.flatMap(dep=>
        forbiddenRoleLink('role-dependency',permissions,module,module.role??'',roles.get(dep.name),dep)));
}
