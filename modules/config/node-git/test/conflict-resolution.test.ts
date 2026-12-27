import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conflictLabels,mergeAppendedTests,mergeIncorporatedMembers} from '../src/conflict-resolution';

const testBase="import {test} from 'node:test';\n\ntest('existing',()=>{});\n";
const appendTest=(name:string,body='')=>"\ntest('"+name+"',()=>{"+body+"});\n";

test('append-only independent tests preserve order and both suffixes',()=>{
    const left=appendTest('left'),right=appendTest('right')+appendTest('another');
    assert.equal(mergeAppendedTests('example.test.ts',testBase,testBase+left,testBase+right),testBase+left+right);
});

for(const [name,base,left,right,path] of [
    ['same test name with different bodies',testBase,appendTest('same','console.log(1);'),appendTest('same','console.log(2);'),'example.test.ts'],
    ['duplicate pre-existing test name',testBase,appendTest('left'),appendTest('existing','console.log(2);'),'example.test.ts'],
    ['duplicate test name with options already present',"import {test} from 'node:test';\ntest('existing',{skip:true},()=>{});\n",appendTest('left'),appendTest('existing','console.log(2);'),'example.test.ts'],
    ['appended top-level helper',testBase,appendTest('left'),"\nconst helper=1;\n"+appendTest('right'),'example.test.ts'],
    ['dynamic incoming test title',testBase,appendTest('left'),"\ntest(String(2),()=>{});\n",'example.test.ts'],
    ['non-node test binding',"import {test} from 'another-library';\n",appendTest('left'),appendTest('right'),'example.test.ts'],
    ['production file',testBase,appendTest('left'),appendTest('right'),'example.ts'],
    ['duplicate in a single appended suffix',testBase,appendTest('left'),appendTest('right')+appendTest('right'),'example.test.ts'],
    ['invalid TypeScript in appended test',testBase,appendTest('left'),"\ntest('right',()=>{ const =; });\n",'example.test.ts'],
] as const)test('append-only rule refuses '+name,()=>{
    assert.equal(mergeAppendedTests(path,base,base+left,base+right),undefined);
});

test('append-only rule refuses either side changing previously existing statements',()=>{
    const current=testBase.replace("test('existing',()=>{});","test('existing',()=>{console.log('changed');});")+appendTest('current');
    const incoming=testBase+appendTest('incoming');
    assert.equal(mergeAppendedTests('example.test.ts',testBase,current,incoming),undefined);
    assert.equal(mergeAppendedTests('example.test.ts',testBase,incoming,current),undefined);
});

const decl=(name:string,line:string)=>'export interface '+name+' {\n'+line+'}\n';
const memberLine=(suffix='')=>'    subject?: string;'+suffix+'\n';
// Same diff3 record structure as Git's merge-file -p --diff3 output. The
// independent end-to-end cases still invoke that command, including one with
// an unrelated edit outside the conflicting region.
const conflict=(base:string,current:string,incoming:string)=>
    '<<<<<<< '+conflictLabels[0]+'\n'+current+'||||||| '+conflictLabels[1]+'\n'+base+
    '=======\n'+incoming+'>>>>>>> '+conflictLabels[2]+'\n';

test('incorporated optional members retain nonconflicting text in either direction',()=>{
    const base=memberLine(),short=memberLine(' report?: string;'),long=memberLine(' report?: string; integration?: boolean;');
    const before=decl('Delivery',base)+'\nexport const count=1;\n';
    const ours=decl('Delivery',short)+'\nexport const count=1;\n';
    const theirs=decl('Delivery',long)+'\nexport const count=2;\n';
    const merged=decl('Delivery',long)+'\nexport const count=2;\n';
    assert.equal(mergeIncorporatedMembers('declarations.ts',before,ours,theirs,
        decl('Delivery',conflict(base,short,long))+'\nexport const count=2;\n',1),merged);
    assert.equal(mergeIncorporatedMembers('declarations.ts',before,theirs,ours,
        decl('Delivery',conflict(base,long,short))+'\nexport const count=2;\n',1),merged);
});

for(const [name,base,current,incoming,owner] of [
    ['competing optional fields',memberLine(),memberLine(' report?: string;'),memberLine(' integration?: boolean;'),'Delivery'],
    ['changed types',memberLine(),memberLine(' report?: string;'),memberLine(' report?: string | number; integration?: boolean;'),'Delivery'],
    ['required member additions',memberLine(),memberLine(' report: string;'),memberLine(' report: string; integration?: boolean;'),'Delivery'],
    ['duplicate property',memberLine(),memberLine(' report?: string;'),memberLine(' report?: string; report?: number;'),'Delivery'],
    ['numeric prefix','    value?: 1;\n','    value?: 10;\n','    value?: 100;\n','Config'],
] as const)test('interface rule refuses '+name,()=>{
    assert.equal(mergeIncorporatedMembers('declarations.ts',decl(owner,base),decl(owner,current),decl(owner,incoming),
        decl(owner,conflict(base,current,incoming)),1),undefined);
});

test('interface rule refuses declarations other than an interface',()=>{
    const base="export const value='x';\n",current="export const value='xy';\n",incoming="export const value='xyz';\n";
    assert.equal(mergeIncorporatedMembers('declarations.ts',base,current,incoming,conflict(base,current,incoming),1),undefined);
});

test('interface rule rejects a missing region or an incorrect conflict count',()=>{
    const base=memberLine(),current=memberLine(' report?: string;'),incoming=memberLine(' report?: string; integration?: boolean;');
    const args=['declarations.ts',decl('Delivery',base),decl('Delivery',current),decl('Delivery',incoming)] as const;
    const diff3=decl('Delivery',conflict(base,current,incoming));
    assert.equal(mergeIncorporatedMembers(...args,diff3,2),undefined);
    assert.equal(mergeIncorporatedMembers(...args,diff3,0),undefined);
    assert.equal(mergeIncorporatedMembers(...args,diff3+'<<<<<<< unresolved\n',1),undefined);
});

test('interface rule must resolve every conflicting region, not just the first',()=>{
    const base=memberLine(),current=memberLine(' report?: string;'),incoming=memberLine(' report?: string; integration?: boolean;');
    const value='    value?: string;\n',left='    value?: string; current?: boolean;\n',right='    value?: string; incoming?: number;\n';
    const gap='\nexport const count=1;\n\n';
    assert.equal(mergeIncorporatedMembers('declarations.ts',
        decl('Delivery',base)+gap+decl('Other',value),
        decl('Delivery',current)+gap+decl('Other',left),
        decl('Delivery',incoming)+gap+decl('Other',right),
        decl('Delivery',conflict(base,current,incoming))+gap+decl('Other',conflict(value,left,right)),2),undefined);
});
