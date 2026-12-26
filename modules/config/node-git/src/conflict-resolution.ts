// Deliberately small, language-aware rules. This module is loaded only after
// Git reports unresolved paths. It never executes code from the delivery.
import ts from 'typescript';

const parse=(path:string,text:string)=>{
    const source=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true);
    const diagnostics=(source as ts.SourceFile & {parseDiagnostics:readonly ts.Diagnostic[]}).parseDiagnostics;
    return diagnostics.length?undefined:source;
};
const validText=(text:string)=>!text.includes('\0')&&!text.includes('\r')&&!text.includes('\uFFFD')&&text.endsWith('\n');
const testsFile=(path:string)=>/\.(?:test|spec)\.(?:ts|mjs|js|cjs)$/.test(path);
const testName=(statement:ts.Statement)=>{
    if(!ts.isExpressionStatement(statement)||!ts.isCallExpression(statement.expression))return undefined;
    const call=statement.expression;
    if(!ts.isIdentifier(call.expression)||call.expression.text!=='test'||call.arguments.length!==2)return undefined;
    const [name,body]=call.arguments;
    return name&&body&&ts.isStringLiteral(name)&&name.text.trim()&&
        (ts.isArrowFunction(body)||ts.isFunctionExpression(body))&&ts.isBlock(body.body)?name.text:undefined;
};
const importsNodeTest=(source:ts.SourceFile)=>source.statements.some(statement=>{
    if(!ts.isImportDeclaration(statement)||!ts.isStringLiteral(statement.moduleSpecifier)||
        statement.moduleSpecifier.text!=='node:test'||statement.importClause?.isTypeOnly)return false;
    const clause=statement.importClause;
    if(clause?.name?.text==='test')return true;
    const bindings=clause?.namedBindings;
    return !!bindings&&ts.isNamedImports(bindings)&&bindings.elements.some(element=>
        !element.isTypeOnly&&element.name.text==='test'&&(element.propertyName?.text??'test')==='test');
});
/** Both versions must preserve the complete base, not merely append after a
 * matching hunk. Each appended statement must be an independent named test. */
export function mergeAppendedTests(path:string,base:string,current:string,incoming:string):string|undefined{
    if(!testsFile(path)||![base,current,incoming].every(validText)||
        !current.startsWith(base)||!incoming.startsWith(base)||current===base||incoming===base)return undefined;
    const original=parse(path,base),ours=parse(path,current),theirs=parse(path,incoming);
    if(!original||!ours||!theirs||!importsNodeTest(original))return undefined;
    const appended=(source:ts.SourceFile)=>{
        // Existing statements must be byte-identical, including their end.
        // A suffix which extends a previous statement is not a new test.
        const prefix=source.statements.slice(0,original.statements.length);
        if(prefix.length!==original.statements.length||prefix.some((statement,i)=>
            statement.end!==original.statements[i]!.end||statement.getText(source)!==original.statements[i]!.getText(original)))return undefined;
        const added=source.statements.slice(prefix.length);
        if(!added.length)return undefined;
        let offset=base.length;
        const names:string[]=[];
        for(const statement of added){
            const start=statement.getStart(source),name=testName(statement);
            if(start<offset||source.text.slice(offset,start).trim()||!name)return undefined;
            names.push(name);offset=statement.end;
        }
        return source.text.slice(offset).trim()?undefined:names;
    };
    const left=appended(ours),right=appended(theirs);
    if(!left||!right)return undefined;
    const existing=new Set<string>();
    for(const statement of original.statements){
        if(!ts.isExpressionStatement(statement)||!ts.isCallExpression(statement.expression))continue;
        const call=statement.expression,callee=call.expression;
        const testCall=ts.isIdentifier(callee)&&callee.text==='test'||
            ts.isPropertyAccessExpression(callee)&&ts.isIdentifier(callee.expression)&&callee.expression.text==='test';
        if(!testCall)continue;
        const name=call.arguments[0];
        if(!name||!ts.isStringLiteral(name))return undefined;
        existing.add(name.text);
    }
    const additions=[...left,...right];
    if(new Set(additions).size!==additions.length||additions.some(name=>existing.has(name)))return undefined;
    const merged=current+incoming.slice(base.length);
    return parse(path,merged)?merged:undefined;
}

