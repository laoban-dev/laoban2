import type {JsonValue} from '@laoban/records';
export type BinaryOperator='|'|','|'//'|'or'|'and'|'=='|'!='|'<'|'<='|'>'|'>='|'+'|'-'|'*'|'/'|'%';
export type Field={readonly key:Expression;readonly value:Expression};
export type Expression=
    | {readonly kind:'identity'}
    | {readonly kind:'literal';readonly value:JsonValue}
    | {readonly kind:'index';readonly target:Expression;readonly key:Expression}
    | {readonly kind:'iterate';readonly target:Expression}
    | {readonly kind:'array';readonly body:Expression|null}
    | {readonly kind:'object';readonly fields:readonly Field[]}
    | {readonly kind:'negate';readonly operand:Expression}
    | {readonly kind:'binary';readonly op:BinaryOperator;readonly left:Expression;readonly right:Expression}
    | {readonly kind:'call';readonly name:string;readonly args:readonly Expression[]};

export const identity:Expression={kind:'identity'};
export const literal=(value:JsonValue):Expression=>({kind:'literal',value});
