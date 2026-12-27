---
name: interview-first
description: Before a large task, read the code, ask the decisions that change the design one at a time with a default guess, and run a blind-spot scan on an unfamiliar codebase.
---

# Interview first

Use this before a large change, not before a one-line fix.

## 1. Read before asking

Read `AGENTS.md`, the relevant source, and existing tests. Do not ask questions the repository already answers.

## 2. Blind-spot scan

If the codebase is unfamiliar, write a short scan before the interview:

- entry points and how the app starts
- tests and how to run them
- files that must not change, including `.env` and `data/protected/**`
- unknowns that would change the design

## 3. Interview

Ask one question at a time. Each question includes your default guess, so the user can accept it or correct it.

Ask only questions that change architecture, scope, data, permissions, or rollout. Skip style questions.

Example:

```text
Export limit stays 1..100, and invalid values stay HTTP 400. Is that still the contract? Default: yes.
```

Stop interviewing when the remaining choices do not change the design. Then restate the agreed outcome and constraints, and start work.

## 4. During the work

If a decision departs from the agreed plan, append it to `implementation-notes.md`:

- what changed
- why
- what was not done
