/** Undefined means decline; every other value is a successful result. */
export interface NamedPartialFunction<I,O> {
    readonly name:string;
    readonly apply:(input:I)=>O|undefined;
}
export interface NamedAssessment<O> {
    readonly chain:string;
    readonly rule:string;
    readonly result:O;
}
export const namedWhen=<I,O>(name:string,matches:(input:I)=>boolean,result:(input:I)=>O):NamedPartialFunction<I,O>=>({
    name,apply:input=>matches(input)?result(input):undefined
});
/** First applicable rule wins. The remaining rules are not executed. */
export const namedChain=<I,O>(chain:string,rules:readonly NamedPartialFunction<I,O>[])=>(input:I):NamedAssessment<O>|undefined=>{
    for(const rule of rules){
        const result=rule.apply(input);
        if(result!==undefined)return {chain,rule:rule.name,result};
    }
};
