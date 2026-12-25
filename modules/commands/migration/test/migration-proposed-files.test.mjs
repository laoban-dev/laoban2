import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {win32} from 'node:path';

const require=createRequire(import.meta.url);
const {proposedProjectFiles}=require('../src/migration-proposed-files');
const {identifyLocalName}=require('@laoban/config-discovery');

test('proposed migration files retain the underlying filesystem identity for virtual and existing metadata',async()=>{
    const root='C:\\Repo',virtual=win32.join(root,'.laoban','New.yaml');
    const existing=win32.join(root,'.laoban','Existing.yaml');
    const canonicalReads=[],identityReads=[];
    const files={
        paths:{...win32,windowsIsAbsolute:win32.isAbsolute},canonicalPath:async path=>{canonicalReads.push(path);return path;},
        pathIdentity:path=>{identityReads.push(path);return path.toLowerCase();},
        inspect:async path=>path===existing?'file':undefined,
        readBytes:async()=>{throw Error('identity should not read content');}
    };
    const overlay=proposedProjectFiles(files,win32,root,[{path:'.laoban/New.yaml',bytes:new Uint8Array([1])}]);
    assert.deepEqual(await identifyLocalName(overlay,virtual),{value:virtual.toLowerCase()});
    assert.deepEqual(await identifyLocalName(overlay,existing),{value:existing.toLowerCase()});
    assert.deepEqual(canonicalReads,[existing]);
    assert.deepEqual(identityReads,[virtual,existing]);
});
