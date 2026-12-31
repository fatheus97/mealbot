## Testing Standards
- Every PR must include tests for new/changed behavior
- Bug fixes start with a failing test that reproduces the bug
- Mock external services (LLM API, external APIs) in tests
- Don't test trivial code (plain models, third-party libs)
- Run tests before committing: docker compose exec backend pytest

## The map of workflows
The admin's "How it works" tab shows the owner what is built, step by step, and what was
measured about it. It is only as true as the two lists it draws, so in the same PR:

- a step added, changed or removed goes into `backend/app/core/workflows.py` (CI only
  notices a function or a file that is gone, not a sentence that became wrong);
- a result measured on the real model, a before and after, goes into
  `backend/app/core/workflow_evals.py`. "Before" is what was live, never a draft of
  the same PR. No production numbers and no money there, the repo is public.

## Recorded answers of the AI
`tests/test_replay.py` runs our rules over answers a model gave once (`backend/evals/recordings`)
and compares the numbers with `numbers.txt`. A change of the screens, the wording, the names or
the nutrition table changes them: look at what changed (`python -m evals.replay --examples 10`),
then keep them (`--write`) and put a real before and after into `workflow_evals.py`.
A fault seen in them may be one of an older prompt: check with `--since 2026-12-01` first.
Paid runs reuse recorded answers (`evals.run --count` first); see `backend/evals/README.md`.

## A green run is only evidence if you know what it ran against
Sessions run in parallel worktrees and a checkout can move under you (see
`.claude/rules/git.md` → Worktrees), so "all passed" can describe the wrong tree.

- **Watch the test COUNT, not just pass/fail.** It only goes up as the repo
  grows, so FEWER tests than the last run means the tree moved — or that a file
  failed to import and was silently skipped. Reconcile the number before
  claiming a run passed: `pytest --collect-only -q | tail -1`.
- An import-time failure is invisible to a type checker: annotations referencing
  a missing import (`Iterator`, `AsyncGenerator`) raise at COLLECTION time, so
  mypy stays green while the tests never run. The count is the only tell.
- **Negative-control anything you are trusting to fail.** Before concluding a
  guard works, break it on purpose and confirm the check goes red. A control
  that silently did not apply looks identical to a passing test.

Frontend: give Vitest its own `docker run`, and if the count drops, re-run it alone in a clean container before suspecting the tree (two tools in one container can cause it; evidence in `.claude/rules/frontend.md`).
