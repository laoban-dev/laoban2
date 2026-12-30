import type {DirectoryEntry, ReadDirectoryEntries, ReadTextFile} from '@laoban/filesystem';
import {parseIgnoreRules, parseKeepRules, ruleMatches, ruleCouldMatchBelow, matchesPattern} from './git-ignore';
import type {IgnoreRule, RuleAction} from './git-ignore';
export * from './git-ignore';

/** Core walker sees only portable paths relative to an injected root. */
export interface DirectoryContents { readonly files: readonly string[]; readonly directories: readonly string[] }
export type ReadDirectory = (relative: string) => Promise<DirectoryContents>;
export type FileSelector = (relative: string) => boolean;
export interface DirectoryDecision<R> {
    readonly keepFiles: readonly string[];
    readonly descendInto: readonly string[];
    readonly childRules: R;
}
export type DirectoryStrategy<R> = (rules: R, relative: string, contents: DirectoryContents) => Promise<DirectoryDecision<R>>;
const join = (parent: string, name: string) => parent ? parent + '/' + name : name;
export const allFiles: FileSelector = () => true;
export const matchingFileName = (name: string): FileSelector => path => path.split('/').at(-1) === name;
export const matchingPattern = (pattern: string): FileSelector => path => matchesPattern(pattern, path);
export function directoryContentsForWalking(entries: readonly DirectoryEntry[]): DirectoryContents {
    return {files: entries.filter(e => e.kind === 'file').map(e => e.name), directories: entries.filter(e => e.kind === 'directory').map(e => e.name)};
}
export const readDirectoryForWalking = (read: ReadDirectoryEntries): ReadDirectory => async path => directoryContentsForWalking(await read(path));
export const noFilter = async <R>(rules: R, _path: string, contents: DirectoryContents): Promise<DirectoryDecision<R>> =>
    ({keepFiles: contents.files, descendInto: contents.directories, childRules: rules});
export function observeDirectoryStrategy<R>(
    observe: (relative: string, contents: DirectoryContents, decision: DirectoryDecision<R>) => void | Promise<void>,
    strategy: DirectoryStrategy<R>
): DirectoryStrategy<R> {
    return async (rules, relative, contents) => {
        const decision = await strategy(rules, relative, contents);
        await observe(relative, contents, decision);
        return decision;
    };
}
export async function walkDirectory<R>(read: ReadDirectory, strategy: DirectoryStrategy<R>, selector: FileSelector, initialRules: R): Promise<string[]> {
    const pending = [{path: '', rules: initialRules}];
    const selected: string[] = [];
    while (pending.length) {
        const {path, rules} = pending.pop()!;
        const contents = await read(path);
        const decision = await strategy(rules, path, contents);
        for (const name of decision.keepFiles) {
            const file = join(path, name);
            if (selector(file)) selected.push(file);
        }
        for (const child of [...decision.descendInto].reverse())
            pending.push({path: join(path, child), rules: decision.childRules});
    }
    return selected;
}

