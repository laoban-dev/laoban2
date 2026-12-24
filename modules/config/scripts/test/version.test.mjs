import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {releaseVersion,bumpVersion}=createRequire(import.meta.url)('../src/version');
test('release versions accept SemVer, reject malformed or ambiguous numeric identifiers',()=>{
    for(const v of ['0.0.0','2.0.0-alpha.1','1.2.3+001','1.0.0-0.abc-01','99999999999999999999.0.0'])assert.equal(releaseVersion(v).value,v);
    for(const v of ['','1','1.2','01.1.1','1.2.3-01','v1.2.3','1.2.3-','1.2.3+','1.2.3\n','1.2.3-foo..bar',' 1.2.3'])assert.ok(releaseVersion(v).errors,v);
});
test('major, minor and patch increments reset lower components and strip suffixes',()=>{
    for(const [mode,expected] of [['patch','1.2.4'],['minor','1.3.0'],['major','2.0.0']]){
        assert.equal(bumpVersion('1.2.3-rc.1+build',mode).value,expected);
        assert.equal(bumpVersion('1.2.3',mode).value,expected);
    }
    for(let a=0;a<5;a++)for(let b=0;b<5;b++)for(let c=0;c<5;c++){
        const v=[a,b,c].join('.');
        assert.equal(bumpVersion(v,'patch').value,[a,b,c+1].join('.'));
        assert.equal(bumpVersion(v,'minor').value,[a,b+1,0].join('.'));
        assert.equal(bumpVersion(v,'major').value,[a+1,0,0].join('.'));
    }
    assert.equal(bumpVersion('9007199254740992.0.0','major').value,'9007199254740993.0.0');
});
