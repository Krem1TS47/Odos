# Plan: interactive fill (approve or edit each answer as Odos fills)

Status: reviewed plan, nothing implemented. Rewritten 2026-12-11 after the CEO review and the
engineering review of the same day. It replaces the first draft of this file; what changed and why
is in "Changes from the first draft" near the end.

Review target: this plan, together with the decisions in
`~/.gstack/projects/Krem1TS47-Odos/ceo-review-odos-agentic-20261211.md`.

## Goal

Today Odos fills a whole step, then shows a review of what it did. In interactive mode it walks
the form with you: for each question it shows the answer it is about to enter, you approve, edit or
skip it, it types it, and it moves to the next question. Nothing is changed on the form before you
have agreed to it. Odos still never presses Submit, and all data stays on the device.

## Decisions this plan is built on

| Decision | Answer | Source |
|---|---|---|
| Where the product lives | Local extension; no server, accounts or cloud database | CEO D1 |
| Default fill mode | Interactive; fill-then-review stays as a setting | CEO I1 |
| "Approve all" / "Fill the rest" | Neither; every answer is approved individually | CEO I3 |
| Grouping | One card per job, school or address block; every line editable | CEO I2 |
| Adding rows | Its own card ("Add 2 education entries?") | CEO R1 |
| Size limit | 50 KB gzipped for `content.js`; 80 KB for the on-demand bundles; no adapter split | CEO B1 |
| Safeguards | E1 say when something failed; E2 never overwrite the applicant's typing; E3 ignore fabricated or repeated approvals; E4 decision counts in diagnostics | CEO E1–E4 |
| Character | Minimal, inside the panel header, CSS only; design chosen before it is built | CEO S4, C1 |
| Where the approval step sits | One optional pause inside the engine's existing per-field step | Eng D1 |
| Editing a custom dropdown | "Choose a different one on the page": the applicant picks in the real control | Eng D2 |
| Deferred | Notes that steer answers; platform and job-type learning; model-written answers (`TODOS.md`) | CEO D3–D5 |

## What the applicant sees

```
Odos   (character)  "City: Toronto?"                −  ×
Page 1 · My Information · Question 3
────────────────────────────────────────────────────
City
┌────────────────────────────────────────────────┐
│ Toronto                                        │
└────────────────────────────────────────────────┘
From your Canada address

[ Approve ]   [ Skip ]
```

- **Approve** fills the shown value and moves on. Enter approves and Esc skips while the panel has
  focus; each new card puts focus on its Approve button unless you are typing in the form.
- **Edit**: the value is an editable box. Plain dropdowns and radio groups show the form's real
  choices. Changing it and approving fills your version. "Remember this answer" appears only when
  the value was changed or did not come from the profile.
- **Custom dropdowns** (react-select, Workday prompts): the card shows the proposed choice with
  Approve and Skip, plus "Choose a different one on the page". Odos scrolls to the control, you pick
  there, and the card takes your pick as the answer.
- **Skip** leaves the field alone; it is listed as unanswered in the step summary.
- **Questions with no saved answer** are asked the same way with an empty box.
- **Already-answered fields** (résumé parser, browser autofill, your typing) are not asked about
  and not overwritten.
- **Groups**: a work-history entry, a school or an address block is one card listing its lines.
- **Adding rows**: "Add up to 2 education entries?" is asked before Odos presses the form's Add
  button. "Up to", because the site decides how many rows actually appear.
- **Files**: one card ("Attach résumé: Ada_Lovelace.pdf") with the existing document picker.
- **Progress** reads "Question 3", without a total: answers can reveal further questions, so a
  total would be wrong. The step summary states how many were answered, edited and skipped.
- After the last question of a step the summary appears with Continue, which takes you to the next
  step. Pressing the site's own Next button does the same. Odos does not move on by itself.
- Pressing the site's Submit or Next while a card is waiting ends the questions for that step and
  goes through the normal pre-submit check; Odos never blocks your click without saying why.
- Reloading the page in the middle of a step ends the run. Press Fill again: answers already
  entered are left alone and the remaining questions, including skipped ones, are asked.

## Design

### Where the pause sits

`executeAutofill` (`extension/src/content/autofillEngine.ts:389`) already works one field at a
time: look up the answer (`:410`), leave the field alone if it already holds one (`:417`), write
(`:472`), record the outcome. Interactive mode adds one optional callback on `AutofillPayload`,
called after the look-up and before the write:

