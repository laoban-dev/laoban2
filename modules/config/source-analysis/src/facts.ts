import type {ErrorsOr} from '@laoban/errors';
export interface SourceLocation {readonly file:string; readonly line:number}
export interface ClassFact extends SourceLocation {readonly name:string|null; readonly extendsImplementation:boolean}
export interface ImportFact extends SourceLocation {readonly name:string; readonly builtin:boolean}
/** A technology-specific ambient dependency, even without an import. */
export interface GlobalFact extends SourceLocation {readonly name:string}
export interface SourceFacts {
    readonly classes:readonly ClassFact[];
    readonly imports:readonly ImportFact[];
    /** Optional for languages which do not acquire ambient dependencies. */
    readonly globals?:readonly GlobalFact[];
}
export interface SourceText {readonly file:string; readonly text:string}

export interface LanguageSourceAnalyser<Facts> {
    readonly sourceFile:(moduleRelativeFile:string)=>boolean;
    readonly source:(source:SourceText)=>ErrorsOr<Facts>;
}
