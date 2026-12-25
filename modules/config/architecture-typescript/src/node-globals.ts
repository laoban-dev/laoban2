import ts from 'typescript';
import type {GlobalFact} from '@laoban/architecture';

/** Node/CommonJS ambient names, not general ECMAScript or web-standard APIs.
 * NodeJS is included because type-only technology dependencies are also checked. */
export const nodeGlobalNames:ReadonlySet<string>=new Set([
    'process','Buffer','global','__dirname','__filename','require','module','exports',
    'setImmediate','clearImmediate','NodeJS'
]);

/** Bind this source in isolation. No library, project, filesystem or module
 * resolution: the checker is only used for local lexical name resolution. */
export function localSymbols(file:ts.SourceFile):ts.TypeChecker{
    const name=file.fileName;
    const host:ts.CompilerHost={
        getSourceFile:path=>path===name?file:undefined,
        getDefaultLibFileName:()=>'',writeFile:()=>{},
        getCurrentDirectory:()=>'',getDirectories:()=>[],
        fileExists:path=>path===name,readFile:path=>path===name?file.text:undefined,
        getCanonicalFileName:path=>path,useCaseSensitiveFileNames:()=>true,getNewLine:()=>'\n'
    };
    return ts.createProgram([name],{noLib:true,noResolve:true,allowJs:true,types:[]},host).getTypeChecker();
}

/** The checker may return an error symbol for an unresolved type, or synthesize
 * CommonJS exports from assignments in JS. Neither is a lexical declaration. */
export function isAmbientReference(checker:ts.TypeChecker,node:ts.Identifier):boolean{
    const symbol=ts.isShorthandPropertyAssignment(node.parent)
        ?checker.getShorthandAssignmentValueSymbol(node.parent):checker.getSymbolAtLocation(node);
    return !symbol?.declarations?.some(d=>!ts.isBinaryExpression(d)&&!ts.isPropertyAccessExpression(d));
}
function propertyName(node:ts.Node|undefined):string|undefined{
    return node&&(ts.isIdentifier(node)||ts.isStringLiteralLike(node))?node.text:undefined;
}
function globalReceiver(node:ts.Node,checker:ts.TypeChecker):boolean{
    return ts.isIdentifier(node)&&(node.text==='globalThis'||node.text==='global')&&isAmbientReference(checker,node);
}
/** Exclude names rather than values: obj.process, {process: x}, property
 * declarations, destructuring keys, import/export names and statement labels. */
function referenceName(node:ts.Identifier):boolean{
    const p=node.parent;
    if(ts.isPropertyAccessExpression(p)&&p.name===node||ts.isQualifiedName(p)&&p.right===node||
        ts.isBindingElement(p)&&p.propertyName===node||
        ts.isPropertyAssignment(p)&&p.name===node||
        (ts.isPropertyDeclaration(p)||ts.isPropertySignature(p)||ts.isMethodDeclaration(p)||
            ts.isMethodSignature(p)||ts.isGetAccessorDeclaration(p)||ts.isSetAccessorDeclaration(p))&&p.name===node||
        ts.isImportSpecifier(p)||ts.isExportSpecifier(p)||ts.isNamespaceImport(p)||
        ts.isLabeledStatement(p)&&p.label===node||
        (ts.isBreakStatement(p)||ts.isContinueStatement(p))&&p.label===node||
        ts.isJsxAttribute(p)&&p.name===node)return false;
    if((ts.isJsxOpeningElement(p)||ts.isJsxSelfClosingElement(p)||ts.isJsxClosingElement(p))&&
        p.tagName===node&&/^[a-z]/.test(node.text))return false;
    return true;
}

/** One finding per ambient name per file, at its first reference. Direct
 * qualified access and literal destructuring from globalThis/global are included;
 * dynamic keys and aliases are deliberately not resolved. */
export function nodeGlobals(file:ts.SourceFile,checker:ts.TypeChecker):GlobalFact[]{
    const found=new Map<string,GlobalFact>();
    const add=(name:string|undefined,node:ts.Node)=>{
        if(name&&nodeGlobalNames.has(name)&&!found.has(name))
            found.set(name,{name,file:file.fileName,line:file.getLineAndCharacterOfPosition(node.getStart(file)).line+1});
    };
    const visit=(node:ts.Node):void=>{
        if(ts.isPropertyAccessExpression(node)&&globalReceiver(node.expression,checker))
            add(node.name.text,node.name);
        else if(ts.isElementAccessExpression(node)&&globalReceiver(node.expression,checker)&&ts.isStringLiteralLike(node.argumentExpression))
            add(node.argumentExpression.text,node.argumentExpression);
        else if(ts.isQualifiedName(node)&&globalReceiver(node.left,checker))
            add(node.right.text,node.right);
        else if(ts.isVariableDeclaration(node)&&ts.isObjectBindingPattern(node.name)&&node.initializer&&globalReceiver(node.initializer,checker))
            for(const binding of node.name.elements)if(!binding.dotDotDotToken)
                add(propertyName(binding.propertyName??binding.name),binding.propertyName??binding.name);
        if(ts.isIdentifier(node)&&nodeGlobalNames.has(node.text)&&referenceName(node)&&isAmbientReference(checker,node))
            add(node.text,node);
        ts.forEachChild(node,visit);
    };
    visit(file);
    return [...found.values()].sort((a,b)=>a.line-b.line);
}
