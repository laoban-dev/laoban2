import ts from 'typescript';
import {localSymbols,nodeGlobals,nodeGlobalNames} from './node-globals';
import {isBuiltin} from 'node:module';
import {object} from '@laoban/architecture';
import type {ArchitectureModule, ClassFact, DependencyFact, ImportFact, LanguageAcquirer, Scope, SourceFacts, SourceText} from '@laoban/architecture';
import {errors, value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';

/** Acquisition is deliberately limited to authoritative authored dependency maps. */
export const typescriptDependencyFields = {
    production:['contributions','package.json','dependencies'],
    peer:['contributions','package.json','peerDependencies']
} as const;
export function typescriptDependencies(module:ArchitectureModule):ErrorsOr<DependencyFact[]>{
    const dependencies:DependencyFact[]=[],problems:string[]=[];
    for(const [scope,path] of Object.entries(typescriptDependencyFields)){
        let current:unknown=module.authored;
        for(const field of path){
            if(current===undefined)break;
            if(!object(current)){problems.push(module.file+': expected object at '+path.join('.'));current=undefined;break;}
            current=Object.hasOwn(current,field)?current[field]:undefined;
        }
        if(current===undefined)continue;
        if(!object(current)){problems.push(module.file+': expected dependency map at '+path.join('.'));continue;}
        for(const [name,version] of Object.entries(current)){
            if(!name.trim()||typeof version!=='string'||!version.trim())
                problems.push(module.file+': invalid dependency '+name+' at '+path.join('.'));
            else dependencies.push({name,scope:scope as Scope});
        }
    }
    return problems.length?errors(...new Set(problems)):value(dependencies);
}
export function typescriptSourceFile(file:string):boolean{
    const parts=file.split('/');
    return /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file)&&!(/\.d\.[cm]?ts$/i.test(file))&&
        !parts.some(p=>['test','tests','__tests__','test-support','node_modules','dist','coverage','.laoban','.git'].includes(p.toLowerCase()))&&
        !/\.(test|spec)\.[^.]+$/i.test(file);
}
function packageName(specifier:string):string|undefined{
    if(specifier.startsWith('.')||specifier.startsWith('/')||specifier.startsWith('#'))return undefined;
    if(isBuiltin(specifier)||specifier.startsWith('node:'))return specifier;
    const parts=specifier.split('/');
    return specifier.startsWith('@')?parts.slice(0,2).join('/'):parts[0];
}
export function typescriptSource(source:SourceText):ErrorsOr<SourceFacts>{
    const file=ts.createSourceFile(source.file,source.text,ts.ScriptTarget.Latest,true);
    // The parser records syntax diagnostics on the source file. No type checking
    // or module loading is necessary. Ambient references use lexical binding only.
    const diagnostics=(file as ts.SourceFile & {parseDiagnostics:readonly ts.Diagnostic[]}).parseDiagnostics;
    if(diagnostics.length)return errors(...diagnostics.map(d=>source.file+': '+ts.flattenDiagnosticMessageText(d.messageText,' ')));
    const classes:ClassFact[]=[],imports:ImportFact[]=[];
    // Bind only candidate files, avoiding a compiler program for ordinary sources.
    function hasAmbientCandidate(node:ts.Node):boolean{
        return ts.isIdentifier(node)&&(nodeGlobalNames.has(node.text)||node.text==='globalThis')||
            ts.forEachChild(node,child=>hasAmbientCandidate(child)?true:undefined)===true;
    }
    const checker=hasAmbientCandidate(file)?localSymbols(file):undefined;
    const line=(node:ts.Node)=>file.getLineAndCharacterOfPosition(node.getStart(file)).line+1;
    const addImport=(node:ts.Node|undefined)=>{
        if(!node||!ts.isStringLiteralLike(node))return;
        const name=packageName(node.text);
        if(name)imports.push({name,builtin:isBuiltin(node.text)||node.text.startsWith('node:'),file:source.file,line:line(node)});
    };
    const visit=(node:ts.Node):void=>{
        if(ts.isClassDeclaration(node)||ts.isClassExpression(node))
            classes.push({file:source.file,line:line(node),name:node.name?.text??null,
                extendsImplementation:node.heritageClauses?.some(c=>c.token===ts.SyntaxKind.ExtendsKeyword)??false});
        if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node))addImport(node.moduleSpecifier);
        else if(ts.isImportEqualsDeclaration(node)&&ts.isExternalModuleReference(node.moduleReference))addImport(node.moduleReference.expression);
        else if(ts.isImportTypeNode(node)&&ts.isLiteralTypeNode(node.argument))addImport(node.argument.literal);
        else if(ts.isCallExpression(node)&&(node.expression.kind===ts.SyntaxKind.ImportKeyword||
            (ts.isIdentifier(node.expression)&&node.expression.text==='require')))addImport(node.arguments[0]);
        ts.forEachChild(node,visit);
    };
    visit(file);
    return value({classes,imports,globals:checker?nodeGlobals(file,checker):[]});
}
export const typescriptArchitecture:LanguageAcquirer={
    sourceFile:typescriptSourceFile,dependencies:typescriptDependencies,source:typescriptSource
};
