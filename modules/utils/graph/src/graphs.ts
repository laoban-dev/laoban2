export interface GraphTC<Node> {
    displayString(n: Node): string
    children(n: Node): Node[]
}

export interface NamedGraphTC<Node> extends GraphTC<Node> {
    name(n: Node): string
}

/** Compatibility contract for evaluators that consume CEL expression text. */
export interface EvaluationGraphTC<Node> extends NamedGraphTC<Node> {
    cel(n: Node): string
}

export interface EvaluationData<Input, Acc, Variables> {
    input: Input
    acc: Acc
    variables: Variables
}

export interface AccumulatorTC<Data, Acc> {
    empty(): Acc
    acc(data: Data): Acc
    set<K extends keyof Acc>(data: Data, name: K, value: Acc[K]): boolean
}
export const makeAccumulatorTC = <Input, Acc, Variables>(
    empty: () => Acc
): AccumulatorTC<EvaluationData<Input, Acc, Variables>, Acc> => ({
    empty,
    acc: data => data.acc,
    set: (data, name, value) => {
        data.acc[name] = value
        return true
    }
})

export interface EvaluatorContext<Data, Acc> {
    accumulator: AccumulatorTC<Data, Acc>
}
export interface EvaluatorOptions {}

export interface NodeEvaluator<Node, Data> {
    /** Update the supplied accumulator and return whether dependants must execute. */
    evaluate(node: Node, data: Data): boolean
}

export interface GenerationEvaluator<Node, Data, PartialAcc> {
    evaluate(nodes: Node[], data: Data): PartialAcc
}

export interface GenerationsEvaluator<Node, Data, Acc> {
    evaluate(generations: Node[][], data: Data): Acc
}

/** Same materiality contract as NodeEvaluator, with asynchronous completion.
 * Independent nodes in a generation may execute concurrently. */
export interface AsyncNodeEvaluator<Node, Data> {
    evaluate(node: Node, data: Data): Promise<boolean>
}
