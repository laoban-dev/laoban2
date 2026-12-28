import {isDocumentObject,configurationReferences} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {nonBlank,parseModuleDependencies} from '@laoban/module-discovery';
import {combineValidators,validateMap} from '@laoban/validate';
import type {Validator} from '@laoban/validate';
import {migrationFindings} from './migration-evidence';

/** Null is a malformed field, not absence. Preserve legacy message text. */
const optionalObject=(key:string):Validator<DocumentObject>=>()=>doc=>
    doc[key]===undefined||isDocumentObject(doc[key])?[]:[key+' must be an object'];
const configFields=combineValidators(...['templates','scripts','properties','defaultEnv'].map(optionalObject));
const moduleIdentity:Validator<DocumentObject>=()=>doc=>
    nonBlank(doc.name)&&nonBlank(doc.template)?[]:['Expected non-empty name and template'];
const moduleFields=combineValidators(moduleIdentity,optionalObject('packageJson'),optionalObject('guards'));

export function validateLegacyConfig(path:string,doc:DocumentObject){
    return [
        ...migrationFindings('invalid-legacy-config',path,configurationReferences(doc)),
        ...migrationFindings('invalid-legacy-config',path,validateMap<DocumentObject,void>(path,configFields)(doc,()=>undefined))
    ];
}
export function validateLegacyModule(path:string,doc:DocumentObject){
    return [
        ...migrationFindings('invalid-legacy-module',path,validateMap<DocumentObject,void>(path,moduleFields)(doc,()=>undefined)),
        ...migrationFindings('invalid-legacy-module',path,parseModuleDependencies(path,doc))
    ];
}

/** The throwing conversion boundary retains the legacy diagnostic wording. */
export function requireDocumentObject(v:DocumentValue|undefined,label:string):DocumentObject{
    if(!isDocumentObject(v))throw Error(label+': expected object');
    return v;
}

export const optionalDocumentObject=(v:DocumentValue|undefined,label:string):DocumentObject=>
    v===undefined?{}:requireDocumentObject(v,label);
