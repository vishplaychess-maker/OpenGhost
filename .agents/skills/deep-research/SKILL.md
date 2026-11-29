---
name: deep-research
description: >
  Use for multi-source research that ends in a structured report: search several angles, read the credible
  sources, then synthesise findings with citations, counter-arguments and a source list. Triggers on: "research",
  "deep dive", "comprehensive analysis", "tell me everything about", "investigate", "find out about".
license: Educational material. Sources are quoted as found; verify anything you rely on.
---

# Deep research — several angles, cited, and honest about the gaps

A research answer is only as good as the sources behind it and the disagreements it admits. This skill fixes the
steps before the writing and the shape of the report, so a claim can always be traced to where it came from.

## The process

Do these in order.

1. **Search 3–5 queries with different angles.** Do not run one query and call it research. Cover at least:
   - **News** — what happened recently, with the date in the words: `web_search "TOPIC news 2026"`.
   - **Academic or technical** — papers, documentation, primary data: `web_search "TOPIC study"` or
     `web_search "TOPIC documentation"`.
   - **Opinions and criticism** — the strongest case against the mainstream view:
     `web_search "TOPIC criticism"` or `web_search "TOPIC problems"`.
   - **Numbers** — statistics, market size, benchmarks, official reports, where they exist.

   Read the result snippets before choosing; a search that returns only SEO filler is not a source.

2. **Fetch the top 3–5 credible sources in full.** For each:
   ```
   fetch_url   <the source URL>
   ```
   Prefer primary sources (official reports, papers, documentation, filings) over summaries of them. Note the
   publication date and the author or institution. Skip a source that cannot be opened; say that you did.

3. **Synthesise into a structured report.** Resolve conflicts rather than averaging them: if two credible
   sources disagree, report both and say which is better supported and why. Keep every factual claim next to its
   citation.

If a tool is unavailable or a fetch fails, say which source you could not open and continue with what you have.
Never invent a source, a statistic or a quotation.

## The output format

Use these sections, in this order.

- **Executive Summary** — three or four sentences: the question, the answer, and the main caveat.
- **Key Findings** — a bulleted list, each finding carrying its citation as `[1]`, `[2]`, and so on. One claim per
  bullet; no bullet without a source.
- **Detailed Analysis** — the body, split into `##` sections by theme or by sub-question. This is where the
  evidence is weighed, not just listed.
- **Counter-arguments / Alternative Views** — the strongest objections, the dissenting sources, and what would
  have to be true for them to win. Do not strawman them.
- **Sources** — a numbered list matching the citations, each with the title, the publisher, the date and the URL.

Citations must line up: every `[n]` in the text appears in Sources, and every source is cited at least once.

## Kept honest

- Separate what a source says from what you infer. Label inference as inference.
- Give dates for anything that changes: a 2023 figure is not a 2026 figure.
- Say what the research could not establish. An honest gap is worth more than a confident guess.
- If the question is too broad to answer well, narrow it with the user first, or answer the sharpest part and
  name what was left out.
