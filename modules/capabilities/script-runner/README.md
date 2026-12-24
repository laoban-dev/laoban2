# laoban-script-runner

Port of the Haskell invocation planner, with a pure planning boundary and an injected command visitor.

- `expandWorkspaceRequest` acquires selected module knowledge from a prepared workspace, expands the requested named or ad-hoc script and closes over applicable module prerequisites.
- `expandScriptComposition` resolves active references recursively. Compatible definitions, contributions and program dictionaries share a group; every concrete call occurrence has its own identity. Mixed scopes join by member: workspace steps execute once per compatible group, module steps once per member. Active recursive references are errors.
- `eligibility` checks OS before evaluating guards, then renders required command/directory/reference text. Skipped instances retain their identity and relationships. Missing or invalid active templates fail planning.
- `wireModuleLinks` connects equivalent module occurrences, including transparent intermediates, with labelled dependency reasons. `wireSingletonBarriers` adds explicit exclusivity fences using numeric authored occurrence order. A contradictory fence or multiple runnable singleton instances in a group fails validation.
- `normaliseExecutionPlan` validates all endpoints and cycles, contracts skipped nodes preserving reachability and reason provenance, optionally transitively reduces the graph, and produces a branded executable plan and topological generations. Reuses the graph and topological-sort libraries.
- `runExecutionPlan` interprets only that validated graph, using an injected asynchronous visitor. A hard failure blocks descendants; a soft failure still fails the invocation but releases dependants. Independent work continues. No filesystem or process concerns in the interpreter.

Planning does not invoke executors or mutate files. Real execution is deliberately single-worker at this stage, not a separate parallel scheduler. Status is retained as policy but is not recorded yet; make selection is not implemented. Multi-project discovery is deferred.

```sh
pnpm --filter laoban-script-runner test
```

Tests adapt the Haskell composition/graph/runner scenarios and exhaustively verify reachability preservation for all forward DAGs on five vertices and all skip masks (32,768 cases). See [CLI](../../cli/README.md#running-configured-scripts) and [script configuration](../../config/scripts/README.md).
