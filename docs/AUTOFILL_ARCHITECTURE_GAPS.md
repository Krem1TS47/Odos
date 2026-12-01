# What keeps Odos from filling job applications correctly

## Single-page application update · December 1, 2026

Greenhouse, Lever and Ashby now keep the review open when a required question is unanswered or a form changes a previously verified answer. Odos rechecks the application when the applicant presses Submit. A newly required question or a reverted email can therefore reopen review even after the panel showed the application was ready. [Submission and change handling](../extension/src/content/run/singlePageReview.ts)

| Platform | What the adapters now verify |
| --- | --- |
| Greenhouse | Saved classic and modern boards establish the expected questions, labels and required flags. The browser fixture verifies that both Python and SQL remain selected on the form. [Greenhouse regressions](../tests/unit/greenhouse_review.test.ts) |
| Lever | Custom question cards retain their prompts and option labels. The structured location check compares the displayed city with the value Lever stores for submission, including after the form replaces the control. [Lever regressions](../tests/unit/lever_adapter.test.ts) |
| Ashby | The saved application exposes 16 questions across two sections. Odos recognizes required custom toggles and grouped disclosure choices and excludes the separate résumé-import widget. [Ashby regressions](../tests/unit/ashby_adapter.test.ts) |

All three local Chromium flows passed with the packaged extension. Each fixture preserved an applicant's existing answer, exposed unfamiliar questions, and caught a changed email, including a silent change at submission time. Each received exactly one application after correction, with the expected date and choices. [Packaged browser test and payload assertions](../tests/e2e/single-page.mjs)

On public postings, all three employer forms retained fictional contact details and showed questions for review. Outbound requests were blocked before filling. Lever also retained the contact details in its native submission data. Acceptance by the employers' servers, choices that require a live lookup and the original Nasdaq Workday failure remain unverified. [Anthropic on Greenhouse](https://job-boards.greenhouse.io/anthropic/jobs/5183044008) · [Palantir on Lever](https://jobs.lever.co/palantir/ac978161-6f46-4f6b-ad9e-a258e642751c/apply) · [Ashby on Ashby](https://jobs.ashbyhq.com/ashby/0020099f-9bb3-4da9-9808-4556564f5301/application)

## Workday implementation update · December 1, 2026

Odos now inventories visible Workday questions separately from its supported writers. Before advancing, it rediscovers the step and compares each expected answer with the live widget, including replacement controls, date segments and complete selection sets. A changed answer returns to review with the value Workday displays. For an unfamiliar widget whose value Workday does not expose, the applicant can confirm that individual question on the form. [Question inventory](../extension/src/content/adapters/workdayQuestions.ts) · [Pre-navigation checks](../extension/src/content/run/pageFill.ts) · [Rollback and late-question regressions](../tests/unit/workday_review_gate.test.ts)

The implementation also preserves populated fields, matches repeated rows to profile records, records separate answers for those rows, honors review-only preferences and scopes remembered corrections. The dashboard and build share the profile importer. The popup offers manual copying, and the review panel supports application-specific documents and editable drafts from saved material. Submission detection uses receipt evidence. [Repeated rows](../tests/unit/repeat_row_identity.test.ts) · [Answer policy](../tests/unit/answer_policy.test.ts) · [Documents and drafts](../tests/unit/application_documents.test.ts) · [Profile round trips](../tests/unit/yaml_config.test.ts) · [Receipts](../tests/unit/dedupe.test.ts)

The findings below describe the November audit and its original reproductions.

**Architecture audit · November 30, 2026.** Reviewed the local Odos checkout at `3852826`, including the uncommitted Workday fixes. The competitor evidence comes from the Chrome packages Google served on the audit date and the vendors’ own product guides. The failure cases below used fictional applicant data and local forms.

