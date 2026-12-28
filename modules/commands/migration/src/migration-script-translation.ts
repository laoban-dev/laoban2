import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {nonBlank} from '@laoban/module-discovery';
import {valueOrThrow} from '@laoban/errors';
import {compileTextTemplate} from '@laoban/template';
import {combineValidators} from '@laoban/validate';
import type {Validator} from '@laoban/validate';
import {migrateTemplateText} from './migration-templates';
import {requireDocumentObject} from './migration-document-validation';

const scriptFields=['description','commands','guard','inLinksOrder','osGuard','showShell','commandArgs','env'];
const commandFields=['command','name','guard','directory','status','executionScope'];
const unsupportedFields=(doc:DocumentObject,allowed:readonly string[])=>Object.keys(doc).sort().filter(k=>!allowed.includes(k));
const rule=(satisfied:(doc:DocumentObject)=>boolean,message:string):Validator<DocumentObject>=>
    label=>doc=>satisfied(doc)?[]:[label+': '+message];

/** Validators collect independent findings. Conversion has historically
 * stopped at the first one; keep its diagnostic and dependency order. */
function requireValid(label:string,doc:DocumentObject,validate:Validator<DocumentObject>):void{
    const first=validate(label)(doc)[0];
    if(first!==undefined)throw Error(first);
}
const optionalBoolean=(key:string)=>rule(d=>d[key]===undefined||typeof d[key]==='boolean',key+' must be boolean');
const noManualDictionary=(key:string):Validator<DocumentObject>=>label=>doc=>{
    const v=doc[key];
    if(v===undefined)return [];
    if(!isDocumentObject(v))return [label+'.'+key+': expected object'];
    return Object.keys(v).length?[label+': '+key+' requires manual migration']:[];
};
const validateScriptFields=combineValidators(
    noManualDictionary('env'),noManualDictionary('commandArgs'),
    optionalBoolean('showShell'),optionalBoolean('inLinksOrder'),
    rule(d=>d.osGuard===undefined||nonBlank(d.osGuard),'invalid osGuard')
);
const validateCommandFields=(scriptGuard:DocumentValue|undefined)=>combineValidators(
    rule(d=>d.executionScope===undefined||d.executionScope==='eachPackage'||d.executionScope==='oncePerWorkSpace','unsupported scope'),
    optionalBoolean('status'),
    rule(d=>scriptGuard===undefined||d.guard===undefined,'combined script and command guards require manual migration')
);

