---
name: review-brief
description: Before anyone reads the diff line by line, produce the four-item review brief: hardest rollback, verification run, not tested, and decisions.
---

# Review brief

Do this before presenting a diff for review. You may ask the `risk-reviewer` subagent to draft it, then check the draft against the actual diff.

Output exactly these four headings:

## 1. Hardest to roll back

Name the changes that are hardest to undo. Include auth, billing, deletion, migrations, `data/protected/**`, and anything that leaves the machine.

## 2. Verification run

List each command that was actually run and its result. Do not list a command that was only planned.

## 3. Not tested

List behavior the change affects that was not exercised, including runtime checks that were skipped.

## 4. Decisions

List decisions that departed from the original plan. Read `implementation-notes.md` if it exists.

Keep the brief short. Do not paste the whole diff.
