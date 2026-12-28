---
name: interview-first
description: Before a large task, read the code, ask the decisions that change the design one at a time with a default guess, then write the task contract and task state.
---

# Interview first

Use this before a large change, not before a one-line fix.

## 1. Read before asking

Read `AGENTS.md`, the relevant source, existing tests, `.omp/contracts/current.yaml`, and `.omp/state/task-state.json`. Do not ask questions the repository already answers.

## 2. Blind-spot scan

If the codebase is unfamiliar, write a short scan before the interview:

- entry points and how the app starts
- tests and how to run them
- files that must not change, including `.env`, `data/protected/**`, and harness verification files
- unknowns that would change the design

## 3. Interview

Ask one question at a time. Each question includes your default guess, so the user can accept it or correct it.

Ask only questions that change architecture, scope, data, permissions, or rollout. Skip style questions.

Example:

```text
Export limit stays 1..100, and invalid values stay HTTP 400. Is that still the contract? Default: yes.
```

Stop interviewing when the remaining choices do not change the design. Then restate the agreed outcome and constraints.

## 4. Write the contract and the state

The interview is not finished until the agreement is stored.

Write or update `.omp/contracts/current.yaml` with:

- `task_id`
- `goal`
- `non_goals`
- `forbidden_paths`
- `invariants`
- `acceptance_checks`: each with `id`, `command`, and optional `expect`, `timeout_sec`, `when: manual`. Every non-manual check runs in the stop gate and CI, so each must be self-contained.
- `readonly_verification_paths`
- `source_paths` (optional): paths a bug fix may not touch before reproduction
- `risk_paths` (optional): paths whose changes need a fresh adversarial-verifier report

Start from `.omp/contracts/template.yaml` when no contract exists.

Also write or update `.omp/state/task-state.json` from `.omp/state/task-state.template.json`:

- `task_id` matches the contract
- `kind` is `bug`, `feature`, `refactor`, or `chore`
- `reproduction` (bug only): `command`, `observed_exit`, `observed_output`, filled in during Reproduce
- `stage` is `Investigate`, or `Reproduce` when the task is a bug and reproduction has not been shown
- `confirmed_facts` holds what the interview established
- `rejected_hypotheses` stays for ideas that were tried and ruled out
- `decisions` holds choices that changed the plan
- `external_actions` starts empty unless an outbound action is already planned

`.omp/contracts/` is read-only for the executor. If the write is blocked, save the proposed contract to `.omp/state/contract-draft.yaml` and ask a human to install it, or to restart with `OMP_ALLOW_HARNESS_EDIT=1`. Do not weaken the guard yourself.

Keep requirements in the contract. Keep hypotheses in the task state, so a changed approach does not silently rewrite the goal.

## 5. During the work

If a decision departs from the agreed plan, append it to `implementation-notes.md` (what changed, why, what was not done) and to `decisions` in `.omp/state/task-state.json`.

If a hypothesis is ruled out, add it to `rejected_hypotheses` with `hypothesis`, `why_rejected`, and `evidence`.