/** A script reference uses module (not generation's moduleDetails) in V2. */
function rewriteScriptText(text:string):string{
    return migrateTemplateText(text.replace(/\$\{packageDetails\.guards\./g,'${packageDetails.'),false)
        .replace(/\$\{moduleDetails(?=\.|\})/g,'${module');
}
function migrateGuard(v:DocumentValue,label:string):DocumentValue{
    if(typeof v==='boolean')return v;
    if(typeof v==='string')return rewriteScriptText(v);
    const d=requireDocumentObject(v,label);
    if(unsupportedFields(d,['value','default']).length||typeof d.value!=='string'||
        (d.default!==undefined&&typeof d.default!=='boolean'))throw Error(label+': unsupported guard');
    return {value:rewriteScriptText(d.value),...(d.default===undefined?{}:{default:d.default})};
}

/** Preserve the manager of the explicitly selected legacy script. The
 * standard V2 workflows still use pnpm. */
const rewriteWithManager=(legacyManager:string)=>(text:string):string=>{
    const rewritten=rewriteScriptText(text).replace(/\$\{packageManager\}/g,legacyManager);
    valueOrThrow(compileTextTemplate(rewritten));
    return rewritten;
};
function commandText(text:string,label:string):string{
    const translated=text==='js:process.cwd()'?'file:pwd':text.replace(/^file:mkdir(?=\()/,'file:mkDir');
    const executor=/^([a-zA-Z][\w-]*):/.exec(translated)?.[1];
    if(executor!==undefined&&!['shell','file'].includes(executor))throw Error(label+': unsupported legacy executor; migrate manually');
    if(executor==='file'&&/\$\{laobanDirectory\}/.test(translated))
        throw Error(label+': project-relative file operation needs manual migration (V2 file operations are working-directory relative)');
    return translated;
}
const referencesModule=(command:string,guard:DocumentValue|undefined)=>
    /\$\{module[.}]/.test(command)||guard!==undefined&&JSON.stringify(guard).includes('packageDetails');

interface CommandContext {
    readonly script:DocumentObject;
    readonly rewrite:(text:string)=>string;
}
function translateCommand({script,rewrite}:CommandContext,label:string,entry:DocumentValue):DocumentObject{
    const c=typeof entry==='string'?{command:entry}:requireDocumentObject(entry,label);
    if(unsupportedFields(c,commandFields).length)throw Error(label+': unsupported command fields');
    if(!nonBlank(c.command))throw Error(label+': expected command');
    requireValid(label,c,validateCommandFields(script.guard));
    const workspace=c.executionScope==='oncePerWorkSpace';
    const command=rewrite(commandText(c.command,label)),directory=c.directory,guard=c.guard??script.guard;
    if(directory!==undefined&&!nonBlank(directory))throw Error(label+': invalid directory');
    if(workspace&&referencesModule(command,guard))throw Error(label+': workspace command references module metadata');
    return {command,...(workspace?{scope:'workspace',singleton:true}:{}),
        ...(c.name===undefined?{}:{name:c.name}),
        ...(guard===undefined?{}:{guard:migrateGuard(guard,label)}),
        ...(directory===undefined?{}:{directory:rewrite(directory)}),
        ...(c.status===undefined?{}:{status:c.status}),
        ...(script.inLinksOrder===undefined?{}:{linksOrder:workspace?false:script.inLinksOrder})};
}

function translateScript(name:string,input:DocumentValue,legacyManager:string){
    const label='Legacy script '+name,d=requireDocumentObject(input,label);
    const unsupported=unsupportedFields(d,scriptFields);
    if(unsupported.length)throw Error(label+': unsupported fields '+unsupported.join(', '));
    if(!nonBlank(d.description)||!Array.isArray(d.commands)||!d.commands.length)throw Error(label+': expected description and commands');
    requireValid(label,d,validateScriptFields);
    const context:CommandContext={script:d,rewrite:rewriteWithManager(legacyManager)};
    const steps=d.commands.map((entry,i)=>translateCommand(context,label+' command '+(i+1),entry));
    const definition:DocumentObject={description:d.description,...(d.osGuard===undefined?{}:{osGuard:d.osGuard}),script:steps};
    return {definition,warnings:d.showShell?[label+': showShell not migrated']:[]};
}

export interface LegacyScriptTranslation {
    readonly selected:readonly string[];
    readonly migrated:DocumentObject;
    readonly warnings:readonly string[];
}
/** Translate only opted-in scripts, in selection order. The caller retains
 * authoritative V2 parser/resolver validation of the resulting definitions. */
export function translateLegacyScripts(scripts:DocumentObject,selection:string|undefined,
                                       reservedScripts:ReadonlySet<string>,legacyManager:string):LegacyScriptTranslation{
    const selected=selection===undefined?[]:selection.split(',').map(s=>s.trim());
    if(selected.some(s=>!s)||new Set(selected).size!==selected.length)throw Error('--scripts requires a comma-separated list of distinct legacy script names');
    const translated=selected.map(name=>{
        if(!Object.hasOwn(scripts,name))throw Error('Unknown legacy script: '+name);
        if(reservedScripts.has(name))throw Error('Legacy script '+name+' conflicts with a standard V2 command; use the V2 command or migrate manually under another name');
        return [name,translateScript(name,scripts[name]!,legacyManager)] as const;
    });
    return {selected,migrated:Object.fromEntries(translated.map(([name,r])=>[name,r.definition])),
        warnings:translated.flatMap(([,r])=>r.warnings)};
}
