import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ArchitectureModule,Violation} from './policies';

export interface MembershipConfig {
    readonly roles?:readonly string[];
    readonly requireRole?:boolean;
    readonly requireComponent?:boolean;
}
const configFile='.laoban/laoban.yaml';
const componentFile='.laoban/components.yaml';
const roleName=(raw:unknown):raw is string=>typeof raw==='string'&&raw.length>0&&raw===raw.trim();
const roleNames=(raw:unknown):raw is readonly string[]=>Array.isArray(raw)&&raw.every(roleName);

function roleProblem(roles:unknown,requireRole:unknown):string|undefined{
    if(roles===undefined)return requireRole===true?'architecture.requireRole is true, but architecture.roles is not defined. Declare the permitted roles in '+configFile+'.':undefined;
    if(!Array.isArray(roles))return 'architecture.roles: expected an array of role names in '+configFile+'.';
    const invalid=roles.findIndex(name=>!roleName(name));
    if(invalid>=0)return 'architecture.roles: invalid role name '+JSON.stringify(roles[invalid])+'. Use non-empty names without surrounding whitespace in '+configFile+'.';
    const duplicate=roles.find((name,index)=>roles.indexOf(name)!==index);
    if(duplicate!==undefined)return 'architecture.roles: duplicate role name '+JSON.stringify(duplicate)+'. Declare each permitted role once in '+configFile+'.';
    if(requireRole===true&&!roles.length)return 'architecture.requireRole is true, but architecture.roles is empty. Declare the permitted roles in '+configFile+'.';
    return undefined;
}

export function parseMembership(raw:Record<string,unknown>):ErrorsOr<MembershipConfig>{
    const {roles,requireRole,requireComponent}=raw;
    if(requireRole!==undefined&&typeof requireRole!=='boolean')return errors('architecture.requireRole: expected true or false in '+configFile+'.');
    if(requireComponent!==undefined&&typeof requireComponent!=='boolean')return errors('architecture.requireComponent: expected true or false in '+configFile+'.');
    const problem=roleProblem(roles,requireRole);
    if(problem)return errors(problem);
    return value({...(roleNames(roles)?{roles}:{}),...(requireRole===undefined?{}:{requireRole}),
        ...(requireComponent===undefined?{}:{requireComponent})});
}

const allowed=(names:readonly string[])=>names.length?names.join(', '):'(none declared)';
const componentIssue=(config:MembershipConfig,m:ArchitectureModule,definitions:ReadonlyMap<string,unknown>):string|undefined=>{
    const choices=' Allowed components: '+allowed([...definitions.keys()].sort())+'.';
    if(m.component===null)return config.requireComponent?'Component membership required. Set component in '+m.file+'. Declare components in '+componentFile+'.'+choices:undefined;
    return definitions.has(m.component)?undefined:'Unknown component '+JSON.stringify(m.component)+'. Correct component in '+m.file+' or declare it in '+componentFile+'.'+choices;
};

const roleIssue=(config:MembershipConfig,m:ArchitectureModule):string|undefined=>{
    const choices=config.roles?' Allowed roles: '+allowed(config.roles)+'.':'';
    if(m.role==null)return config.requireRole?'Architectural role required. Set role in '+m.file+'.'+choices:undefined;
    return config.roles&&!config.roles.includes(m.role)?'Unknown architectural role '+JSON.stringify(m.role)+'. Correct role in '+m.file+'.'+choices:undefined;
};

/** Membership alone needs neither sources, dependency restrictions nor a language adapter. */
export function checkMembership(config:MembershipConfig,modules:readonly ArchitectureModule[],definitions:ReadonlyMap<string,unknown>,
                                policy:'membership'|'components'='membership'):Violation[]{
    return modules.flatMap(module=>{
        const findings:[string,string|undefined][]=[
            ['unknown-component',componentIssue(config,module,definitions)],
            ['invalid-role',roleIssue(config,module)]
        ];
        return findings.flatMap(([code,message])=>message===undefined?[]:[{policy,code,message,module:module.name,file:module.file}]);
    });
}
