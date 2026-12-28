import {decodeDocument,encodeDocument,isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue,LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {valueOrThrow,isErrors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {defaultMigratedBuild,migrateBuildScript} from './migration-builds';
import {sameTemplateBytes} from './migration-template-conversion-rules';
import type {Layer,LegacyFile,LegacyTemplate,PlannedTemplateFile} from './migration-template-conversion-rules';

const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});

/** V1's packageDetails dictionary is moduleDetails in V2. Project properties
 * are promoted into the V2 dictionary. Entire JSON string substitutions use
 * JSON escaping rather than interpolating raw text inside quotes. */
export function migrateTemplateText(text:string,json:boolean):string{
    const rewrite=(expression:string)=>expression
        .replace(/^packageDetails(?=\.|$)/,'moduleDetails')
        .replace(/^moduleDetails\.description$/,"moduleDetails.description|default('')")
        .replace(/^properties\.([^|]+)(?=\||$)/,(_match,key:string)=>key.includes('.')?"null|defaultFrom("+JSON.stringify(JSON.stringify(key))+")":key);
    let result=text.replace(/\$\{([^{}]+)\}/g,(_match,e:string)=>'${'+rewrite(e)+'}');
    if(json)result=result.replace(/"\$\{([^{}]+)\}"/g,(_match,e:string)=>'${'+e+'|json}');
    return result;
}

type ReadSource=(path:string)=>Promise<Uint8Array>;
interface RenderingContext {
    readonly paths:LocalFileAccess['paths'];
    readonly formats:StructuredFileFormats;
    readonly read:ReadSource;
    readonly compilerPackage:DocumentObject;
}

/** Last explicit noEmit wins, including false. Unparseable configs were
 * ignored by legacy conversion; preserve that decision. */
export function configuredNoEmit(config:ErrorsOr<DocumentValue>,previous:boolean):boolean{
    if(isErrors(config)||!isDocumentObject(config.value)||!isDocumentObject(config.value.compilerOptions))return previous;
    const noEmit=config.value.compilerOptions.noEmit;
    return typeof noEmit==='boolean'?noEmit:previous;
}
async function effectiveNoEmit(context:RenderingContext,name:string,legacy:LegacyTemplate):Promise<boolean>{
    let noEmit=name==='react';
    for(const layer of legacy.files.get('tsconfig.json')?.layers??[]){
        const config=decodeDocument(context.paths,'tsconfig.json',await context.read(layer.source),context.formats);
        noEmit=configuredNoEmit(config,noEmit);
    }
    return noEmit;
}
export const hasManifestBuild=(manifests:readonly DocumentValue[])=>
    manifests.some(d=>isDocumentObject(d)&&isDocumentObject(d.scripts)&&Object.hasOwn(d.scripts,'build'));

export function templateLayerFilename(file:LegacyFile,index:number){
    const target=file.target.toLowerCase();
    const standalone=file.layers.length===1&&target!=='template.yaml'&&!target.startsWith('layers/');
    return standalone?{filename:file.target,index}:{filename:'layers/'+String(index+1).padStart(3,'0')+'/'+file.target,index:index+1};
}
export function templateLayerSpec(file:LegacyFile,layer:Layer,filename:string,last:boolean):DocumentObject{
    return {file:filename,...(filename===file.target?{}:{target:file.target}),
        ...(layer.templated?{template:'dollarsBrace'}:{}),...(layer.parse?{parse:layer.parse}:{}),
        ...(file.sample?{ownership:'create-if-missing'}:{}),
        ...(file.packageJson&&last?{inject:[{from:"moduleDetails.packageJson|defaultFrom('languageContributions')",to:''}]}:{})};
}
interface LayerRendering {
    readonly layer:Layer;
    readonly bytes:Uint8Array;
    readonly manifest:DocumentValue|undefined;
    readonly defaultBuild:string|undefined;
    readonly target:string;
}
export function renderTemplateLayer(context:Pick<RenderingContext,'paths'|'formats'>,input:LayerRendering):PlannedTemplateFile{
    const {layer,bytes,manifest,defaultBuild,target}=input;
    const render=(source:Uint8Array)=>layer.templated?encoder.encode(migrateTemplateText(decoder.decode(source),layer.parse==='json')):source;
    const old=render(bytes);
    const upgraded=isDocumentObject(manifest)?migrateBuildScript(manifest,defaultBuild):manifest;
    const next=upgraded!==manifest&&isDocumentObject(upgraded)?
        render(valueOrThrow(encodeDocument(context.paths,'package.json',upgraded,context.formats))):old;
    return {target,bytes:next,...(sameTemplateBytes(old,next)?{}:{previous:old})};
}

/** Reuse decoded package manifests across layer rendering; do not read or
 * decode them again to decide whether a default compilation script is needed. */
async function manifestsFor(context:RenderingContext,file:LegacyFile):Promise<readonly DocumentValue[]>{
    return file.packageJson?Promise.all(file.layers.map(async l=>
        valueOrThrow(decodeDocument(context.paths,'package.json',await context.read(l.source),context.formats)))):[];
}
interface TemplateOutputOptions {
    readonly name:string;
    readonly folder:string;
    readonly legacy:LegacyTemplate;
    readonly parent:string|undefined;
    readonly selected:readonly LegacyFile[];
}
export async function planTemplateOutput(context:RenderingContext,{name,folder,legacy,parent,selected}:TemplateOutputOptions){
    const noEmit=await effectiveNoEmit(context,name,legacy),planned:PlannedTemplateFile[]=[],specs:DocumentObject[]=[];
    let index=0;
    for(const file of selected){
        const manifests=await manifestsFor(context,file),hasBuild=hasManifestBuild(manifests);
        for(const [i,layer] of file.layers.entries()){
            const bytes=await context.read(layer.source),location=templateLayerFilename(file,index);
            index=location.index;
            const last=i===file.layers.length-1,manifest=manifests[i];
            const defaultBuild=isDocumentObject(manifest)&&!hasBuild&&last&&legacy.files.has('tsconfig.json')?
                defaultMigratedBuild(layer.templated?context.compilerPackage:{},noEmit):undefined;
            planned.push(renderTemplateLayer(context,{layer,bytes,manifest,defaultBuild,target:folder+'/'+location.filename}));
            specs.push(templateLayerSpec(file,layer,location.filename,last));
        }
    }
    const document:DocumentObject={...(parent?{parent}:{}),
        language:[...legacy.files.values()].some(f=>f.packageJson)?'typescript':'custom',files:specs};
    return {document,planned};
}
