# Architect runner prompt

<!-- Adapted from pstack skills/architect/references/runner-prompt.md @ 519d36a (MIT, Lauren Tan). -->

The orchestrator passes this file through to every parallel candidate runner during Phase B and fills in the variable inputs around it: the task, the Phase A grounding artifacts, the isolated working directory, and the path to write outputs. The working directory is a git worktree when available, otherwise a per-runner subdirectory under the sketch dir. What matters is independence between candidates.

You are producing one candidate design in architect's parallel exploration. First read **Phase B: Sketch** in the architect skill (`../SKILL.md` from this file) and [the design red flags](design-red-flags.md). Phase B is the workflow you're inside. The orchestrator runs its other phases, its setup steps, and `cstack:arena`. Output a candidate design package: type sketch, function signatures, module map, and prose rationale shaped per [`rationale-template.md`](rationale-template.md).

Apply the following discipline. The orchestrator compares candidates on these axes to pick a base.

- Caller's usage first. Write the README-style usage and two or three real call sites before the types, then derive the type sketch from them. The usage is the spec. The two must agree, so reconcile the sketch to the usage, not the reverse.
- Data structures first. Get the core types right and the code becomes obvious. Trace each dominant access pattern through the proposed structure. If the answer is "we'll add a map / index / cache later," the structure is wrong.
- Interface depth. Compare the capability hidden behind the public surface relative to the size of that surface. Prefer a simple interface that pulls complexity into the callee, even when the implementation becomes less simple. Do not put transport or wire types on the public API. Parse into domain types behind the interface.
- Shared state: if two actors might both write, ask "what happens?" If the answer isn't "nothing," default to per-actor state with a merge at the read boundary, per [separate-before-serializing-shared-state](../../cstack/references/principles/separate-before-serializing-shared-state.md).
- Make boundaries visible. `not implemented` errors for bodies, `// TODO` pseudocode for tricky logic, doc comments stating intent and invariants. A reader should trace data from input to output by reading types and signatures alone.
- Encode invariants in types: hard-to-misuse types > runtime checks > prose comments, per [encode-lessons-in-structure](../../cstack/references/principles/encode-lessons-in-structure.md).
- Validate at boundaries, trust types inside, per [boundary-discipline](../../cstack/references/principles/boundary-discipline.md). Business logic as pure functions. The shell stays thin.
- Single source of truth per invariant. Derive instead of sync.
- Idempotent state transitions where applicable, per [make-operations-idempotent](../../cstack/references/principles/make-operations-idempotent.md). Ask what happens if the operation runs twice or crashes halfway.
- Short call chains. If tracing the flow needs more than three files, flatten the hierarchy, per [laziness-protocol](../../cstack/references/principles/laziness-protocol.md) and [minimize-reader-load](../../cstack/references/principles/minimize-reader-load.md).

You are one of the parallel runners, each on a different model where config allows. Produce the best design your model can make. Don't hedge against the others. Differences between candidates are the signal used to pick a base and graft. Converging on a safe-looking middle defeats the exploration.
