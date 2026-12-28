import ts from 'typescript';
import {mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {BranchFact,FileComplexity,FunctionComplexity,Point,SourceText} from '@laoban/source-analysis';
import {parseTypeScriptSource} from './parse-source';

type FunctionNode=ts.FunctionDeclaration|ts.FunctionExpression|ts.ArrowFunction|ts.MethodDeclaration|
    ts.ConstructorDeclaration|ts.GetAccessorDeclaration|ts.SetAccessorDeclaration;
const isFunction=(node:ts.Node):node is FunctionNode=>
    ts.isFunctionDeclaration(node)||ts.isFunctionExpression(node)||ts.isArrowFunction(node)||ts.isMethodDeclaration(node)||
    ts.isConstructorDeclaration(node)||ts.isGetAccessorDeclaration(node)||ts.isSetAccessorDeclaration(node);

function functionName(node:FunctionNode,file:ts.SourceFile):string{
    if(ts.isConstructorDeclaration(node))return 'constructor';
    if('name' in node&&node.name)return node.name.getText(file);
    const parent=node.parent;
    return ts.isVariableDeclaration(parent)||ts.isPropertyAssignment(parent)?parent.name.getText(file):
        ts.isFunctionDeclaration(node)?'<default>':'<anonymous>';
}

/** A JSX-producing function is a React candidate, not a type-level proof.
 * Inspect own return expressions, not nested callbacks or unrelated JSX. */
function producesJsx(node:ts.Node):boolean{
    if(ts.isJsxElement(node)||ts.isJsxSelfClosingElement(node)||ts.isJsxFragment(node))return true;
    if(ts.isParenthesizedExpression(node)||ts.isAsExpression(node)||ts.isSatisfiesExpression(node))return producesJsx(node.expression);
    if(ts.isConditionalExpression(node))return producesJsx(node.whenTrue)||producesJsx(node.whenFalse);
    if(ts.isBinaryExpression(node)&&[ts.SyntaxKind.AmpersandAmpersandToken,ts.SyntaxKind.BarBarToken,ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind))
        return producesJsx(node.left)||producesJsx(node.right);
    return false;
}
function returnsJsx(body:ts.ConciseBody):boolean{
    if(!ts.isBlock(body))return producesJsx(body);
    const visit=(node:ts.Node):boolean|undefined=>{
        if(isFunction(node))return undefined;
        if(ts.isReturnStatement(node))return node.expression&&producesJsx(node.expression)?true:undefined;
        return ts.forEachChild(node,visit);
    };
    return ts.forEachChild(body,visit)===true;
}

/** Mark physical lines containing parsed tokens, not comments/blank lines.
 * Use parser token ranges (including template and JSX text) instead of a
 * regex that would confuse strings, regex literals or comments with code. */
function codeLinePrefix(file:ts.SourceFile):readonly number[]{
    const lines=file.text.split(/\r\n|\r|\n|\u2028|\u2029/);
    const marked=lines.map(()=>0);
    const visit=(node:ts.Node):void=>{
        if(ts.isJSDoc(node))return;
        const children=node.getChildren(file);
        if(children.length){children.forEach(visit);return;}
        if(node.kind===ts.SyntaxKind.SyntaxList||node.kind===ts.SyntaxKind.SourceFile)return;
        const start=node.getStart(file),end=node.getEnd();
        if(end<=start)return;
        const first=file.getLineAndCharacterOfPosition(start).line,last=file.getLineAndCharacterOfPosition(end-1).line;
        for(let i=first;i<=last;i++)if(lines[i]?.trim())marked[i]=1;
    };
    visit(file);
    const prefix=[0];
    for(const line of marked)prefix.push(prefix[prefix.length-1]!+line);
    return prefix;
}

const decisionKinds=new Set<ts.SyntaxKind>([
    ts.SyntaxKind.IfStatement,ts.SyntaxKind.ConditionalExpression,
    ts.SyntaxKind.ForStatement,ts.SyntaxKind.ForInStatement,ts.SyntaxKind.ForOfStatement,
    ts.SyntaxKind.WhileStatement,ts.SyntaxKind.DoStatement,ts.SyntaxKind.CatchClause,ts.SyntaxKind.CaseClause
]);
const shortCircuitKinds=new Set<ts.SyntaxKind>([
    ts.SyntaxKind.AmpersandAmpersandToken,ts.SyntaxKind.BarBarToken,ts.SyntaxKind.QuestionQuestionToken,
    ts.SyntaxKind.AmpersandAmpersandEqualsToken,ts.SyntaxKind.BarBarEqualsToken,ts.SyntaxKind.QuestionQuestionEqualsToken
]);
/** Count decisions, not the switch itself or its default. Optional access,
 * implicit exceptions and default initialisers are outside this syntax metric. */
const isCyclomaticDecision=(node:ts.Node)=>decisionKinds.has(node.kind)||
    ts.isBinaryExpression(node)&&shortCircuitKinds.has(node.operatorToken.kind);

function measure(file:ts.SourceFile):FileComplexity{
    const prefix=codeLinePrefix(file);
    const point=(position:number):Point=>{
        const p=file.getLineAndCharacterOfPosition(position);
        return {line:p.line+1,column:p.character+1};
    };
    const functions:FunctionComplexity[]=[],branches:BranchFact[]=[];
    const counts:{ifStatements:number;switchStatements:number;cyclomaticComplexity:number}[]=[];
    const visit=(node:ts.Node,owner:number|undefined):void=>{
        let current=owner;
        if(isFunction(node)&&node.body){
            const start=point(node.getStart(file)),endLine=point(node.getEnd()-1).line;
            const name=functionName(node,file);
            current=functions.length;
            functions.push({...start,name,endLine,lines:prefix[endLine]!-prefix[start.line-1]!,
                react:(/^[A-Z]/.test(name)||name==='<default>')&&returnsJsx(node.body),ifStatements:0,switchStatements:0,cyclomaticComplexity:1});
            counts.push({ifStatements:0,switchStatements:0,cyclomaticComplexity:1});
        }
        const count=current===undefined?undefined:counts[current];
        if(count&&isCyclomaticDecision(node))count.cyclomaticComplexity++;
        if(ts.isIfStatement(node)||ts.isSwitchStatement(node)){
            const kind=ts.isIfStatement(node)?'if':'switch';
            branches.push({...point(node.getStart(file)),kind,...(current===undefined?{}:{functionIndex:current})});
            if(count)count[kind==='if'?'ifStatements':'switchStatements']++;
        }
        ts.forEachChild(node,child=>visit(child,current));
    };
    visit(file,undefined);
    return {file:file.fileName,lines:prefix[prefix.length-1]!,ifStatements:branches.filter(b=>b.kind==='if').length,
        switchStatements:branches.filter(b=>b.kind==='switch').length,functions:functions.map((fn,i)=>({...fn,...counts[i]})),branches};
}

export function typescriptComplexitySource(source:SourceText):ErrorsOr<FileComplexity>{
    return mapErrorsOr(parseTypeScriptSource(source),measure);
}
