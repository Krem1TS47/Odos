# Plan: AI-drafted answers (a model writes what Odos cannot already answer)

Status: **proposal, 2026-12-17. Nothing here is built.**

## Goal

When a form asks something that the profile, the rules and the saved answers cannot answer, Odos
drafts an answer with a language model, shows it in the usual card, and remembers it once the
applicant approves it. The second time the same question appears, no model is involved.

"Agentic" here means the model writes answers. It does not read the page, choose fields or press
buttons: the adapters and the engine keep doing that.

## Tech stack

Unchanged: TypeScript, MV3 extension, Vite, Dexie (IndexedDB), React dashboard, the review panel
in a closed Shadow DOM, vitest and Playwright.

New:

- `@anthropic-ai/sdk` in the background service worker only.
- `claude-opus-5-5` for essay drafts, `claude-haiku-5-5` for matching reworded questions and
  option lists.
- Streaming over a `chrome.runtime` port, prompt caching of the profile block, structured output
  for matching.
- The applicant's own API key in `chrome.storage.local`; access to the API host requested as an
  optional permission.

No backend, no accounts, no new database.

## Logic flow

```
field scanned
  │
  ├─ 1. profile and rules ──────────── answer ─┐
  ├─ 2. saved answer (lexical, then            │
  │      on-device or Haiku matching) ─ answer ─┤
  ├─ legal or sensitive question ───── ask ─────┤
  └─ 3. essay question, AI drafts on            │
         └─ Opus draft, streamed ───── draft ───┤
                                                ▼
                              card: Approve / Edit / Skip
                                                ▼
                               review before you submit
                                                ▼
                              applicant presses Submit
                                                ▼
                    receipt: remember approved drafts and edits
                                                ▼
                     saved answer → tier 2 next time, no model
```

## Decisions this plan is built on

1. **Three tiers, tried in order.** Profile and rules, then saved answers, then a model draft.
   Tiers 1 and 2 are what Odos does today and stay instant.
2. **Off by default, explicit opt-in.** A cloud model call sends profile details and the question
   off the device. Today nothing leaves it, so this is a change to a core promise and the
   applicant must turn it on knowingly.
3. **The applicant's own API key.** No Odos backend, no accounts. Revisit after phase 6.
4. **Every draft goes through Approve / Edit / Skip.** A draft is never entered without the
   applicant seeing it, in either fill mode. Odos still never clicks Submit.
5. **Legal and sensitive questions are never drafted.** Work authorization, sponsorship,
   demographic, disability, veteran, criminal record and salary questions stay with tiers 1 and
   2, or Odos asks.
6. **Drafts use only what the applicant has saved.** The model is told not to invent employers,
   dates, numbers or skills.

## What already exists and is reused

- **Answer tiers in the engine** (`content/autofillEngine.ts`): lexical match, then the semantic
  tier, then essay handling at the `isEssayQuestion` branch.
