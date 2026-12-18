# Odos Architecture Specification

## Overview
Odos is a local-first browser extension (Manifest V3, Chrome first) written in TypeScript. It provides in-browser form prefilling, human-in-the-loop review, and automatic IndexedDB logging.

## Core Architectural Principles
1. **Human Submits**: No code path clicks or dispatches submission triggers on a submit button or form. Enforced by static code scanning and runtime `SubmitGuardViolationError`.
2. **One Tool, One Log**: Applications enter the log when the user triggers Odos.
3. **Local-First**: All data is stored in IndexedDB on the user's machine (via Dexie.js).
4. **Deterministic Before Generative**: Standard fields are populated using stored profiles and answer patterns. LLM is invoked only for unmatched open-ended questions.
5. **Minimal Footprint**: The content script injected into every page (`content.js`) is strictly under 50 KB gzipped; the fill and review bundles, loaded from disk only when the applicant starts a fill, are held under 80 KB each; prefill UI is rendered in a closed Shadow DOM to avoid host page CSS pollution or layout shift.
6. **Untrusted Input**: Page DOM and job descriptions are treated as data, never instructions.

## Interactive Fill
Asking before each answer is the default (`settings.fillMode: 'interactive'`; `'review'` fills a step first and reviews after). Design and rollout: `docs/design/interactive-fill-plan.md`.

- **One pause point.** `executeAutofill` takes an optional `confirm` callback (`content/proposal.ts`: `Proposal`, `Decision`). With no callback the engine behaves exactly as before. With one, each field's proposal is shown before any write; the decision is fill (possibly edited), skip or cancel. After the decision the field is read again, so an answer typed on the form, or a control the page replaced, is never overwritten.
- **Groups.** `core/proposalUnits.ts` partitions a pass's fields: the lines of one repeat row, or adjacent address lines, share one proposal. Lines are written in form order. A line whose control an earlier line replaced is carried to the next pass by question key and written without a second card if the new control still offers the value.
- **Rows.** `planDynamicAdditions` counts the rows Odos would add without pressing anything; `confirmRows` asks before `processDynamicAdditions` presses a form's Add button.
- **Run.** `ApplicationRun` supplies both callbacks, holds an awaiting-card state, and stops at `step_done`: the applicant's Continue or the site's own Next moves on, and `autoAdvancePages` is ignored. A trusted Submit or Next while a card waits withdraws the card and holds the press. A change of step under a waiting card ends the run. Learning proposals are detached while cards are asked.
- **Card.** A card opens in read mode: the proposed answer as text, then Approve, Edit or Skip. Edit redraws the card with `cardEditor`, which picks the control from the field (radio buttons or tick boxes for the form's choices, a select for a long list, date, long answer, typed line); a custom dropdown with no listed choices is answered on the page. An untouched editor returns the proposal itself. A proposal with no value opens in the editor.
- **Decisions and learning.** The engine records `field.cardDecision` (approved, edited with the suggested and entered values, or skipped). The review tags each answer with it, and at the last step lists earlier steps' answers (`earlierAnswers`). Cards save nothing: `ApplicationRun.applicantEdits` merges card edits with answers typed on the form, and the submission receipt asks once which to keep; a failed save stays on the receipt with a retry.
- **Panel.** `ReviewPanelController.propose` / `proposeRows` render the card in the closed shadow root. Only trusted events decide a card, a card resolves once, and a second card while one waits is an error. The header character (four CSS-only states) and its bubble repeat the card's question and are hidden from assistive technology.
- **Diagnostics.** Counts of approved, edited, skipped and dropped cards are recorded per page; no values.

## Profiles
`profile.sets` holds the applicant's other country profiles (`core/models/profile.ts`, `ProfileSetSchema`); the profile's own fields are the main one. A set carries a partial `data` overlay: phone, location, address, work authorization. `core/profileSets.ts`: `applyProfileSet` lays the overlay over the shared profile, keeping whatever the set leaves blank. `ApplicationRun.chooseProfileSet` asks in the panel before the first fill when there is more than one and stores the answer on the application (`profileSetId`). Design history: `docs/design/multi-profile-autofill-plan.md`.

**Résumé choice** is separate and per application. A file card's `Proposal.documents` lists the saved files of that role; the panel's "Choose another" returns `documentId` on the decision; `ApplicationRun.confirmCard` stores it with `setApplicationDocument` (`application.documentSelections`) and loads the file before the engine attaches. The engine and `pageFill` re-read selections through `currentDocumentSelections`, since they can change in the middle of a fill.

## Component Layout
- `extension/src/core/`:
  - `models/`: Zod schemas and TypeScript types for `Profile`, `StoredAnswer`, `Job`, `Application`.
  - `storage/`: Dexie database schema and `StorageRepository` interface.
  - `dedupe.ts`: Canonical URL formatting and `dedupeKey` calculation.
  - `settings.ts`: `fillMode`, page advance and page limit.
  - `proposalUnits.ts`: which questions share one card.
- `extension/src/content/`:
  - Injected script running on matching ATS domains.
  - `submitGuard.ts`: Invariant 1 enforcement.
  - `autofillEngine.ts`: the verified-fill loop and the `confirm` pause.
  - `run/`: `ApplicationRun` (steps, stops, cards) and `pageFill.ts` (passes over one step).
  - Shadow DOM UI for the prefill bar, review panel and proposal cards.
- `extension/src/background/`:
  - Ephemeral MV3 service worker.
  - Message router between content scripts, popup, and storage.
  - Alarms and reminder scheduling (`chrome.alarms`).
- `extension/src/dashboard/`:
  - Full-tab options page (React 18 + Tailwind CSS).
  - Profile & Resumes editor.
  - Stored Answers editor.
  - Applications tracker.
  - Settings, backup/export, and wipe data.
- `extension/src/popup/`:
  - Quick popup for checking page recognition status and running Odos.
