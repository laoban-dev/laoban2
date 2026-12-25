import {loadDebt, loadDebtVocabulary, selectDebt} from '@laoban/module-discovery';
import type {DebtView, DebtSelection} from '@laoban/module-discovery';
import {errors} from '@laoban/errors';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome, runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import type {InspectCommandServices} from './index';

interface DebtOptions extends DebtSelection {
    readonly directory?: string;
    readonly json?: boolean;
    readonly summary?: boolean;
}
const count = (view: DebtView, component: string, type: string) =>
    view.findings.filter(f => f.component === component && f.type === type).length;
function debtSummary(view: DebtView) {
    const names = view.types.map(t => t.name);
    const rows = view.components.map(component => {
        const counts = names.map(type => count(view, component, type));
        return {component, counts: Object.fromEntries(names.map((type, i) => [type, counts[i]!])),
            total: counts.reduce((a, b) => a + b, 0)};
    });
    const totals = Object.fromEntries(names.map(type => [type, view.findings.filter(f => f.type === type).length]));
    return {rows, totals, total: view.findings.length};
}
function renderSummary(view: DebtView): string {
    const names = view.types.map(t => t.name);
    const summary = debtSummary(view);
    const rows = [['COMPONENT', ...names, 'TOTAL'], ...summary.rows.map(row =>
        [row.component, ...names.map(t => String(row.counts[t])), String(row.total)]),
        ['TOTAL', ...names.map(t => String(summary.totals[t])), String(summary.total)]];
    const widths = rows[0]!.map((_, i) => Math.max(...rows.map(r => r[i]!.length)));
    return rows.map(row => row.map((cell, i) => i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!)).join('  ')).join('\n');
}
const indent = (text: string): string => text.trim().split(/\r?\n/).map(s => '    ' + s).join('\n');
export function renderDebt(view: DebtView, summary = false): string {
    const head = 'Technical debt: ' + view.findings.length + ' finding(s)' +
        (view.excludedOutOfScope ? ' (' + view.excludedOutOfScope + ' out of scope excluded)' : '');
    if (summary) return head + '\n' + renderSummary(view) + '\n';
    const sections = view.components.flatMap(c => {
        const findings = view.findings.filter(f => f.component === c);
        if (!findings.length) return [];
        return ['\nComponent: ' + c, ...findings.map(f => [
            '  ' + f.id + ' [' + f.type + ']' +
                (view.types.find(t => t.name === f.type)?.inScope ? '' : ' (out of scope)') +
                (f.impact ? ' (impact: ' + f.impact + ')' : ''),
            indent(f.description),
            ...(f.evidence ? [indent('Evidence: ' + f.evidence)] : []),
            ...(f.resolution ? [indent('Resolution: ' + f.resolution)] : []),
            ...(f.affectedModules ? [indent('Modules: ' + f.affectedModules.join(', '))] : [])
        ].join('\n'))];
    });
    return [head, ...sections].join('\n') + '\n';
}
async function debtCommand(context: ExecutionContext, services: InspectCommandServices, options: DebtOptions, typesOnly = false): Promise<void> {
    const directory = options.directory ?? services.cwd();
    if (typesOnly) {
        if (options.component !== undefined || options.summary) reportOutcome(errors('Debt types lists vocabulary; --component and --summary select findings'), services.error);
        const types = reportOutcome(await loadDebtVocabulary(services.configFiles, directory, services.formats), services.error);
        const view = reportOutcome(selectDebt({types, components: [], findings: []}, {...options, includeOutOfScope: true}), services.error);
        context.output(options.json ? JSON.stringify(view.types, null, 2) + '\n' :
            ['Debt types:', ...view.types.map(t => t.name + (t.inScope ? '' : ' (out of scope)') + '\n' +
                indent(t.description) + (t.reason ? '\n' + indent('Reason: ' + t.reason) : ''))].join('\n') + '\n');
        return;
    }
    const knowledge = reportOutcome(await loadDebt(services.configFiles, directory, services.formats), services.error);
    const view = reportOutcome(selectDebt(knowledge, options), services.error);
    context.output(options.json ? JSON.stringify(options.summary ? {...view, summary: debtSummary(view)} : view, null, 2) + '\n' : renderDebt(view, options.summary));
}
export function registerDebtCommands<C>(cli: CliTypeclass<C>, root: C, services: InspectCommandServices): void {
    const debt = registerCommand(cli, root, {
        name: 'debt', description: 'Review known qualitative technical debt',
        options: [{flags:'-d, --directory <directory>', description:'Start workspace discovery here'},
            {flags:'--component <name>', description:'Select a declared component'},
            {flags:'--type <name>', description:'Select a debt type'},
            {flags:'--summary', description:'Show the component-by-type count matrix'},
            {flags:'--include-out-of-scope', description:'Include deferred findings'},
            {flags:'--json', description:'Emit structured findings and effective debt vocabulary'}],
        action: async (_args: [], options: DebtOptions) => runWithObservability(cli.options<GlobalOptions>(root), services.output,
            context => debtCommand(context, services, options))
    });
    registerCommand(cli, debt, {
        name: 'types', description: 'List effective debt types, including those out of scope',
        action: async () => runWithObservability(cli.options<GlobalOptions>(root), services.output,
            context => debtCommand(context, services, cli.options<DebtOptions>(debt), true))
    });
}