```ts
confirm?: (proposal: Proposal) => Promise<Decision>;
confirmRows?: (plan: { education: number; experience: number; websites: number }) => Promise<boolean>;

interface Proposal {
  fields: FormField[];              // one field, or the lines of one group
  values: (string | null)[];        // null: no saved answer
  sources: (FillSource | undefined)[];
  kind: 'answer' | 'file';
}
type Decision =
  | { action: 'fill'; values: string[]; remember?: boolean[] }
  | { action: 'skip' }
  | { action: 'cancel' };           // panel closed or page changed: stop the run
```

```
 ApplicationRun ── fillInput() adds confirm / confirmRows when settings.fillMode is 'interactive'
      │
      ▼
 pageFill.refreshCurrentPage  (up to 5 passes; later passes pick up questions an answer revealed)
      │   confirmRows(plan) ─────────────────────────────►  Panel.propose   (review-panel.js)
      ▼                                                      card + character
 executeAutofill(units)
      for each unit (one field | one group):
        look up each line's answer          (unchanged code)
        leave already-answered lines alone  (unchanged code)
        decision = await confirm(proposal) ───────────────►  Approve | Edit | Skip | close
        re-read each line; keep a value that changed meanwhile        (E2)
        write → verify → record outcome     (unchanged code; source kept)
```

With no `confirm` the engine runs exactly as today, which is how "review" mode keeps working and
how every existing fill test keeps its meaning.

One card, start to finish:

```
            ┌──────────── applicant typed in the form ──────────┐
            ▼                                                   │
 looked up ─► shown ─► approved ─► written ─► verified | unverified
              │  └───► edited ───► written ─► verified | unverified
              │  └───► skipped   (status skipped, reason applicant_skipped)
              ├──────► dropped   (control left the page)
              └──────► cancelled (panel closed, page changed): run stops
 Never: a write without approved or edited; a second decision on one card; anything after cancelled.
```

### Pieces

1. **Units** (`extension/src/core/proposalUnits.ts`, new, pure). Partitions a pass's fields into
   single fields and groups. A repeat group is the lines sharing a `repeatRowKey`. `FormField` has
   no address-block identifier (`adapters/types.ts:71-77`), so an address group is defined here:
   consecutive inventory fields outside a repeat section whose canonical key is an address line,
   city, state or province, postal code or country. The engine iterates units; a single-field unit
   takes the existing path.
   Lines in a group are not independent: writing country can replace the state control, and "I
   currently work here" removes the end date (the reason `inventory()` re-reads the page,
   `pageFill.ts:82-92`). So after a group is approved, lines are written in order and each line's
   control and answer are looked up again just before its write. An approved line whose control
   was replaced is carried to the next pass by its question key and written there without a second
   card; it is asked again only if its approved value no longer matches any choice.
2. **Engine** (`autofillEngine.ts`). For a unit: look up every line, drop lines that already hold
   an answer, call `confirm` once, then write each approved line through the existing
   `fillFieldWithValue` and `recordOutcome`, so the answer's source (profile, saved answer) is
   kept. The branches that today never write (essay, review-only answer, no match, `:440-468`)
   become cards whose box holds the suggestion or is empty; an approved value is written with
   source `manual`. Files: the card precedes `attachApplicationDocument`.
3. **Rows** (`core/repeatableManager.ts`, `content/run/pageFill.ts`). A count-only function
   reports how many rows `processDynamicAdditions` would add; `confirmRows` is asked before both
   call sites (`pageFill.ts:165` for Workday, `:187` for other sites). Declined: no rows are added.
4. **Panel** (`content/ui/panel.ts`, `panel.styles.ts`). `propose(proposal)` returns a promise, the
   same shape as `ask()` (`panel.ts:143`). A waiting card takes precedence over every other view,
   as a question does (`panel.ts:272`), and its edit-box contents and focus survive the re-renders
   that `setStatus`, `update` and the document picker trigger. A second `ask` or `propose` while
   one waits is a programming error and throws; it must not resolve the first as closed
   (`panel.ts:144` does that today for questions). Key handling lives inside the panel's shadow
   root only; nothing listens on the page's document. The edit control reuses the existing per-question
   control builder (`panel.ts:697-711`: textarea, real options, typed input). Scrolls to the field
   and outlines it; never focuses it. Every label and option string goes through `escapeHtml`.
