import {identifyAttention} from '../../src/attention-identification';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ignoredFailures,selectFailure,attentionActions} from '../../src/attention-actions';
import type {AttentionItem} from '../../src';
import type {ResolutionActivity} from '../../src/task-activity';

const first:AttentionItem={filename:'first.zip',number:17,session:'first',key:'review/first',thread:'review',title:'Review',attempt:1,revision:'a'.repeat(40),state:'rebase required'};
const second:AttentionItem={filename:'second.zip',number:42,session:'second',key:'migration/second',thread:'migration',title:'Migration',attempt:2,state:'check failed'};
const activity:ResolutionActivity={targetSession:'second',key:'migration/second',number:42,filename:'second.zip',copied:false,ignored:true,session:'ignored',started:null,completed:null};
const withReceipt=(i:AttentionItem,receipt:ResolutionActivity)=>{const row={...i};identifyAttention([row],[],[receipt]);return row;};
const view={items:[first,second,{...first,number:99,session:'ready',state:'ready'}],history:[{session:'second'},{session:'first'}]};

test('failure selection follows receipt history rather than input order',()=>{
    assert.equal(selectFailure(view,undefined),second);
    assert.equal(selectFailure(view,'-1'),first);
    assert.equal(selectFailure(view,'17'),first);
    assert.equal(selectFailure(view,'second'),second);
    for(const selector of ['-2','99','999999','0','x'])assert.throws(()=>selectFailure(view,selector),/No matching outstanding/);
    const ignored={...view,items:[first,withReceipt(second,activity)]};
    assert.equal(selectFailure(ignored,undefined),first);
    assert.throws(()=>selectFailure(ignored,'42'),/No matching outstanding/);
    const standalone={...second,session:'check',deliverySession:'second',state:'check inconclusive'};
    assert.equal(selectFailure({...view,items:[first,standalone]},undefined),standalone);
    const correction={...second,correction:{target:{number:42,key:second.key!,session:second.session!},response:{number:43,key:'review/fix',session:'fix',revision:'fixed'},failureSession:second.session!,failureIds:[]}};
    assert.equal(selectFailure({...view,items:[first,correction]},undefined),first);
    assert.deepEqual(view.items.slice(0,2),[first,second]);
});

test('ambiguous patch numbers and shared verification sessions require exact selection',()=>{
    const newer={...first,session:'newer',attempt:2};
    const sameNumber={...view,items:[first,newer]};
    assert.throws(()=>selectFailure(sameNumber,'17'),/Several outstanding sessions share patch #17/);
    assert.equal(selectFailure(sameNumber,'newer'),newer);
    const shared={...second,session:'first'};
    assert.throws(()=>selectFailure({...view,items:[first,shared]},'first'),/Several candidate deliveries share this check session/);
    assert.equal(selectFailure({...view,items:[first,shared]},'42'),shared);
});

test('bulk ignore validates every selector before returning any records',()=>{
    for(const [selector,diagnostic] of [
        ['17,999999',/No matching outstanding/],['17,',/positive patch numbers/],
        ['17,17',/Duplicate patch #17/],['17,x',/positive patch numbers/],
        ['17,-1',/positive patch numbers/],['17,99',/No matching outstanding/],
    ] as const)assert.throws(()=>ignoredFailures(view,selector),diagnostic);
    assert.deepEqual(ignoredFailures(view,'17, 42'),[
        {targetSession:'first',key:'review/first',number:17,task:'review',title:'Review',filename:'first.zip',attempt:1,revision:'a'.repeat(40),copied:false,ignored:true},
        {targetSession:'second',key:'migration/second',number:42,task:'migration',title:'Migration',filename:'second.zip',attempt:2,revision:undefined,copied:false,ignored:true},
    ]);
    assert.equal(ignoredFailures(view,'-1')[0]?.number,17);
    assert.equal(ignoredFailures(view,'second')[0]?.number,42);
    assert.deepEqual(attentionActions(view.items,[]).ignored,[]);
    assert.deepEqual(attentionActions(view.items,[]).needsResolution.map(a=>a.number),[17,42]);
});

test('automatic resolution skips a copied request but explicit selectors can replay it',()=>{
    const copied=withReceipt(second,{...activity,ignored:false,copied:true});
    const requested={...view,items:[first,copied]};
    assert.equal(selectFailure(requested,undefined),first);
    assert.equal(selectFailure(requested,'42'),copied);
    assert.equal(selectFailure(requested,'second'),copied);
    assert.equal(selectFailure(requested,'-1'),first);
    assert.equal(attentionActions(requested.items,[]).resolutionRequested[0]?.number,42);
    assert.throws(()=>selectFailure({...view,items:[copied]},undefined),/No matching outstanding/);
    assert.equal(selectFailure({...view,items:[withReceipt(copied,{...activity,ignored:false,copied:false})]},undefined)?.number,42);
});
