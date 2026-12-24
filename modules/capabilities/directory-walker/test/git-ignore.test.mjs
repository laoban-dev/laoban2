import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
const {parseIgnoreRules, parseKeepRules, ruleMatches, ruleCouldMatchBelow, matchesPattern}=require('../src/index');

const cases = [
    // All Haskell GitIgnoreSpec examples.
    ['comment and CRLF', '# comment\r\n*.log\r\n', false, 'nested/debug.log', 'ignore'],
    ['last match wins', '*.log\n!important.log', false, 'important.log', 'keep'],
    ['root anchored', '/secret.txt', false, 'nested/secret.txt', undefined],
    ['root anchored match', '/secret.txt', false, 'secret.txt', 'ignore'],
    ['directory only matches directory', 'cache/', true, 'nested/cache', 'ignore'],
    ['directory only does not match file', 'cache/', false, 'cache', undefined],
    ['anchored nested path', 'build/artifact', false, 'a/build/artifact', undefined],
    ['double star no directories', '**/package.yaml', false, 'package.yaml', 'ignore'],
    ['double star multiple directories', 'a/**/b', false, 'a/x/y/b', 'ignore'],
    ['trailing double star not parent', 'a/**', true, 'a', undefined],
    ['trailing double star descendants', 'a/**', false, 'a/x/y', 'ignore'],
    ['single star cannot cross slash', 'a/*/b', false, 'a/x/y/b', undefined],
    ['escaped comment', '\\#file', false, '#file', 'ignore'],
    ['escaped negation', '\\!file', false, '!file', 'ignore'],
    ['trim trailing spaces', 'abc  ', false, 'abc', 'ignore'],
    ['escaped trailing space', 'abc\\ ', false, 'abc ', 'ignore'],
    ['question mark and range', 'v[0-9]?.txt', false, 'v3a.txt', 'ignore'],
    ['negated range', 'v[!0-9].txt', false, 'va.txt', 'ignore'],
    // Additional Git wildmatch corner cases.
    ['leading spaces are literal', ' abc', false, 'abc', undefined],
    ['leading spaces match', ' abc', false, ' abc', 'ignore'],
    ['empty lines and comments', '\n#abc\n!\n/', false, 'abc', undefined],
    ['dot-prefixed names match wildcard', '*', false, '.gitkeep', 'ignore'],
    ['literal star', 'a\\*b', false, 'a*b', 'ignore'],
    ['literal question mark', 'a\\?b', false, 'a?b', 'ignore'],
    ['literal bracket', 'a\\[b', false, 'a[b', 'ignore'],
    ['unclosed bracket does not match', 'a[b', false, 'a[b', undefined],
    ['closing bracket class', '[]a]', false, ']', 'ignore'],
    ['POSIX digit class', 'a[[:digit:]]', false, 'a9', 'ignore'],
    ['POSIX negated alpha class', '[![:alpha:]]', false, '9', 'ignore'],
    ['caret negated range', 'v[^0-9]', false, 'va', 'ignore'],
    ['literal dash at end', '[ab-]', false, '-', 'ignore'],
    ['escaped dash', '[a\\-z]', false, 'm', undefined],
    ['case-sensitive', 'README', false, 'readme', undefined],
    ['anchored directory-only', '/cache/', true, 'nested/cache', undefined],
    ['multiple globstars', 'a/**/b/**/c', false, 'a/b/c', 'ignore'],
    ['question mark does not match empty', 'a?', false, 'a', undefined],
    ['literal backslash', 'a\\\\b', false, 'a\\b', 'ignore'],
    ['CRLF plus escaped trailing space', 'a\\ \r\n', false, 'a ', 'ignore'],
    ['BOM from editor', '\uFEFFfile', false, 'file', 'ignore'],
    ['repeated separators do not match', 'a//b', false, 'a/b', undefined],
    ['escaped slash', 'a\\/b', false, 'a/b', 'ignore'],
    ['three stars as whole component span directories', 'a/***/b', false, 'a/x/y/b', 'ignore'],
    ['Git question mark matches one UTF-8 byte', '?', false, 'é', undefined],
    ['two question marks match two UTF-8 bytes', '??', false, 'é', 'ignore'],
    ['literal unicode', 'café', false, 'café', 'ignore'],
    ['invalid named class', '[[:constructor:]]', false, 'a', undefined]
];
for (const [label, text, dir, path, expected] of cases) test(label, () => {
    assert.equal(parseIgnoreRules(text).filter(rule => ruleMatches(rule, dir, path)).at(-1)?.action, expected);
});
test('keep polarity and conservative anchored pruning', () => {
    assert.deepEqual(parseKeepRules('keep.txt\n!private.txt').map(r => r.action), ['keep', 'ignore']);
    const [rule] = parseKeepRules('/generated/review.txt');
    assert.equal(ruleCouldMatchBelow(rule, 'generated'), true);
    assert.equal(ruleCouldMatchBelow(rule, 'unrelated'), false);
    assert.equal(ruleCouldMatchBelow(parseKeepRules('**/review.txt')[0], 'anything/deep'), true);
    assert.equal(ruleCouldMatchBelow(parseKeepRules('/a/**')[0], 'a/deep'), true);
});
test('path matching remains bounded for repeated wildcard alternatives', () => {
    assert.equal(matchesPattern('a*'.repeat(200) + 'b', 'a'.repeat(500)), false);
});