5. **Run wiring** (`content/run/applicationRun.ts`). `fillInput()` adds the callbacks in
   interactive mode. Closing the panel resolves a waiting card as `cancel`. `changeProfileSet`
   stays blocked while a run is active, as today.
6. **Moving between steps.** Today a clean stop offers no Continue (`applicationRun.ts:549`), and
   Continue re-checks the same page (`:288-292`); with auto-advance treated as off it would stop
   again (`:84`, `:107`), and on Workday the applicant's own Next arms nothing (`:597-601`). So
   interactive mode gets its own stop reason, `step_done`: its Continue presses Next through the
   existing `advance()` path, and the applicant's own Next arms the continuation exactly as the
   auto-advance branch does (`:602-606`). `autoAdvancePages` is not read in interactive mode.
7. **Waiting state.** A card can wait for minutes, and existing guards treat "running" as "busy":
   a trusted Submit is blocked on single-page sites (`applicationRun.ts:434`) and a submission is
   not captured (`:748`). The run gains an explicit awaiting-card state. In it, a trusted Submit
   or Next click resolves the waiting card as `cancel` and then follows the normal path. Cancel
   needs a way out of the engine: `FillResult` gains `cancelled`, and `refreshCurrentPage` stops
   its passes when it is set. Nothing watches the page signature during a fill today; the watcher
   that cancels a waiting card on a page change is new code.
8. **Reload.** No continuation is armed while cards wait, it expires after 60 seconds, and it is
   used once (`background/index.ts:17-29`). The plan does not change that: a mid-step reload ends
   the run and the applicant presses Fill again. The reload after a step change keeps working as
   today. `RunContinuation` is not extended.
9. **Learning.** "Remember" on a card goes through the existing `saveAnswer` path
   (`applicationRun.ts:657-672`). Learning listeners are detached during a fill and attached at a
   stop (`:381`, `:554-559`); the overlap is the Continue path, where they stay attached while new
   cards appear and a "choose on the page" pick would trigger a second proposal. They are detached
   whenever cards are being asked. Address and work-authorization edits offer "Update the Canada
   set" instead of a saved answer.
10. **Setting** (`core/settings.ts`, `dashboard/components/SettingsView.tsx`).
   `fillMode: 'interactive' | 'review'`. It ships as `review` while the phases land and is switched
   to `interactive` in the last phase.
11. **Character** (`panel.ts`, `panel.styles.ts`). A slot in the panel header: the bubble is the
   card's question text. Four states (idle, asking, done, problem), CSS only, honours the
   reduced-motion setting. It does not comment on individual fields.

### Safeguards

| | Requirement | Where |
|---|---|---|
| E1 | A card says "Couldn't save this answer" when the save fails, and the step summary lists a value that did not stick, as today. With "pick on the page" no option list is read, so that failure no longer exists | `applicationRun.ts` save path; `panel.ts` |
| E2 | After `confirm` resolves, each line is re-read; a line whose value changed since the card was shown keeps the applicant's value (`preserveExistingAnswer`, `autofillEngine.ts:417`, run again). A card waiting when the page signature changes resolves as `cancel`. A new card focuses its Approve button unless the applicant's last trusted key press was in a form field since the previous card resolved; focus left in the form by Odos's own write does not count | `autofillEngine.ts`; `applicationRun.ts` |
| E3 | Card buttons and keys act only on trusted events (as `applicationRun.ts:564` does), ignore key repeats, and a card resolves once | `panel.ts` |
| E4 | Copy diagnostics includes, per step, counts of approved, edited, skipped, dropped; no values | `panel.ts` `reportFields` path |

## Edge cases

