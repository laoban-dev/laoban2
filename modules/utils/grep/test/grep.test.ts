import {compileGrep} from '../src';
import {valueOrThrow as ok} from '@laoban/errors';
import {test} from 'node:test';
import assert from 'node:assert/strict';


const field=(pattern: string,operation: string,extra: object={})=>({pattern,operation,...extra});
test('construct nested report objects, count, capture, convert and scale',()=>{
    const query=ok(compileGrep({
        status:field('^error','none'),errors:field('^error','lines'),
        'metrics.errors':field('^error','count'),'profile.durationMs':field('^Time: ([0-9.]+)s$','single',{group:1,type:'number',scale:1000}),
        'metrics.files':field('^Files: ([0-9]+)$','single',{group:1,type:'number'})
    }));
    assert.deepEqual(ok(query('Files: 3\r\nerror x\r\nerror y\r\nTime: 1.25s\r\n')),
        {status:false,errors:['error x','error y'],metrics:{errors:2,files:3},profile:{durationMs:1250}});
    assert.deepEqual(ok(query('Files: 0\nTime: 0s')), {status:true,errors:[],metrics:{errors:0,files:0},profile:{durationMs:0}});
    assert.ok('errors' in query('Files: 0'));assert.ok('errors' in query('Files: 0\nTime: 1s\nTime: 2s'));
});
test('reject invalid specifications, captures, numbers and object collisions',()=>{
    for(const spec of [{},{a:field('[','count')},{a:field('x','bad')},{a:field('x','count',{group:1})},{a:field('x','single',{scale:3})},
        {a:field('x','count'),'a.b':field('x','count')},{'a.__proto__.polluted':field('x','count')}])assert.ok('errors' in compileGrep(spec));
    for(const [pattern,text,extra] of [['x','x',{group:1}],['(.*)','not a number',{group:1,type:'number'}],['(.*)','1e999',{group:1,type:'number'}]] as const)
        assert.ok('errors' in ok(compileGrep({x:field(pattern,'single',extra)}))(text));
});
test('algebraic laws: counts add, matching lines concatenate, none is identity and exists is disjunction',()=>{
    const q=ok(compileGrep({count:field('^A','count'),lines:field('^A','lines'),none:field('^A','none'),exists:field('^A','exists')}));
    const samples=['','A','B','A\nB','A\nA','B\nA\nB'];
    for(const a of samples)for(const b of samples){
        const x=ok(q(a)),y=ok(q(b)),z=ok(q([a,b].filter(Boolean).join('\n')));
        assert.ok(typeof x.count === "number" && typeof y.count === "number");
        assert.ok(Array.isArray(x.lines) && Array.isArray(y.lines));
        assert.deepEqual(z,{count:x.count+y.count,lines:[...x.lines,...y.lines],none:x.none&&y.none,exists:x.exists||y.exists});
        assert.deepEqual(ok(q(a)),x); // reusable query, no state
    }
});