interface ScopedRule { readonly scope: string; readonly rule: IgnoreRule }
export interface FilterRules {
    readonly git: readonly ScopedRule[];
    readonly ignore: readonly ScopedRule[];
    readonly keep: readonly ScopedRule[];
}
export const emptyRules: FilterRules = {git: [], ignore: [], keep: []};
function relativeTo(scope: string, path: string): string | undefined {
    if (!path || path === scope) return undefined;
    if (!scope) return path;
    return path.startsWith(scope + '/') ? path.slice(scope.length + 1) : undefined;
}
function ancestors(path: string): string[] {
    const result: string[] = [];
    for (let i = path.lastIndexOf('/'); i >= 0; i = path.lastIndexOf('/', i - 1)) result.push(path.slice(0, i));
    return result;
}
const withoutGit = (names: readonly string[]) => names.filter(n => n !== '.git');
function scopedMatches(scoped: ScopedRule, path: string, dir: boolean): boolean {
    const relative = relativeTo(scoped.scope, path);
    return relative !== undefined && ruleMatches(scoped.rule, dir, relative);
}
function decision(rules: readonly ScopedRule[], path: string, dir: boolean, inherit: boolean): RuleAction | undefined {
    const parents = inherit ? ancestors(path) : [];
    return [...rules].reverse().find(rule => scopedMatches(rule, path, dir) || parents.some(parent => scopedMatches(rule, parent, true)))?.rule.action;
}
function gitAllows(rules: FilterRules, file: string, dir: boolean): boolean {
    return decision(rules.git, file, dir, false) !== 'ignore' &&
        ancestors(file).every(parent => decision(rules.git, parent, true, false) !== 'ignore');
}
function projectAllows(rules: FilterRules, path: string, dir: boolean): boolean {
    const override = decision(rules.keep, path, dir, true) ?? decision(rules.ignore, path, dir, true);
    return override === undefined ? gitAllows(rules, path, dir) : override === 'keep';
}
function couldKeepBelow(rules: FilterRules, path: string): boolean {
    return [...rules.ignore, ...rules.keep].some(scoped => {
        const relative = relativeTo(scoped.scope, path);
        return scoped.rule.action === 'keep' && relative !== undefined && ruleCouldMatchBelow(scoped.rule, relative);
    });
}
async function readRules(read: ReadTextFile, path: string, contents: DirectoryContents, name: string,
                         parse: (text: string) => IgnoreRule[]): Promise<ScopedRule[]> {
    if (!contents.files.includes(name)) return [];
    return parse(await read(join(path, name))).map(rule => ({scope: path, rule}));
}
export const gitFilter = (read: ReadTextFile): DirectoryStrategy<FilterRules> => async (inherited, path, contents) => {
    const rules = {...inherited, git: [...inherited.git, ...await readRules(read, path, contents, '.gitignore', parseIgnoreRules)]};
    return {
        keepFiles: withoutGit(contents.files).filter(name => gitAllows(rules, join(path, name), false)),
        descendInto: withoutGit(contents.directories).filter(name => gitAllows(rules, join(path, name), true)),
        childRules: rules
    };
};
// Durable local application state is never project source, even under a keep rule.
const projectState=(path:string,name:string)=>path.split('/').at(-1)?.toLowerCase()==='.laoban'&&name.toLowerCase()==='state';
export const laobanFilter = (read: ReadTextFile): DirectoryStrategy<FilterRules> => async (inherited, path, contents) => {
    const rules: FilterRules = {
        git: [...inherited.git, ...await readRules(read, path, contents, '.gitignore', parseIgnoreRules)],
        ignore: [...inherited.ignore, ...await readRules(read, path, contents, '.laobanIgnore', parseIgnoreRules)],
        keep: [...inherited.keep, ...await readRules(read, path, contents, '.laobanKeep', parseKeepRules)]
    };
    return {
        keepFiles: withoutGit(contents.files).filter(name => !projectState(path,name)&&projectAllows(rules, join(path, name), false)),
        descendInto: withoutGit(contents.directories).filter(name => {
            if(projectState(path,name))return false;
            const child = join(path, name);
            return projectAllows(rules, child, true) || couldKeepBelow(rules, child);
        }),
        childRules: rules
    };
};
export const projectDefaults: FilterRules = {...emptyRules, git: parseIgnoreRules(
    ['node_modules/','.stack-work/','dist-newstyle/','.idea/',
        ...['config.yaml','workers/','sessions/','status/','profile/','results/','quality/','cache/',
            'state/','.history.lock','metrics-result.json','handover/'].map(path=>'**/.laoban/'+path)
    ].join('\n')).map(rule => ({scope: '', rule}))};

// A nested checkout or project is a boundary, including a worktree .git file.
export const isProjectMarker = (name:string):boolean => ['.git','.laoban'].includes(name.toLowerCase());

/** Haskell clean-empty contract. Relative paths, highest removable ancestors,
 * hidden entries do not count as visible content, pruned children are retained.
 * The root is never selected; nested Git and Laoban roots are protected. */
export async function findEmptyDirectories<R>(read:ReadDirectoryEntries,strategy:DirectoryStrategy<R>,initialRules:R):Promise<string[]>{
    type Plan={readonly removable:boolean;readonly paths:readonly string[]};
    const hidden=(name:string)=>name.startsWith('.');
    async function inspect(path:string,rules:R,root:boolean):Promise<Plan>{
        const entries=await read(path);
        if(!root&&entries.some(e=>isProjectMarker(e.name)))return {removable:false,paths:[]};
        const decision=await strategy(rules,path,directoryContentsForWalking(entries));
        const children:Plan[]=[];
        for(const e of entries){
            if(e.kind!=='directory'||hidden(e.name))continue;
            children.push(decision.descendInto.includes(e.name)?
                await inspect(join(path,e.name),decision.childRules,false):{removable:false,paths:[]});
        }
        // Even a hidden directory excluded by the strategy must not be
        // erased indirectly by choosing its parent.
        const pruned=entries.some(e=>e.kind==='directory'&&!decision.descendInto.includes(e.name));
        const removable=!root&&!pruned&&!entries.some(e=>e.kind!=='directory'&&!hidden(e.name))&&children.every(c=>c.removable);
        return {removable,paths:removable?[path]:children.flatMap(c=>c.paths)};
    }
    return [...(await inspect('',initialRules,true)).paths];
}

/** Signature of the existing project-walking operation, usable by callers independently of its implementation. */
export type WalkProjectFilesWith = (decorate: (strategy: DirectoryStrategy<FilterRules>) => DirectoryStrategy<FilterRules>, selector: FileSelector, root: string) => Promise<string[]>;