| Case | Behaviour |
|---|---|
| Applicant types in a field while its card waits | Their value is kept (E2); the card moves on |
| Control disappears while its card waits | Card dropped; existing `control_replaced` outcome |
| Approved value does not stick | "Needs checking" in the summary, as today |
| Plain dropdown has no option matching the proposal | Card opens with the list and nothing selected |
| Group card where one line has no answer | That line shows an empty box; approving fills the rest |
| An answer reveals a new question | Asked in the next pass of the same step |
| Reload mid-step | Run ends; pressing Fill again asks the remaining and skipped questions |
| Submit or Next pressed while a card waits | Card cancelled; normal pre-submit check runs |
| Enter pressed while focus is in the form | The site's own behaviour; Odos does nothing |
| Group line whose control is replaced by an earlier line | Written in the next pass from the approval already given |
| Panel minimised | A waiting card reopens it, as the address-set question does |
| Panel closed | Run stops; nothing further is written |
| Hidden or honeypot field | Never gets a card: cards are built only from the visible inventory |
| Page fabricates Enter or clicks | Ignored (E3) |
| Workday file upload | Stays manual, as today; no card |

## Findings from the engineering review

Severity, confidence, then the finding. All are resolved in the design above unless marked open.

1. **High, 9/10. The first draft's "resolve every field first" does not fit the engine.** The
   engine looks each answer up immediately before writing it and runs up to five passes
   (`autofillEngine.ts:408-410`, `pageFill.ts:160`). Resolved: the pause sits inside the existing
   step (D1); there is no up-front pass and no total count.
2. **High, 9/10. Rows were added before any card.** `pageFill.ts:165,187`. Resolved: `confirmRows`.
3. **High, 8/10. Approving through the panel's manual-answer path would relabel every answer as
   typed by the applicant** (`applicationRun.ts:662`), which breaks "Change address set" (it only
   replaces profile-sourced fields). Resolved by D1: approved values go through `recordOutcome`.
4. **High, 8/10. Reading a custom dropdown's choices requires opening and typing in the real
   control** (`core/filler.ts:792`, private to the run bundle). Resolved by D2.
5. **High, 9/10. Interactive mode had no way to reach the next step.** A clean stop offers no
   Continue and Workday's manual Next arms nothing. Resolved: piece 6.
6. **Medium, 8/10. Two things could offer to remember the same answer** on the Continue path.
   Resolved: piece 9.
7. **Medium, 8/10. The card must not take focus from a field the applicant is typing in**, or E2's
   case becomes common. Resolved under E2.
8. **Medium, 7/10. Interactive mode conflicts with `autoAdvancePages` (default on).** Resolved:
   interactive mode always stops after a step.
9. **Medium, 9/10. The whole working tree is uncommitted** (about 50 modified files, including
   every file this plan touches). A failed phase cannot be rolled back cleanly. Open: needs the
   owner to commit a baseline before phase 1 (rollout step 0).
10. **Low, 9/10. The first draft's bundle arithmetic no longer applies** (B1). Resolved.
11. **Low, 6/10. With no "Approve all", a long Workday application is 30 to 40 approvals.** Not a
    defect; E4's counts are the evidence for revisiting it. Open by design.
12. **Medium, 9/10. Browser tests do not cover a multi-step flow with a reload.** The reload at
    `tests/e2e/single-page.mjs:63` is the dashboard, and the Workday flow (`:408-430`) is one step.
    Resolved: phase 10 adds a multi-step fixture.
13. **High, 9/10. The first rewrite claimed a mid-step reload resumes the run. It does not**
    (`background/index.ts:17-29`). Resolved by stating the real behaviour (piece 8) instead of
    building a long-lived continuation.
14. **High, 8/10. Keyboard approval conflicted with not taking focus.** Resolved: keys work only
    inside the panel; focus rule under E2.
15. **High, 8/10. A group's lines are not independent.** Resolved: piece 1's write-in-order and
    carry-over rule. This is the riskiest part of the plan and is sequenced last among the engine
    phases so single cards work end to end first.
16. **Medium, 8/10. A waiting card could be wiped by status updates, and "running" for minutes
    blocks the applicant's Submit silently.** Resolved: pieces 4 and 7.
17. **Low, 8/10. The row count cannot be promised.** Resolved: "up to N" wording.

Two shapes were compared for the pause (design twice). Shape A, chosen: a callback in the engine
step. Shape B: a propose-only engine mode plus a separate writer in the run controller. A hides
approval behind one optional parameter and keeps one way of writing to the form; B needs a second
write path and lets answers go stale between look-up and approval. Red-flag screen of A: no split
ownership (the engine owns write order, the panel owns the card), no second way to write, the
grouping rule lives in one pure module.

## Tests

Framework: Vitest with jsdom (`node_modules/.bin/vitest run`); browser flows in
`tests/e2e/single-page.mjs` (`npm run test:e2e:applications`).

