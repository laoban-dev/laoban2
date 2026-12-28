import type {ComplexitySummary} from './index';

/** Additive denominators, not enforcement metrics. Keep them disjoint by
 * category/component and calculate rates only for presentation. */
export const complexitySize=(s:ComplexitySummary)=>({
    files:s.files,lines:s.lines,functions:s.functions,'react-functions':s.reactFunctions,
    'ordinary-functions':s.functions-s.reactFunctions
});
export const complexityRates=[
    {name:'if-statements',label:'IF / 100 LINES',denominator:'lines',unit:'/100 lines'},
    {name:'switch-statements',label:'SWITCH / 100 LINES',denominator:'lines',unit:'/100 lines'},
    {name:'file-length',label:'FILES >300 %',denominator:'files',unit:'%'},
    {name:'function-length',label:'FN >10 %',denominator:'ordinary-functions',unit:'%'},
    {name:'react-function-length',label:'REACT >30 %',denominator:'react-functions',unit:'%'},
    {name:'cyclomatic-complexity',label:'CC EXCESS / 100 FN',denominator:'functions',unit:'/100 functions'}
] as const;
export const perHundred=(count:number|undefined,size:number|undefined):number|null=>
    count===undefined||size===undefined||size<=0?null:count/size*100;
