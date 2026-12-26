import ts from 'typescript';
import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {SourceText} from '@laoban/source-analysis';

/** The same syntax-only parser for all source consumers. */
export function parseTypeScriptSource(source:SourceText):ErrorsOr<ts.SourceFile>{
    const file=ts.createSourceFile(source.file,source.text,ts.ScriptTarget.Latest,true);
    const diagnostics=(file as ts.SourceFile & {parseDiagnostics:readonly ts.Diagnostic[]}).parseDiagnostics;
    return diagnostics.length
        ?errors(...diagnostics.map(d=>source.file+': '+ts.flattenDiagnosticMessageText(d.messageText,' ')))
        :value(file);
}