- **Semantic tier** (`core/semantic/`): a `SemanticProvider` interface, output validation in
  `SemanticMatcher`, and one provider, `PromptApiProvider` (Chrome's on-device model), called
  from the background over `SEMANTIC_MATCH` with a 2.5 s timeout. It picks a saved answer; it
  does not write text.
- **Essay detection** (`core/essayDrafts.ts`): `isEssayQuestion` already excludes legal and
  sensitive wording. `reviewableDraft` returns a saved answer, the cover letter template or one
  experience summary, with no model.
- **Source label**: `FillSource` already has `'ai'`.
- **Answer scope** (`core/answerPolicy.ts`): `scopeForQuestion` decides whether a remembered
  answer applies everywhere, to one employer or to one application.
- **Card and receipt** (`content/ui/panel.ts`, `ApplicationRun`): the card flow, and the
  after-submit list that offers to remember answers.
- **Job description**: `Job.descriptionText`, when the adapter captured it.
- **Permissions**: the manifest already declares `optional_host_permissions: https://*/*`, so
  access to the model API can be requested at opt-in time without a new install prompt.

## What the applicant sees

1. **Dashboard → Settings → "AI drafts"** (new card): what is sent and where, a field for the API
   key, a "Test key" button, and the switch. Turning it on asks Chrome for access to the API
   host. Turning it off removes that access; "Remove key" deletes the key.
2. **On an essay question with no saved answer**, the card shows "Draft with AI". Pressing it
   streams the text into the card. Buttons while drafting: Stop, Skip. When done: Approve, Edit,
   Skip, and "Draft again".
3. **The card is labelled** "Drafted by AI from your profile. Check it before approving." The
   review page tags it "AI draft".
4. **After submission**, the receipt lists approved drafts next to the edits, each with a tick
   box to remember it.
5. **With "Draft automatically" on** (phase 4), drafts start when a step is scanned, so the text
   is usually ready when the applicant reaches the card.

## Design

### Where the model call runs

In the background service worker, through the official `@anthropic-ai/sdk`. The content script
never holds the key and never talks to the API.

```
card ──port "odos-draft"──▶ background ──stream──▶ model API
     ◀── delta / done / error ──
```

A port (not `sendMessage`) carries the stream and keeps the worker alive while text arrives.
Closing the port (Stop, Skip, panel closed, page left) aborts the request.

### What is sent

- The question, its section heading and any character limit.
- Job title, employer and the job description text.
- From the profile: experience, education, skills, summary, cover letter template.
- Up to 8 saved answers ranked by `rankStoredAnswers`, excluding the `eligibility` and
  `demographic` categories.

Never sent: phone, email, street address, date of birth, document files, demographic answers,
work authorization. The settings card lists both groups in these words.

### Models and request shape

| Use | Model | Why |
|---|---|---|
| Essay drafts | `claude-opus-5-5` | Writing quality. $4 / $20 per million tokens in / out. |
| Option matching (phase 6) | `claude-haiku-5-5` | Short, structured, cheap. $0.10 / $0.50. |

Prices are from the claude-api reference cached 2026-11-03; check before publishing them in the UI.

- Streaming for drafts. Effort `low` to start on both models; raise only if quality is short.
- The profile block is first and marked for prompt caching, the question last. The profile may
  be under the minimum cacheable size, in which case caching does nothing: check
  `usage.cache_read_input_tokens` in phase 3 before relying on it.
- Option matching uses structured output (`output_config.format`) returning the existing
  `SemanticDecision` shape, validated by the existing `validateDecision`.
- A `refusal` or `max_tokens` stop is shown as "No draft", never as partial text presented as
  complete. Opus 5.5 requests include the server-side refusal fallback.

### Pieces

- `core/settings.ts`: `aiDrafts: { enabled, autoDraft }`. The key is stored under its own
  `chrome.storage.local` entry, left out of the JSON export, and removed by "Wipe all local data".
- `core/drafting/` (new): `buildDraftRequest` (pure: picks and redacts context),
  `draftable(field)` (essay question, not sensitive, not a repeat row), `DraftProvider`
  interface with `ClaudeDraftProvider`.
- `background/index.ts`: port handler for drafts; `DRAFT_STATUS` (enabled, key present,
  permission granted).
- `content/proposal.ts`: `Proposal.draft?: { start(): DraftStream }` so the panel can ask for a
  draft and receive text as it arrives.
- `content/ui/panel.ts`: the drafting state of the card, the label, the review tag.
- `content/run/applicationRun.ts`: approved drafts join the after-submit list; scope from
  `scopeForQuestion`.
- `core/semantic/`: `ClaudeSemanticProvider` (phase 6), tried after `PromptApiProvider` reports
  unavailable or returns "none".

### Latency

Not measured yet; phase 2 records time to first text and time to complete for each draft in the
run diagnostics. The design keeps waiting off most cards:

- Tiers 1 and 2 never call a model.
- Phase 3 streams, so reading starts before the draft is finished.
- Phase 4 starts all drafts for a step at once (at most 3 in flight), while earlier cards are
  being approved.

Target to confirm in phase 2: first text within 2 s, a 150-word draft complete within 10 s.

## Edge cases

- **No key, key rejected, permission revoked**: no "Draft with AI" button; the settings card
  says why. A key rejected mid-run shows once in the panel, then drafting is off for that run.
- **Offline, rate limit, server error**: "Couldn't draft this. Try again or answer it
  yourself." with Retry. The card stays usable.
- **Character limit on the field**: sent to the model; a longer draft is shown with the count
  and Approve disabled until it fits.
- **Workday steps and reloads**: a finished draft is kept on the application record so a reload
  does not pay for it twice. Unapproved drafts are deleted with the application.
- **Fill-then-review mode**: drafted fields are left empty on the page and listed in the review
  as "AI draft ready", entered only on Approve.
- **Same question twice on one form**: one request, both cards show it.
- **Applicant edits a draft**: the edited text is what is offered for remembering.

## Failure modes

| Failure | What happens |
|---|---|
| Draft states something untrue | Prompt forbids invention; card says to check it; nothing is entered unapproved. Residual risk stays with the applicant's review. |
| Sensitive question drafted | `draftable` reuses the `isEssayQuestion` exclusions plus the answer categories; unit-tested with the wording list. |
| Key leaks | Read only by the background; never logged, exported or sent anywhere but the API host. `chrome.storage.local` is not encrypted on disk, and the settings card says so. |
| Unexpected spend | Auto-draft off by default; at most one draft per question per application unless "Draft again" is pressed; the settings card shows drafts made this month. |
| Worker stopped mid-stream | Port disconnect is reported as an error with Retry. |
| Text in the job description addressed to the model | Job text is passed as quoted data with an instruction to treat it as information only; output is plain text for one field. |

## Tests

- Unit: `buildDraftRequest` never includes the excluded fields; `draftable` across sensitive
  wordings; settings normalization; card states (drafting, stop, error, over limit, draft again);
  receipt lists approved drafts; one request for duplicate questions.
- Background: port lifecycle with a fake provider (deltas, abort on disconnect, refusal, errors).
- e2e: a fake provider injected in the test build streams a fixed draft on the Greenhouse
  fixture; approve, submit, remember, and confirm the second run proposes it with no draft call.
- No test calls the real API. One manual script, run on request, checks a live key.

## Rollout

Each phase is one commit with the name shown.

| # | Commit name | Content |
|---|---|---|
| 1 | AI drafts: opt-in, key and permission | Settings card, key storage, host permission, `DRAFT_STATUS`. No drafting yet. |
| 2 | AI drafts: draft on request | "Draft with AI" on essay cards, whole draft at once, label and review tag, timing in diagnostics. Greenhouse, Lever, Ashby. |
| 3 | AI drafts: streaming | Port stream into the card, Stop, prompt caching check. |
| 4 | AI drafts: draft a step ahead | `autoDraft` setting, parallel drafts per step, kept across reloads. Workday included. |
| 5 | AI drafts: remember approved drafts | After-submit list and scope. |
| 6 | AI matching: reworded questions and options | `ClaudeSemanticProvider` behind the same switch. |

After phase 6: decide on a hosted proxy (so applicants need no key) using the measured latency,
cost per application and how often drafts were approved unedited.

## NOT in scope

- A model that drives the browser or decides which fields to fill.
- An Odos backend, accounts, sync, or training on applicant data.
- Drafting legal, eligibility, demographic or salary answers.
- Embeddings for question matching (only if phase 6 proves too weak).
- Writing or tailoring résumés and cover letter files.
- Other model providers.

## Open questions

1. Does the SDK run in an MV3 service worker as is? Check first in phase 1; it decides nothing
   else in the plan but must be known before phase 2.
2. Should "why this company" drafts be remembered per employer or per application?
   `scopeForQuestion` currently says application.
3. Is résumé text available to send, or only the structured profile? The plan assumes the
   structured profile.