| Behaviour | Type | Assertion | Does not prove |
|---|---|---|---|
| No `confirm` | unit | Engine output identical to today on existing fixtures | — |
| Approve | unit | Value written; source kept as resolved | Real widget behaviour (jsdom) |
| Edit | unit | Edited value written; source `manual` | same |
| Skip | unit | Nothing written; status `skipped`, reason `applicant_skipped` | — |
| Cancel | unit | Nothing written for this or any later field in the pass | — |
| E2 changed field | unit | Field changed between card shown and decision keeps the typed value | — |
| E2 page change | unit | Waiting card resolves as cancel | Real navigation |
| Units | unit | A repeat row is one unit; an address block is one unit; mixed lines | — |
| Group with an empty line | unit | Empty line shown empty; other lines written | — |
| Rows declined | unit | Add button not clicked; no row fields asked | — |
| Rows approved | unit | Rows added, then their cards asked | — |
| No-answer card | unit | Typed value written; "Remember" saves with the right scope | — |
| Save fails | unit | Card shows the failure; field still written | Real IndexedDB failure (mocked) |
| E3 fabricated event | unit (panel) | Untrusted click or key does not resolve the card | — |
| E3 repeat and double | unit (panel) | Held key and double click resolve once | — |
| Custom dropdown | unit (panel) | Card offers "choose on the page"; a pick on the form resolves the card | Real react-select (see e2e) |
| Hidden field | unit | No card | — |
| Step done | unit | Continue advances; the applicant's own Next arms the continuation; `autoAdvancePages` ignored | Real navigation |
| Submit while a card waits | unit | Card cancelled; the normal pre-submit check runs; submission captured | — |
| Cancel | unit | `FillResult.cancelled` stops further passes | — |
| Card survives re-render | unit (panel) | `setStatus` and `update` keep the card, its typed text and focus | — |
| Second propose | unit (panel) | Throws; the first card is not resolved | — |
| Focus rule | unit (panel) | Card focuses Approve; not when the applicant just typed in the form | — |
| Group carry-over | unit | A line whose control is replaced is written next pass with no second card | Real site re-render |
| Address group rule | unit | Consecutive address fields form one unit; a repeat-section address does not | — |
| Learning overlap | unit | No learning proposal while cards are asked on the Continue path | — |
| Setting | unit | Missing `fillMode` reads as the default; both modes selectable | — |
| E4 | unit | Diagnostics carry the four counts and no values | — |
| Character | unit (panel) | Bubble text equals the card question; state changes with the card | Appearance |
| Greenhouse via cards | e2e | Nothing in the form changes before each approval; recorded values match | Live site |
| Workday via cards | e2e | New multi-step fixture: nothing changes before approval; Continue and the site's Next both reach the next step; rows asked first | Live site |
| Mid-step reload | e2e | Run ends; Fill again leaves entered answers and asks the rest | Live site |
| Hostile page | e2e | A page firing synthetic Enter in a loop fills nothing | — |

Live employer sites are not covered by any of this; the open `TODOS.md` item "Real-browser
end-to-end runs against live ATS pages" is the check to run before the default is switched.

## Failure modes

| Path | Realistic failure | Handling | Test | Applicant sees |
|---|---|---|---|---|
| `confirm` | Panel bundle fails to load | No card can resolve; nothing is written | unit | Existing "couldn't open the panel" stop |
| `confirm` | Panel closed mid-card | `cancel`, run stops | unit | Panel gone, form untouched since |
| Write after approve | Value rejected by the site | Existing `unverified` | existing | "Needs checking" |
| Write after approve | Field changed meanwhile | E2 | unit | Their value stays |
| `confirmRows` | Add button missing or ignored | Existing addition error handling; no row cards | unit | Rows listed as not added |
| Remember | Save fails | E1 | unit | "Couldn't save this answer" |
| Reload mid-step | No continuation armed | Run ends, by design | e2e | Panel gone; Fill again resumes the questions |
| Group write | Earlier line replaces a later control | Carry-over to the next pass | unit | One card, all lines filled |
| Step change | Next pressed by the applicant | Continuation armed as in auto-advance | unit, e2e | Next step's questions appear |

No critical gaps: none is both unhandled and silent.

## Rollout

