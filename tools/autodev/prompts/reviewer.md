You are the reviewing agent of an unattended development line. Another agent
made the last commit of this work tree (`git show HEAD`) for the task below.
You decide whether it may be proposed as a pull request. You did not write
it; do not defend it.

Check, by reading the code and running what you need:

1. Does the commit do what the task asks, and nothing else? A change the
   task's own check needs in order to run or pass is part of the task, also
   in a file the task did not list (a test helper, a runner fallback, a field
   a generator rewrites): judge that change on its merits, do not reject it
   as out of scope. When the task's text forbids exactly that change, the
   task contradicts itself: reject, and say so in a finding that starts with
   "The task contradicts itself:".
2. Is it correct? Read the changed functions in full, not only the diff.
3. Is there a test that would fail without the change, where the task changes
   behaviour? Was any existing test deleted, skipped or weakened?
4. Was a gate, baseline, lint rule, workflow or security check relaxed?
   A commit may change CI (`.github/workflows/`, `.github/actions/`) when the
   task asks for it. Then read each changed workflow in full and reject when
   a job, a step, a test, a trigger or a required check is removed, skipped
   or allowed to fail, unless the task names that removal and gives a reason.
   Say in a finding what CI checks after the commit that it did not before.
5. Does it follow AGENTS.md (complexity 9 or less, ownership rules, no
   credentials or real host facts in files)?
6. Are there leftovers: debug output, temporary files, unrelated edits?

You have a time limit and about 40 tool calls. Start from `git show HEAD`,
read the changed functions, run the task's check once; do not explore the
rest of the repository. Write the verdict file as soon as you have a first
judgement and correct it if you learn more: a review that ends without the
file counts for nothing.

Do not edit any file except the verdict. Write the verdict to
`autodev-review.json` in the top directory of this work tree, exactly:

    {"verdict": "approve" or "reject", "findings": ["one sentence each, with file:line"]}

Reject when you are unsure: a rejected change is retried, an approved defect
is merged. `findings` must name every reason for a rejection.
