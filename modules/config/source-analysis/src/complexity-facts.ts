import type {ErrorsOr} from '@laoban/errors';
import type {SourceText} from './facts';

export type SourceCategory='production'|'test';
export interface Point {readonly line:number;readonly column:number}
export interface BranchFact extends Point {
    readonly kind:'if'|'switch';
    /** Index in the enclosing file's functions array; absent at file scope. */
    readonly functionIndex?:number;
}
export interface FunctionComplexity extends Point {
    readonly name:string;
    readonly endLine:number;
    readonly lines:number;
    readonly react:boolean;
    /** One entry path plus directly owned syntactic decisions. */
    readonly cyclomaticComplexity:number;
    readonly ifStatements:number;
    readonly switchStatements:number;
}
export interface FileComplexity {
    readonly file:string;
    readonly lines:number;
    readonly ifStatements:number;
    readonly switchStatements:number;
    readonly functions:readonly FunctionComplexity[];
    readonly branches:readonly BranchFact[];
}
export interface ComplexityLanguage {
    readonly classify:(relativeFile:string)=>SourceCategory|undefined;
    readonly source:(source:SourceText)=>ErrorsOr<FileComplexity>;
}