**The first architectural change should be to what Odos counts as complete.** Today a question can disappear from review because discovery missed its control. A discovered field can earn a verified status for an answer the applicant never authorized. A correctly written value can also keep that status after the employer’s form replaces it. Adding more field mappings would help coverage while leaving all three failures possible. [Discovery](../extension/src/core/controlClassifier.ts#L62) · [Fill and reconciliation](../extension/src/content/autofillEngine.ts#L409) · [Decision to advance](../extension/src/content/run/applicationRun.ts#L84)

## What Jobright and Simplify actually implement

| Tool | Evidence from the shipped implementation | What the applicant can expect |
| --- | --- | --- |
| **Jobright Autofill 1.27.2** | The package declares separate scripts for field discovery and resuming application-related work. Its helper bundle contains Workday-specific readiness checks, active-step and footer selectors, education and employment section lookups, and handlers for individual year, month and day inputs. | Jobright describes using career data and a résumé on supported applications, including Workday, Greenhouse, Lever, iCIMS, Ashby and Workable. The applicant reviews the result, completes missing answers and submits. The comparison here is with the Autofill extension. [Published extension](https://chromewebstore.google.com/detail/jobright-autofill/odcnpipkhjegpefkfplmedhmkmmhmoko) · [Vendor walkthrough](https://jobright.ai/blog/supercharge-your-job-search-with-jobright-autofill/) · [Autofill and Agent workflows](https://jobright.ai/tools/ai-job-apply) |
| **Simplify Copilot 3.1.17** | The package includes a top-frame panel restoration script and an all-frame content script. Its main bundle reads Workday’s active step, scopes repeated experience rows, and dispatches résumé and cover-letter file fields to separate handlers. | Applicants can choose documents, control which field groups get filled, enable continuous filling on supported pages, and reuse an answer to an identical question. Supported paid features can draft responses. The applicant reviews each page and submits. [Published extension](https://chromewebstore.google.com/detail/simplify-copilot-autofill/pbanhockgagggenencehbnadejlgchfc) · [Autofill guide](https://help.simplify.jobs/en/help/articles/2415391-use-copilot-to-autofill-applications) · [Field and page settings](https://help.simplify.jobs/articles/8686025-manage-copilot-autofill-settings) |

Package observations came from Jobright’s manifest and `helper-app.41ea2652.js`, and Simplify’s manifest and `contentScriptMain.js`. Field-level accuracy for either commercial tool on the same employer applications remains unmeasured. An independent, inspectable example is Autograph’s Workday adapter. It derives employer and field identifiers, flags some fields as employer-specific, and reads selected chips back from the widget. Those are concrete design choices Odos can evaluate independently. [Autograph Workday source](https://raw.githubusercontent.com/tonybolivar/autograph/main/src/adapters/workday.js)

**Odos already has a working foundation.** It has dedicated Workday, Greenhouse, Lever and Ashby adapters plus a generic fallback. The updated Workday flow handles native and custom controls, repeated rows, segmented dates, unknown-question review and continuation after reload. Its six-step test checks the values saved on Next and stops at Review. The rescan now runs up to five passes and exits when it finds no new controls. The remaining weakness is what qualifies as a discovered question, an authorized answer and a durable result. [Adapter registry](../extension/src/content/adapters/index.ts#L15) · [Workday wizard test](../tests/unit/workday_application.test.ts#L28) · [Current rescan loop](../extension/src/content/run/pageFill.ts#L29)

## Where correctness breaks

### 1. A missing control also disappears from the list of unanswered questions

A visible, required Workday-style button with `role="checkbox"` and `aria-checked="false"` produced **zero discovered fields**. With a Next button present, Odos chose to advance. The employer could still reject that attempt, but the applicant would have no corresponding question in the Odos panel. A separate entry gate also rejects a short generic form containing only first name and email before an adapter can inspect it. [Control inventory](../extension/src/core/controlClassifier.ts#L62) · [Frame gate](../extension/src/content/run/frameGate.ts#L16) · [Navigation check](../extension/src/content/run/applicationRun.ts#L84)

Inventory visible question groups independently of the controls Odos knows how to write. Give each question an outcome, including *manual control* and *missing answer*. Before Next, compare that inventory with the active step. This allows the panel to point to a required question even on the first day a new widget appears.

### 2. The resolver confuses a plausible answer with permission to enter it

A fictional profile listing only Canada as an authorized country answered **Yes** to U.S. work authorization. Leaving sponsorship unspecified produced **No**. Both were marked verified. In a separate check, an exact saved answer with `autoFill: false` was written to the form. The country resolver checks whether the country list is nonempty, sponsorship defaults to false, and the saved-answer flag lowers confidence while still permitting the write. The dashboard explicitly offers manual review. [Eligibility resolver](../extension/src/core/fieldSchema.ts#L329) · [Profile defaults](../extension/src/core/models/profile.ts#L39) · [Saved-answer decision](../extension/src/content/autofillEngine.ts#L159) · [Dashboard control](../extension/src/dashboard/components/AnswersEditor.tsx#L303)

Represent unknown, yes and no separately. Match eligibility to the jurisdiction asked about. Apply the applicant’s review preference before any writer runs, regardless of whether a rule, saved answer or model supplied the candidate. Keep factual confidence and permission to fill as distinct decisions.

### 3. Reruns can overwrite corrections, and verification can expire unnoticed

A populated first-name field containing an applicant correction was overwritten by the profile. In another form, the page restored its old nonempty value **180 ms** after Odos wrote the intended name. The page result still reported **one verified field** and allowed Next. Reconciliation runs after 50 ms and discards its return value. Later scans reuse the status for the same element, label and type. Checking that a required field contains *something* cannot catch this failure. [Writer and reconciliation](../extension/src/content/autofillEngine.ts#L393) · [Element reuse](../extension/src/content/run/pageFill.ts#L33) · [Required-answer check](../extension/src/content/run/fieldValues.ts#L52)

Track the initial value, intended value, who supplied it, and the last committed value read from the widget. Preserve existing answers and manual corrections by default. Re-read Odos-written values after dependent updates and immediately before Next. A disagreement should reopen the field for review. Apply the same rule to the whole selection set. The current native multiselect can retain “None of the above,” add “SQL,” and verify the contradictory pair. [Multiselect writer](../extension/src/core/filler.ts#L253)

### 4. Repeated records lack an identity that survives a step change

With two prefilled employers in the reverse order of the profile, Odos rewrote both rows in profile order. The local answer snapshot then retained only the last employer because both controls shared the name `company`. Even when the on-page rows are right, that snapshot cannot reconstruct both records. [Row indexing](../extension/src/core/controlClassifier.ts#L513) · [Profile lookup](../extension/src/content/autofillEngine.ts#L136) · [Snapshot key](../extension/src/content/run/fieldValues.ts#L102) · [Continuation record](../extension/src/content/run/applicationRun.ts#L325)

Match existing experience and education rows by available identity evidence, such as employer, title and dates. Ask when two rows are indistinguishable. Preserve a stable key for each application, step, row and question in the saved record. This also gives a rerendered control a way to reconnect to its prior answer.

### 5. “Fill & remember” can reinforce the answer the applicant corrected

Starting with a saved **Yes**, correcting a similar question to **No**, then remembering it with the matched answer ID left **Yes** in storage with both question patterns. The panel passes the edited value, but storage adds the new pattern to the old record and returns before comparing the text. Saved answers also have no employer or role scope. An identical question about prior employment can legitimately have different answers at two companies. [Panel save path](../extension/src/content/run/applicationRun.ts#L449) · [Storage update](../extension/src/core/storage/repository.ts#L287) · [Answer schema](../extension/src/core/models/answers.ts#L11)

Make an edit replace or create the answer the applicant actually approved. Distinguish a reusable personal fact from an employer-specific or application-only answer. Test the next fill and an unrelated employer after each correction.

### 6. A job title can be mistaken for a submission receipt

The Workday confirmation detector returned true for an unsubmitted application at `…/Customer-Success-Manager_R1/apply`. It searches the entire URL for words including “success.” The run observes DOM changes and uses that detector to mark the application submitted. On a later run, duplicate protection can then interrupt a genuine attempt to finish. [Workday confirmation detector](../extension/src/content/adapters/workday.ts#L215) · [Submission observer](../extension/src/content/run/applicationRun.ts#L496) · [Duplicate protection](../extension/src/content/run/applicationRun.ts#L170)

Require an employer confirmation element, an unambiguous confirmation route for that job, or the applicant’s explicit confirmation. Keep “reached Review,” “applicant submitted,” and “receipt observed” as separate states.

## Coverage gaps after the correctness fixes

- **Supported-site coverage needs an explicit fallback.** Jobright names iCIMS and Workable among its supported platforms. Odos registers four dedicated adapters and routes other eligible forms through a generic adapter. If discovery fails entirely, its popup can suggest reopening the application page. Simplify offers a copy-from-profile route on unsupported sites. For Odos, expose that fallback directly from the popup and promote individual platforms to dedicated support when representative question and widget tests pass. [Odos adapter registry](../extension/src/content/adapters/index.ts#L15) · [Popup failure path](../extension/src/popup/App.tsx#L82) · [Simplify unsupported-site guide](https://help.simplify.jobs/articles/8717287-autofill-not-supported)
- **Profile data can disappear before filling begins.** Exporting and re-importing a populated profile dropped its street address, postal code and availability. A current job with a blank end date lost its current-job flag. An apparently unknown Workday question can therefore reflect a data round-trip failure. Use one versioned contract for dashboard import, export and build-time seeding, with checks that compare the resulting profile field by field. [YAML export](../extension/src/core/config/yamlExporter.ts#L9) · [YAML import](../extension/src/core/config/yamlConfigLoader.ts#L94) · [Build-time seeding](../scripts/build.js#L55)
- **Document selection and essay drafting are separate gaps.** Odos loads a default résumé for a run, asks for manual Workday uploads, and sends its semantic matcher the question, options and saved answers. A project mentioned only inside the résumé cannot supply evidence for a new essay through that interface. Simplify exposes per-application document choice and contextual drafts. Keep a manual handoff for unsupported uploads. Introduce document roles and applicant-reviewed drafts as separate improvements. [Run setup](../extension/src/content/run/applicationRun.ts#L158) · [Workday upload policy](../extension/src/content/autofillEngine.ts#L356) · [Semantic request](../extension/src/core/semantic/types.ts#L17) · [Simplify workflow](https://help.simplify.jobs/en/help/articles/2415391-use-copilot-to-autofill-applications)

## Release criteria and repair order

Start with the authorization, review-only, and false-confirmation cases. They can misrepresent an applicant or block a return visit. Next, give every visible question a durable identity, preserve existing values, and recheck answers before navigation. Then repair correction memory, profile round-tripping and document coverage. Add each reproduced case to the suite alongside its fix.

| Measure on representative employer flows | Proposed release check |
| --- | --- |
| Required-question coverage | Independently enumerate the visible required questions on each step. Every one has a correct saved answer or an actionable review item before Next. |
| Accuracy of known answers | Compare the employer form’s saved payload or Review summary against the fictional candidate’s expected answers, including every selected option and repeated row. Record wrong writes separately from unresolved questions. |
| Preservation and recovery | Reorder prefilled rows, manually change a value, replace a control, delay a conditional question and reload mid-application. Every correction and row must survive or trigger an explicit review. |
| Consent and submission state | Across the regression cases, require zero writes for review-only or unsupported eligibility answers, zero false submissions, and zero final Submit clicks. |

**Evidence boundary.** All 307 existing tests passed during this audit. The six-step fixture checks saved values and navigation, while the saved-HTML scanner explicitly lacks employer JavaScript. The additional failure probes used the current Odos functions with synthetic DOM and IndexedDB. The Nasdaq application previously stopped at a security check, so its exact failure remains unconfirmed. These results identify defects and supply regression cases. A production accuracy percentage would require independently labelled employer flows. [Wizard fixture](../tests/fixtures/workday/applicationWizard.ts) · [Saved-page scanner](../tests/live/scan.test.ts#L7)
