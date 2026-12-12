# Autofill research: how Simplify, Jobright and open-source fillers work, and where Odos stands

Last updated 2026-11-30. Sources are listed at the end. Simplify and Jobright are closed source, so their behaviour comes from their help centres, third-party reviews, and an open-source reconstruction of Jobright's extension. Treat claims about their internals as reconstructions, not confirmed implementation details.

## Workday external candidate pages, checked November 30, 2026

UVA and Kean show the following sequence for external applicants. The employer chooses which questions and documents to require. The examples below describe their guides. [UVA applicant walkthrough, page 5](https://hr.virginia.edu/sites/default/files/PDFs/Workday/REC-Applicant%20Process%20External.pdf#page=5) · [Kean applicant walkthrough](https://www.kean.edu/media/wd-applying-job-external-candidate)

| Step | Typical questions and controls shown in the guides |
| --- | --- |
| Quick Apply | Upload a résumé or CV for Workday to parse. The applicant can correct the resulting entries on later pages. |
| My Information | How did you find the opening? Have you worked here before? Enter your legal name, preferred name if applicable, country, address and contact information. |
| My Experience | Enter each employer, position and dates worked. Education, certifications, a portfolio link and supporting documents can also appear here. |
| Application Questions | The employer supplies the questions. Kean’s example asks about a state-issued commercial driving licence and previous employment or education under another name. Each uses a single-choice dropdown. |
| Voluntary Disclosures | Demographic choices and an acknowledgement of the employer’s terms may share a page. Required markers matter individually. |
| Self Identify | The applicant can choose a disability self-identification response. A saved preference and a decision to leave a voluntary field blank are distinct. |
| Review | Inspect the accumulated answers and attachments. The applicant submits the application. |

Nasdaq’s public page identified the Denver data engineering internship. The application route returned a security check in a fresh browser. Its questionnaire and required fields could not be verified. [Nasdaq internship posting](https://nasdaq.wd1.myworkdayjobs.com/Global_External_Site/job/Denver-18-Street/Data-Engineering-Intern---2027-Summer-Internship_R0027379)

The local Workday wizard exercises the six steps from My Information through Review with fictional answers. It records values as each page advances so tests can check the employer-side selection, including multiple values and separate date inputs. The Chromium run also checked a manual résumé attachment and a full page reload where the next two-field screen appeared after a delay. Odos resumed the same application record. Searchable Workday prompts also have separate tests for delayed results, committed selections and retries.

## What the leading tools do

### Simplify Copilot (closed source)

- Builds a profile once and fills standard fields from it. Offers AI-written responses for open questions.
- Reuses a saved answer when **the exact same question** appears again (help centre). Wrong answers are often a bad stored answer, not a fill failure.
- Optional "continuously autofill multipage forms": after you start, it moves through supported pages; otherwise you start each page.
- Per-field toggles ("Fields to autofill") let users turn categories off without deleting data.
- Unsupported sites fall back to a copy-paste view of the profile plus a "request support" button.
- Reviewers report strong results on Greenhouse and Lever and inconsistent results elsewhere, especially custom dropdowns for school, degree and location.

### Jobright (closed source; behaviour from the open-source reconstruction)

The reconstruction is local-only and has no LLM. Its architecture is the most detailed public description of a production-grade filler:

1. **Wait for the page to settle** (DOM quiet for 400 ms) before scanning.
2. **Resume first**, because Workday parses the resume and overwrites fields.
3. **Site adapters only for site quirks** (Workday repeatable panels, Next button). Everything else is a generic engine.
4. **Field scan** with a fixed precedence: comboboxes before text inputs (so the inner input is not double-counted), radios grouped by name or fieldset, Yes/No button groups (Ashby) with the hidden mirror checkbox skipped, rich-text editors, hidden file inputs behind "Attach" buttons.
5. **Question text** read the way a person reads it: Workday `formField-*` label, `aria-labelledby`, `label[for]` or wrapping label preferring its "label"-class child (strips Lever's helper text), `aria-label`, text just before the field, placeholder. If the label is a button word ("Attach"), look outward to the group label.
6. **Classify question → key** with an ordered regex list, most specific first, with `short: true` (only for field-name-like labels) and `not:` exclusions. Learned answers by exact question (0.90), answer bank (all pattern words must appear, 0.88), rules (0.85–0.92), attribute hints (0.70–0.75).
7. **Resolve key → answer** with alternates (`United States`, `USA`, `US`), booleans, "decline" answers, or an explicit **flag for the human** (consent boxes, unknown country-specific eligibility).
8. **Match options** (exact 1.0, prefix 0.9, whole-word contains 0.85, reverse contains 0.8, Jaccard × 0.8). Ties between non-exact options are capped at 0.55 so a coin flip never counts as sure.
9. **Decide:** confidence = classification × match. Below 0.55 flag, 0.55–0.75 fill and flag "check this", above 0.75 fill.
10. **Custom dropdowns:** full pointer sequence, type, wait up to 2.5 s (Workday needs Enter), wait for the list to stop changing, pick, verify the displayed value. Queries tried in order: answer, shorter form, alternate, empty query.
11. **Rescan** after each pass, because answers reveal follow-up questions; keep watching 5 s for late sections.
12. **Learning:** flagged question fields (3+ words, never passwords/SSN/DOB) get change/blur listeners. When the user answers, a proposal is queued and shown in the side panel with ✓/✕.
13. **Multi-page:** clicks Next, waits for the page signature to change, stops at review/submit pages, validation errors, or flagged required fields.
14. **Invisible until Fill:** no DOM changes before the user presses Fill, to avoid breaking React hydration.
15. **Frames:** the background fans the Fill message to every frame; each frame decides whether it has a form.

### Other open-source fillers studied

- **autocomplete (Sri-Ln)**, live-traced on Workday tenants: popups attributed by aria-controls or "appeared since the click", never "any listbox"; pill lists excluded; catalogue prompts search only on Enter; read options only after the list stops growing; never send Escape when nothing is open (it cancels the last answer); blur the field after picking (Workday keeps a pick only once focus leaves).
- **Workday-Autofill-Assistant, Punto, workday-autofill:** native setter + input/change for React; Enter (keydown, keypress, keyup with key codes) for Workday search; button-style dropdowns open a portal listbox.
- **Auto-Apply-Helper (Greenhouse):** react-select via focus, full pointer click on the input, prototype setter + input event, wait for `react-select-<id>-listbox`, click the best option.
- **react-select source:** opens on control mousedown once the input is focused; input blur clears the input and closes the menu; Enter selects the focused option.

## Odos parity

| Capability | Jobright reconstruction | Odos |
|---|---|---|
| Wait for page to settle before scanning | Yes | Yes |
| Host-first adapter selection | Yes | Yes |
| Combobox scanned before its inner input | Yes | Yes |
| Radio / checkbox groups by name or container | Yes | Yes |
| Yes/No toggle button groups (Ashby) | Yes | Yes, with a submit guard |
| Question text without helper/error text | Yes | Yes |
| Ordered classification rules with exclusions | Yes | Yes |
| Answer bank with scored matching | Yes | Yes (scored lexical + optional on-device semantic tier) |
| Confidence floor, "check this" band | Yes | Yes (verified / to check / needs review) |
| Ties between non-exact options capped | Yes | **No** (first best wins) |
| Dropdown: pointer sequence, type, Enter, settle, verify | Yes | Yes |
| Dropdown: shorter / alternate / empty queries | Answer, short, alternate, empty | Answer, one shorter form |
| Rescan for follow-up questions | Repeated + 5 s watch | One extra pass |
| Learning from answers typed on the page | Yes (✓/✕) | Yes (✓/✕ in the panel) |
| Frames: only the frame with the form fills | Yes | Yes |
| Resume first | Yes | Workday skipped by design; others in field order |
| Fill modes: only empty fields / only focused field | Yes | **No** (overwrites) |
| Multi-page Next navigation (Workday) | Yes | Yes (Workday + generic wizards; resumes across reloads; stops at Review) |
| Rich-text editors via paste event | Yes | contenteditable via insertText only |
| Hidden file inputs behind "Upload" buttons (SuccessFactors) | Yes | **No** |
| Diagnostics | Live-scan test | Console table, Copy diagnostics, `npm run scan` |

## Recommended next steps, in order

1. **Only-empty fill mode as the default**, with "overwrite" as an option. Prevents Odos from replacing values the user or a resume parser already set.
2. **Tie cap** in `dropdownResolver.resolveOption`: two non-exact options at the same score must not auto-select.
3. **Answer alternates** in the profile (`United States` / `USA` / `US`, school abbreviations) and an empty-query last attempt for dropdowns.
4. **Continuous rescan** for a few seconds after filling, not a single pass.
5. **Resume first** on Greenhouse/Lever/Ashby when the site parses resumes into fields.
6. **Rich-text paste** for Quill/Draft.js/ProseMirror editors.

## Update, December 11, 2026

Done in this pass (item 3's empty-query attempt is now in):

- **Searchable dropdowns**: when typing the saved answer filters the list to nothing ("Bachelor of
  Science" against a list holding "Bachelor's Degree"), the search is cleared and the full list is
  matched instead. Skipped for creatable selects and Workday catalogue prompts.
- **Option matching**: among options in the same synonym category the closest wording wins;
  options that classify into a different category ("No, I will not require sponsorship" for a Yes
  answer, "Nevada" for "VA") are excluded from fuzzy tiers. State and province codes match full
  names in both directions.
- **Label coverage**: legal/given/family name, current/home city, post code, mailing/residential
  address, gender identity, company name.
- **Learned answers**: demographics, links and "how did you hear" now apply to all applications
  instead of only the one they were typed into.
- **Review panel**: one panel per run, updated in place; shows a compact working state during
  fill; stays minimized if minimized; "go to question" no longer focuses dropdowns (focus opened
  their menus). Formhand follows the same rule: scroll, never focus.

Still open, most valuable first:

1. Interactive fill (approve or edit each answer): see `docs/design/interactive-fill-plan.md`.
   Country-specific address sets are built: `docs/design/multi-profile-autofill-plan.md`.
2. Demographics (gender, ethnicity, veteran, disability) exist only as saved answers; a profile
   section would fill them on first use. Formhand matches these exact-only, which Odos should keep.
3. "Do you have N+ years of experience with X" yes/no questions, answerable from profile dates.
4. Greenhouse location type-ahead: fall back from "City, State, Country" to "City, State" to "City".
5. Items 1, 2, 4, 5 and 6 of the list above.

## Sources

- [Simplify help: Manage Copilot autofill settings](https://help.simplify.jobs/en/articles/8686025-manage-copilot-autofill-settings)
- [Simplify help: Use Copilot to autofill applications](https://help.simplify.jobs/en/help/articles/2415391-autofill-skills-on-job-application)
- [Simplify help: Autofill not supported?](https://help.simplify.jobs/articles/8717287-autofill-not-supported)
- [Simplify Copilot review (Jobright blog)](https://jobright.ai/blog/simplify-copilot-review-2026-features-pricing-and-top-alternatives/)
- [Simplify extension review (HirePilot)](https://hirepilot.co/simplify-extension-review-does-it-actually-work/)
- [reverse-engineered-jobright (open-source reconstruction)](https://github.com/danishhraza/reverse-engineered-jobright)
- [Jobright vs Simplify (JobWizard, a competitor)](https://jobwizard.ai/blog/jobright-vs-simplify)
- [Sri-Ln/autocomplete](https://github.com/Sri-Ln/autocomplete), [Workday-Autofill-Assistant](https://github.com/ankitsharma38/Workday-Autofill-Assistant), [Punto](https://github.com/puneet20011/Punto), [workday-autofill](https://github.com/Prajay-vats/workday-autofill), [Auto-Apply-Helper](https://github.com/Kaitzz/Auto-Apply-Helper)
- [react-select Select.tsx](https://github.com/JedWatson/react-select/blob/master/packages/react-select/src/Select.tsx)