type Member=ts.PropertySignature & {name:ts.Identifier};
const namedProperties=(declaration:ts.InterfaceDeclaration):readonly Member[]|undefined=>{
    const members:Member[]=[];
    for(const member of declaration.members){
        if(!ts.isPropertySignature(member)||!ts.isIdentifier(member.name))return undefined;
        members.push(member as Member);
    }
    return new Set(members.map(member=>member.name.text)).size===members.length?members:undefined;
};
interface Region {readonly owner:string;readonly members:readonly Member[];readonly source:ts.SourceFile}
const memberRegion=(source:ts.SourceFile,fragment:string):Region|undefined=>{
    if(!fragment.trim())return undefined;
    const offset=source.text.indexOf(fragment);
    if(offset<0||source.text.indexOf(fragment,offset+1)>=0)return undefined;
    const start=offset+fragment.length-fragment.trimStart().length,end=offset+fragment.trimEnd().length;
    for(const declaration of source.statements.filter(ts.isInterfaceDeclaration)){
        if(start<declaration.members.pos||end>declaration.members.end)continue;
        if(source.statements.filter(statement=>ts.isInterfaceDeclaration(statement)&&statement.name.text===declaration.name.text).length!==1)return undefined;
        const properties=namedProperties(declaration);
        if(!properties)return undefined;
        const members=properties.filter(member=>member.getStart(source)<end&&member.end>start);
        if(!members.length||members[0]!.getStart(source)!==start||members.at(-1)!.end!==end)return undefined;
        return {owner:declaration.name.text,members,source};
    }
    return undefined;
};
const incorporates=(prefix:Region,whole:Region)=>prefix.owner===whole.owner&&prefix.members.length<whole.members.length&&
    prefix.members.every((member,i)=>member.getText(prefix.source)===whole.members[i]!.getText(whole.source))&&
    whole.members.slice(prefix.members.length).every(member=>!!member.questionToken&&!!member.type);

export const conflictLabels=['LAOBAN CURRENT','LAOBAN BASE','LAOBAN INCOMING'] as const;
const markers=/^(?:<<<<<<<|\|\|\|\|\|\|\||=======|>>>>>>>)/m;
export const interfaceConflictEligible=(path:string,...texts:string[])=>/\.ts$/.test(path)&&
    !/\.d\.ts$/.test(path)&&texts.every(text=>validText(text)&&!markers.test(text));
/** Git supplies the nonconflicting text. Resolve only conflicting regions of
 * one named interface in which both sides added optional members and one side
 * includes ALL the other's additions, verbatim and in order. */
export function mergeIncorporatedMembers(path:string,base:string,current:string,incoming:string,diff3:string,conflicts:number):string|undefined{
    if(!interfaceConflictEligible(path,base,current,incoming)||conflicts<1)return undefined;
    const original=parse(path,base),ours=parse(path,current),theirs=parse(path,incoming);
    if(!original||!ours||!theirs)return undefined;
    const groups=/^<<<<<<< LAOBAN CURRENT\n([\s\S]*?)^\|\|\|\|\|\|\| LAOBAN BASE\n([\s\S]*?)^=======\n([\s\S]*?)^>>>>>>> LAOBAN INCOMING\n/gm;
    let count=0,unresolved=false;
    const owners=new Set<string>();
    const merged=diff3.replace(groups,(whole:string,left:string,ancestor:string,right:string)=>{
        const b=memberRegion(original,ancestor),l=memberRegion(ours,left),r=memberRegion(theirs,right);
        if(!b||!l||!r||!incorporates(b,l)||!incorporates(b,r)||
            !left.startsWith(ancestor.trimEnd())||!right.startsWith(ancestor.trimEnd())){
            unresolved=true;return whole;
        }
        const longer=incorporates(l,r)&&right.startsWith(left.trimEnd())?right:
            incorporates(r,l)&&left.startsWith(right.trimEnd())?left:undefined;
        if(!longer){unresolved=true;return whole;}
        count++;owners.add(b.owner);return longer;
    });
    if(unresolved||count!==conflicts||markers.test(merged))return undefined;
    const source=parse(path,merged);
    if(!source)return undefined;
    for(const owner of owners){
        const declarations=source.statements.filter((statement):statement is ts.InterfaceDeclaration=>
            ts.isInterfaceDeclaration(statement)&&statement.name.text===owner);
        if(declarations.length!==1||!namedProperties(declarations[0]!))return undefined;
    }
    return merged;
}
