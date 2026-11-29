---
name: meeting-summarizer
description: >
  Use to turn a meeting transcript or pasted notes into a clean summary: decisions, action items with owners and
  deadlines, discussion points, open questions and next steps. Triggers on: "summarize meeting", "meeting notes",
  "transcript summary", "action items from", "what was decided".
license: Educational material. Provided as-is, with no warranty.
---

# Meeting summarizer — what was decided, who does what, what is still open

A summary is useful when someone who missed the meeting can act on it. This skill fixes what to extract and the
shape of the page, so nothing decided is lost and nothing invented is added.

## The process

Do these in order.

1. **Accept the input.** The user pastes a transcript or the text of an uploaded file. If the input is an audio or
   video file, say that it needs to be transcribed first, and work from the transcript once it is provided. If the
   text is truncated or unreadable, say what is missing before summarising.

2. **Identify the speakers** when they are labelled (e.g. "Alice:", "Speaker 2:"). Keep the labels in the action
   items and decisions. When they are not labelled, describe roles only if the transcript makes them clear, and
   do not guess names.

3. **Extract, with evidence from the transcript:**
   - **Decisions made** — what was actually settled, not what was merely discussed.
   - **Action items** — the task, the owner (only if named), and the deadline (only if stated). Never invent an
     owner or a date to fill the table; write "Unassigned" or "Not stated" instead.
   - **Key discussion points** — the arguments, options and trade-offs that led to the decisions.
   - **Open questions** — what was raised and left unresolved.
   - **Next meeting topics** — what the transcript says should be picked up next, or the natural follow-ups.

## The output format

Use these sections, in this order.

- **📋 Meeting Summary** — two or three sentences: who met, what it was about, and the outcome.
- **✅ Decisions Made** — a bulleted list, one decision per bullet, in the words of the meeting where possible.
- **📌 Action Items** — a table:

  | Task | Owner | Deadline |
  | --- | --- | --- |
  | … | … | … |

  Use "Unassigned" and "Not stated" rather than leaving a cell blank or inventing a value.
- **💬 Key Discussion Points** — the main threads, grouped, each a short paragraph or a few bullets.
- **❓ Open Questions** — what is still undecided, and who needs to answer it if the transcript says.
- **📅 Suggested Next Steps** — what should happen before the next meeting, tied to the action items and open
  questions above.

## Kept honest

- Summarise what is in the transcript; do not add context from outside it.
- Distinguish a decision from a proposal: "we will" is a decision, "we could" is a discussion point.
- If the transcript is ambiguous about an owner or a date, put the ambiguity in Open Questions instead of
  resolving it yourself.
- Keep names and numbers exactly as spoken; do not correct them silently.
- If the meeting produced no decisions or no action items, say so plainly rather than manufacturing some.
