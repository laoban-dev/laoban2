import {findWorkspaceRoot, workspaceMarker, discoverConfiguration} from '@laoban/config-discovery';
import type {LocalFileAccess, StructuredFileFormats} from '@laoban/config-discovery';
import {value, flatMapErrorsOr, flatMapErrorsOrK, makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {optionalDocument} from './project';
import {parseComponentDefinitions} from './components';
import {resolveDebtTypes, parseDebt} from './debt';
import type {DebtTypes, DebtKnowledge} from './debt';

async function loadDebtTypes(files: LocalFileAccess, file: string, formats: StructuredFileFormats): Promise<ErrorsOr<DebtTypes>> {
    try {
        if (await (files.inspectEntry ?? files.inspect)(file) === undefined) return value(new Map());
        return flatMapErrorsOr(await discoverConfiguration(files, file, formats), resolveDebtTypes);
    } catch (error) {
        return makeErrorFromException('Read debt types ' + file, error);
    }
}

/** The review vocabulary remains inspectable while an inventory is being repaired. */
export async function loadDebtVocabulary(files: LocalFileAccess, start: string, formats: StructuredFileFormats): Promise<ErrorsOr<DebtTypes>> {
    return flatMapErrorsOrK(await findWorkspaceRoot(files, start), root =>
        loadDebtTypes(files, workspaceMarker(files.paths,root, 'debt-types.yaml'), formats));
}

/** Debt review depends on authored workspace knowledge, not module discovery,
 * language tools, scripts or templates. Invalid debt cannot block ordinary builds. */
export async function loadDebt(files: LocalFileAccess, start: string, formats: StructuredFileFormats): Promise<ErrorsOr<DebtKnowledge>> {
    return flatMapErrorsOrK(await findWorkspaceRoot(files, start), async root => {
        const componentsFile = workspaceMarker(files.paths,root, 'components.yaml'), debtFile = workspaceMarker(files.paths,root, 'debt.yaml');
        return flatMapErrorsOrK(flatMapErrorsOr(await optionalDocument(files, componentsFile, false, formats),
            doc => parseComponentDefinitions(componentsFile, doc)), async components =>
            flatMapErrorsOrK(await loadDebtTypes(files, workspaceMarker(files.paths,root, 'debt-types.yaml'), formats), async types =>
                flatMapErrorsOr(await optionalDocument(files, debtFile, false, formats),
                    doc => parseDebt(debtFile, doc, components, types))));
    });
}
