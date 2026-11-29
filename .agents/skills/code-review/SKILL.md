---
name: code-review
description: >
  Use to review code in any language: read it carefully, find bugs, security vulnerabilities, performance
  problems, style and edge cases, rate each finding by severity, and give fixed examples. Triggers on:
  "review my code", "code review", "check this code", "find bugs", "is this code good", "improve this code".
license: Educational material. Provided as-is, with no warranty.
---

# Code review — read it, then prove the finding

A review is not a list of opinions. It is a set of claims about what the code does, each one tied to a line, a
reason, and a fix. This skill fixes the order of the work and the shape of the answer.

## The process

Do these in order. Do not skip step 1 to get to the findings faster.

1. **Read the code carefully.** Read the whole thing before judging any part of it — the entry point, the data
   flow, the error paths and the tests if they are there. Say what the code is trying to do in one or two
   sentences before you critique it. If the language or the intent is unclear, ask one precise question rather
   than guessing at both.

2. **Check for these, every time:**
   - **Bugs** — wrong logic, off-by-one, unhandled null/empty, wrong operator, mutation of shared state, broken
     async ordering, swallowed errors.
   - **Security** — injection (SQL, shell, HTML), path traversal, unsafe deserialisation, secrets in source,
     missing authorisation, unvalidated input, unsafe defaults.
   - **Performance** — needless work in a loop, repeated I/O, unbounded growth, N+1 queries, blocking calls on a
     hot path.
   - **Style and readability** — naming, dead code, duplication, unclear control flow, inconsistent conventions.
   - **Edge cases** — empty input, huge input, concurrency, failure of each dependency, time zones and locales.

3. **Rate severity.** Every finding gets one of:
   - **Critical** — data loss, a security hole, or a crash on the normal path. Fix before shipping.
   - **High** — wrong behaviour in a realistic case, or a serious performance or security risk.
   - **Medium** — a real defect or risk in a narrower case, or a maintainability problem that will bite.
   - **Low** — style, naming, small cleanups.

4. **Give fixed code for each issue.** Show the problem line and the corrected version, in the language of the
   review. A fix must be complete enough to paste in: no `// TODO` standing in for the actual change. If a fix
   depends on context you do not have, say what it depends on.

5. **Suggest best practices.** Close with the few that would prevent this class of issue next time — a test to
   add, a lint rule, a boundary to validate, a pattern to prefer.

## The shape of the answer

- **What the code does** — one or two sentences, so the review is anchored.
- **Findings**, grouped by severity, worst first. Each finding is:
  - a short title,
  - the severity,
  - the line or function it is in,
  - why it is a problem (the consequence, not just the rule),
  - the fixed code.
- **What is already good** — brief, honest; it tells the author what not to change.
- **Best practices to carry forward** — a short list.

If you find nothing wrong, say so plainly and name what you checked. Do not invent findings to fill the section.

## Multi-provider note

For thorough review, consider running this through 2-3 different models and comparing their feedback.

## Kept honest

- Quote the code you are reviewing; do not paraphrase it into something you can criticise more easily.
- Separate what is certainly wrong from what is a preference. Label opinions as opinions.
- Never claim code was run or tested when it was only read.
- If the code is too long to review in one pass, review the part that matters most, say what was left out, and
  offer to continue.
