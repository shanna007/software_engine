# HumanEval benchmark data

- Dataset: [openai/human-eval](https://github.com/openai/human-eval), `data/HumanEval.jsonl.gz`.
- License: MIT.
- Local copy: 164 tasks (prompt, entry point, canonical solution, hidden tests).
- The benchmark runner is `scripts/bench-humaneval.mts`.

See the runner header for usage. The hidden official tests are written outside the
per-run worktree and invoked by the P3 gate command, so the model's file tools
cannot read them.