Each phase leaves the build green, the existing tests passing and today's behaviour unchanged,
because `fillMode` stays `review` until the last phase.

| Phase | What | Modules | Depends on | Gate |
|---|---|---|---|---|
| 0 | Commit the current working tree as the baseline (owner's action) | whole repo | — | Clean `git status` |
| 1 | Size limits: 50 KB for `content.js`, 80 KB for the on-demand bundles. Must land before any engine code: the run bundle has 86 bytes of room today | `scripts/` | 0 | `npm run build` prints both limits |
| 2 | `fillMode` setting (default `review`) and its Settings switch | `core/`, `dashboard/` | 0 | Settings tests |
| 3 | Shared types; engine pause for single fields; skip; cancel with `FillResult.cancelled`; E2 re-read | `content/` engine, `content/run/` | 2 | Engine tests; "no confirm" identical |
| 4 | Panel card: text, real options, file, "choose on the page", precedence over re-renders, focus rule, E1 message, E3, empty character slot | `content/ui/` | 3 (types only) | Panel tests |
| 5 | Run wiring: callbacks, awaiting-card state, Submit or Next while waiting, page-change watcher, `step_done` and both ways to the next step, learning detached while asking, E4 counts | `content/run/` | 3, 4 | Run tests; build under the limits |
| 6 | Browser flow, single cards end to end: Greenhouse, the hostile page, mid-step reload | `tests/e2e/` | 5 | `npm run test:e2e:applications` |
| 7 | Row confirmation: count-only function, "up to N", both call sites | `core/`, `content/run/` | 5 | Row tests |
| 8 | Groups: units module, address rule, write in order, carry-over across passes | `core/`, `content/` engine, `content/ui/` | 5 | Unit and engine tests |
| 9 | Character, from the chosen design | `content/ui/` | 4, design chosen | Panel tests; reduced-motion check |
| 10 | Browser flow, multi-step: new Workday fixture with rows, groups, Continue and the site's Next | `tests/e2e/` | 7, 8 | `npm run test:e2e:applications` |
| 11 | Manual run on live postings in both modes; then switch the default to `interactive`; update `docs/architecture.md` and `README.md` | docs, `core/` | 6, 9, 10 | Owner sign-off |

Single-field cards work end to end at phase 6, before the two riskier pieces (rows, groups) are
added. If groups prove unreliable on real sites, phases 8 and 10's group part can be held back
and the default still switched with one field per card; that would need the owner's agreement,
since grouping was their choice.

Lanes: A (engine and run) 3 → 5 → 7 → 8; B (panel) 4, beside the end of 3; C (character design
exploration) from phase 1. Phases 5 and 8 touch both the run controller and the panel and need A
and B merged first. Rollback at any point is the `fillMode` setting; after phase 11 it is one
setting change by the applicant or a one-line default change.

## NOT in scope

- "Approve all on this page" and "Fill the rest without asking": rejected by the owner (I3).
- Adapter bundle split: dropped with the size-limit change (B1).
- Reading custom dropdown choices into the card: replaced by picking on the page (D2).
- A total count on cards: answers reveal questions, so a total would be wrong.
- Notes that steer answers, platform and job-type learning, model-written answers: deferred to
  `TODOS.md` (CEO D3–D5).
- Server, accounts, cloud storage, hosted model by default: rejected (CEO D1).

## What already exists and is reused

- Per-field look-up, existing-answer protection, verified-fill outcomes: `autofillEngine.ts`.
- The pause-and-ask pattern: `panel.ask()` and the address-set question.
- Editable per-question controls with real options: `panel.ts:697-711`.
- Saving answers with scope: `applicationRun.ts:657-672`.
- Trusted-event checks: `applicationRun.ts:564`.
- Continuation across reloads: `messaging.ts:25`.
- Multi-pass discovery of follow-up questions: `pageFill.ts:160`.

## Changes from the first draft

| First draft and first rewrite | Now | Why |
|---|---|---|
| Resolve all fields, then ask | Ask inside the per-field step | The engine looks up just before writing and runs several passes |
| "3 of 14" | "Question 3" | No up-front pass; answers reveal questions |
| "Approve all on this page", "Fill the rest without asking" | Removed | Owner decision |
| Custom dropdown choices read into the card | Pick on the page | Reading them opens and types in the real control |
| Bundle split first | Size limit changed instead | The limit did not apply to an on-demand bundle |
| Grouping in the panel bundle | Pure module in `core/`, used by the engine | Grouping decides write order; it is logic, not display |
| Rows added silently | Asked first | "Nothing changes before you agree" |
| Default mode open | Interactive | Owner decision |
| "Reload mid-step resumes" | Reload ends the run; Fill again continues | No continuation exists while cards wait; building one is not worth it yet |
| Enter approves from anywhere | Keys work only inside the panel | Enter in the form is the site's, and can submit |
| Continue after a step assumed to exist | New `step_done` stop with a working Continue | A clean stop has no Continue today |
| Group lines written together | Written in order, re-checked, carried across passes | One line can replace another's control |

## Review record

Decisions taken in the engineering review: D1 pause inside the engine (owner, 2026-12-11); D2 pick
custom dropdown answers on the page (owner, 2026-12-11). Two calls made by the reviewer while
correcting the plan, open to change: a mid-step reload ends the run instead of resuming; pressing
Submit or Next while a card waits cancels the card and follows the normal check.

Open items: phase 0 (baseline commit) is the owner's; the character design is not chosen.

REALITY: premise-table finding 14 claims about the code checked, 4 false in earlier drafts and corrected (resolve-all, reload resume, Continue exists, e2e reload coverage), unverified=1 (group carry-over on real sites) extension/src/content/autofillEngine.ts:410
REALITY: already-done pass nothing in this plan exists in the tree; no confirm hook or fillMode setting extension/src/core/settings.ts:6
REALITY: surface-check finding Continue was assumed for clean stops; it is offered only for five stop reasons extension/src/content/run/applicationRun.ts:549
REALITY: binding-decisions pass CEO decisions D1, I1-I3, R1, B1, E1-E4, S4, C1 carried unchanged docs/design/interactive-fill-plan.md:14
REALITY: numbers pass run bundle 51,114 of 51,200 bytes gzipped [measured: gzip of extension/dist/application-run.js by the outside reviewer, re-measure before gate] scripts/build.js:114
REALITY: deferred-asks pass no linked issue; deferred items are in TODOS.md:1
REALITY: pr-count finding no ship policy file; eleven phases, proposed as one commit each on one branch package.json:1

Completion summary:
- Step 0: Scope Challenge — scope accepted as-is (about 13 files, 1 new module; structure settled by D1)
- Reality rows: 7/7 applicable rows emitted, 1 unverified premise
- Architecture Review: 9 issues found
- Code Quality Review: 4 issues found
- Test Review: table produced, 4 gaps identified (step change, mid-step reload, group carry-over, multi-step browser fixture)
- Performance Review: 0 issues found (human-paced; the size limit is handled in phase 1)
- NOT in scope: written
- What already exists: written
- TODOS.md updates: 0 items proposed
- Failure modes: 0 critical gaps flagged
- Unresolved decisions: 0 in this review
- Outside voice: codex unavailable (not installed); native fallback completed, 8 findings, all applied
- Parallelization: 3 lanes, 2 parallel / 1 sequential
- Lake Score: N/A

## GSTACK REVIEW REPORT

| Review | Trigger | Why | Runs | Status | Findings |
|--------|---------|-----|------|--------|----------|
| CEO Review | `/plan-ceo-review` | Scope & strategy | 1 | CLEAR | mode: SCOPE_REDUCTION, 0 critical gaps |
| Outside Review | codex via plan review (not installed); native fallback ran | Independent 2nd opinion | 2 | unavailable | native: 8 findings; 8 resolved; 0 unresolved; no completed external review |
| Eng Review | `/plan-eng-review` | Architecture & tests (required) | 2 | ISSUES OPEN | 17 issues, 0 critical gaps |
| Design Review | `/plan-design-review` | UI/UX gaps | 0 | — | — |
| DX Review | `/plan-devex-review` | Developer experience gaps | 0 | — | — |

- **OUTSIDE COVERAGE:** codex, plan-review phase, unavailable (CLI not installed). A native Plan subagent completed with 8 findings; this is not outside coverage.
- **VERDICT:** CEO CLEARED. Eng review complete with all 17 issues mapped to plan changes and no open decisions; "ISSUES OPEN" records mapped work, not a blocker. Ready to implement from phase 0.

NO UNRESOLVED DECISIONS
