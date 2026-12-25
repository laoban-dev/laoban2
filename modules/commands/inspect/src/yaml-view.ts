import {encodeDocument,isDocumentObject} from '@laoban/config-discovery';
import type {PathOperations,StructuredFileFormats} from '@laoban/config-discovery';
import {errors} from '@laoban/errors';
import type {Output} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';

/** All structured inspection views have an object at their root. Use the
 * injected codec and leave the command's layout and indentation to the caller. */
export function renderYamlView(paths:Pick<PathOperations,'extname'>,view:unknown,formats:StructuredFileFormats,error:Output):string{
    if(!isDocumentObject(view))return reportOutcome(errors('Expected a structured inspection object'),error);
    const bytes=reportOutcome(encodeDocument(paths,'view.yaml',view,formats),error);
    return new TextDecoder().decode(bytes);
}
