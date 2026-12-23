/** Pure Git-style rule matching over portable, slash-separated paths. */
export type RuleAction = 'ignore' | 'keep';
type Token = {kind: 'star' | 'any'} | {kind: 'char'; matches: (c: string) => boolean};
type Segment = {text: string; tokens: readonly Token[]};
export interface PathPattern {
    readonly anchored: boolean;
    readonly segments: readonly Segment[];
}
export interface IgnoreRule {
    readonly action: RuleAction;
    readonly directoryOnly: boolean;
    readonly pattern: PathPattern;
}
const opposite = (action: RuleAction): RuleAction => action === 'ignore' ? 'keep' : 'ignore';
const parts = (path: string) => path.split('/').filter(Boolean);
const literal = (char: string): Token => ({kind: 'char', matches: c => c === char});

const namedClasses: Record<string, RegExp> = {
    alnum: /^[A-Za-z0-9]$/, alpha: /^[A-Za-z]$/, blank: /^[ \t]$/,
    cntrl: /^[\x00-\x1f\x7f]$/, digit: /^[0-9]$/, graph: /^[\x21-\x7e]$/,
    lower: /^[a-z]$/, print: /^[\x20-\x7e]$/, punct: /^[!-/:-@[-`{-~]$/,
    space: /^[\t\n\v\f\r ]$/, upper: /^[A-Z]$/, xdigit: /^[0-9A-Fa-f]$/
};
type ClassMember = {char: string; escaped: boolean} | {matches: (c: string) => boolean};
function characterClass(text: string, start: number): {token: Token; end: number} | undefined {
    let i = start + 1;
    const negate = text[i] === '!' || text[i] === '^';
    if (negate) i++;
    const members: ClassMember[] = [];
    // A closing bracket at the beginning is literal.
    if (text[i] === ']') { members.push({char: ']', escaped: false}); i++; }
    while (i < text.length && text[i] !== ']') {
        if (text.startsWith('[:', i)) {
            const end = text.indexOf(':]', i + 2);
            if (end < 0) return undefined;
            const name = text.slice(i + 2, end);
            const re = Object.hasOwn(namedClasses, name) ? namedClasses[name] : undefined;
            if (!re) return undefined;
            members.push({matches: c => re.test(c)}); i = end + 2;
        } else if (text[i] === '\\' && i + 1 < text.length) {
            members.push({char: text[i + 1]!, escaped: true}); i += 2;
        } else { members.push({char: text[i]!, escaped: false}); i++; }
    }
    if (text[i] !== ']' || !members.length) return undefined;
    const predicates: ((c: string) => boolean)[] = [];
    for (let j = 0; j < members.length; j++) {
        const a = members[j]!, dash = members[j + 1], b = members[j + 2];
        if ('char' in a && dash && 'char' in dash && dash.char === '-' && !dash.escaped && b && 'char' in b) {
            const lo = a.char, hi = b.char;
            predicates.push(c => lo <= c && c <= hi); j += 2;
        } else predicates.push('char' in a ? c => c === a.char : a.matches);
    }
    return {token: {kind: 'char', matches: c => predicates.some(p => p(c)) !== negate}, end: i};
}
const utf8 = new TextEncoder();
const byteString = (text: string) => Array.from(utf8.encode(text), b => String.fromCharCode(b)).join('');
const isGlobstar = (segment: Segment) => /^\*{2,}$/.test(segment.text);
function compileSegment(text: string): Segment {
    text = byteString(text);
    const tokens: Token[] = [];
    for (let i = 0; i < text.length; i++) {
        const c = text[i]!;
        if (c === '*') { if (tokens.at(-1)?.kind !== 'star') tokens.push({kind: 'star'}); }
        else if (c === '?') tokens.push({kind: 'any'});
        else if (c === '\\') {
            if (i + 1 === text.length) return {text, tokens: [{kind: 'char', matches: () => false}]};
            tokens.push(literal(text[++i]!));
        } else if (c === '[') {
            const compiled = characterClass(text, i);
            if (!compiled) return {text, tokens: [{kind: 'char', matches: () => false}]};
            tokens.push(compiled.token); i = compiled.end;
        } else tokens.push(literal(c));
    }
    return {text, tokens};
}
function compilePath(text: string): PathPattern {
    // A quoted slash still separates components. Repeated interior separators
    // cannot match normalized relative paths.
    const components = text.replace(/^\//, '').split('/');
    const normalized = components.map((component, i) => {
        if (i === components.length - 1) return component;
        const trailing = component.match(/\\+$/)?.[0].length ?? 0;
        return trailing % 2 ? component.slice(0, -1) : component;
    });
    if (!text || normalized.some(c => !c)) return {anchored: true, segments: []};
    return {anchored: text.includes('/'), segments: normalized.map(compileSegment)};
}
function trimLine(line: string): string {
    let end = line.endsWith('\r') ? line.length - 1 : line.length;
    while (end && line[end - 1] === ' ') {
        let backslashes = 0;
        for (let i = end - 2; i >= 0 && line[i] === '\\'; i--) backslashes++;
        if (backslashes % 2) break;
        end--;
    }
    return line.slice(0, end);
}
function parseRules(text: string, defaultAction: RuleAction): IgnoreRule[] {
    const rules: IgnoreRule[] = [];
    for (const raw of text.replace(/^\uFEFF/, '').split('\n')) {
        const line = trimLine(raw);
        if (!line || line.startsWith('#')) continue;
        const negated = line.startsWith('!');
        const body = negated ? line.slice(1) : line;
        const directoryOnly = body.endsWith('/');
        const pattern = compilePath(directoryOnly ? body.slice(0, -1) : body);
        if (pattern.segments.length) rules.push({action: negated ? opposite(defaultAction) : defaultAction, directoryOnly, pattern});
    }
    return rules;
}
export const parseIgnoreRules = (text: string) => parseRules(text, 'ignore');
export const parseKeepRules = (text: string) => parseRules(text, 'keep');

/** Dynamic programming keeps even repeated stars polynomial, without regex backtracking. */
function matchSegment(segment: Segment, path: string): boolean {
    path = byteString(path);
    let states = new Uint8Array(path.length + 1); states[0] = 1;
    for (const token of segment.tokens) {
        const next = new Uint8Array(path.length + 1);
        if (token.kind === 'star') {
            next[0] = states[0]!;
            for (let i = 1; i <= path.length; i++) next[i] = states[i] || next[i - 1] ? 1 : 0;
        } else {
            for (let i = 1; i <= path.length; i++)
                if (states[i - 1] && (token.kind === 'any' || (token.kind === 'char' && token.matches(path[i - 1]!)))) next[i] = 1;
        }
        states = next;
    }
    return states[path.length] === 1;
}
function matchComponents(pattern: readonly Segment[], path: readonly string[], prefix = false): boolean {
    // For full matches, a final ** consumes at least one component (a/** excludes contents, not a).
    let states = new Uint8Array(path.length + 1); states[0] = 1;
    for (let j = 0; j < pattern.length; j++) {
        if (prefix && states[path.length]) return true;
        const seg = pattern[j]!, next = new Uint8Array(path.length + 1);
        if (isGlobstar(seg)) {
            const trailing = j === pattern.length - 1 && !prefix;
            if (!trailing) next[0] = states[0]!;
            for (let i = 1; i <= path.length; i++)
                next[i] = states[i - 1] || next[i - 1] || (!trailing && states[i]) ? 1 : 0;
        } else for (let i = 1; i <= path.length; i++)
            if (states[i - 1] && matchSegment(seg, path[i - 1]!)) next[i] = 1;
        states = next;
    }
    return states[path.length] === 1 && (!prefix || !!pattern.at(-1) && isGlobstar(pattern.at(-1)!));
}
function matches(pattern: PathPattern, path: string): boolean {
    const segments = parts(path);
    if (!segments.length) return false;
    if (pattern.anchored) return matchComponents(pattern.segments, segments);
    const segment = pattern.segments[0];
    return !!segment && matchSegment(segment, segments.at(-1)!);
}
export const ruleMatches = (rule: IgnoreRule, isDirectory: boolean, path: string) =>
    (!rule.directoryOnly || isDirectory) && matches(rule.pattern, path);
export const ruleCouldMatchBelow = (rule: IgnoreRule, path: string) =>
    !rule.pattern.anchored || matchComponents(rule.pattern.segments, parts(path), true);
// Prefix with trailing ** can match at any descendant even after consuming the directory.
export const matchesPattern = (pattern: string, path: string) => matches(compilePath(pattern), path);
