# Odos: Local-First Job Application Autofill

Odos is a Manifest V3 Chrome extension that fills job applications from your own profile and answer bank, asks you before it enters each answer, shows you what it did in a review panel, and logs every application locally. Nothing leaves your machine.

> **Safety:** Odos never clicks the final Submit button. It asks, you approve, you review, you submit.

---

## Contents

1. [How Odos gets its data (read this first)](#1-how-odos-gets-its-data-read-this-first)
2. [First-time setup](#2-first-time-setup)
3. [The update loop: after every code or config change](#3-the-update-loop-after-every-code-or-config-change)
4. [Using Odos on an application](#4-using-odos-on-an-application)
5. [Teaching Odos new answers](#5-teaching-odos-new-answers)
6. [Troubleshooting](#6-troubleshooting)
7. [Diagnosing a page that fills badly](#7-diagnosing-a-page-that-fills-badly)
8. [Supported sites](#8-supported-sites)
9. [Development](#9-development)

---

## 1. How Odos gets its data (read this first)

Edit your information in the Application Hub under **Profile** and **Saved answers**. Odos uses the data saved in this Chrome profile on the next autofill run. Rebuilds and extension updates leave it in place.

For a copy of your profile, saved answers, jobs, and applications, use **Settings → Export All Data (JSON)**. Keep separate copies of your uploaded documents.

### Where to enter common answers

| Question on forms | Add it to |
|---|---|
| Gender, race, veteran, disability | Saved answers (category `demographic`) |
| Street address, postal code | Profile → Address |
| Earliest start date, notice period, years of experience, salary, relocation | Profile → Availability & Preferences |
| Pronouns, Twitter/X | Profile → Contact |
| Custom screening questions | Saved answers, or save one from the review panel (section 5) |

---

## 2. First-time setup

### Prerequisites

- Node.js 20+ and npm 10+
- Google Chrome (Edge and Brave work the same way)

### Install dependencies

```bash
npm install
```

**Behind a corporate proxy** (error `SELF_SIGNED_CERT_IN_CHAIN`): export your system certificates and point npm at them once.

macOS:

```bash
security find-certificate -a -p /Library/Keychains/System.keychain /System/Library/Keychains/SystemRootCertificates.keychain > ~/.npm-ca.pem
npm config set cafile ~/.npm-ca.pem
npm install
```

Windows (PowerShell): ask IT for the proxy root certificate (`.pem` or `.cer`), then `npm config set cafile C:\path\to\root.pem`.

### Build

```bash
npm run build
```

The build prints a **build id** such as `Build id: 20261103-1530`. The extension is written to `extension/dist/`.

### Load into Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension/dist` folder **inside this repository**, for example:
   - macOS: `/Users/<you>/ben/Odos/extension/dist`
   - Windows: `C:\Users\<you>\...\Odos\extension\dist`
4. Check the Odos card: its version reads `2.0.0 (build <id>)` and the id matches the one your build printed.
5. Pin the Odos icon to the toolbar. Open the Application Hub to enter your profile and saved answers. Upload your résumé in Profile.

---

## 3. Updating the extension after a code change

Save profile and answer changes directly in the Application Hub. For changes to extension code, follow these steps:

1. **Rebuild:** `npm run build`. Chrome runs what is in `extension/dist`, which only changes when you build.
2. **Reload the extension:** on `chrome://extensions`, click the circular arrow on the Odos card. Confirm the build id in the version matches the build you just ran.
3. **Reload the application tab** (Cmd/Ctrl+R). Tabs opened before the reload keep running the old content script, or none at all.

Open **Review tools** in the review panel to see its `build <id>`. If it shows a different id than your last build, Chrome is running old code.

---

## 4. Using Odos on an application

1. Open the **application form itself** (the page with the inputs), not the job description.
2. Open the Odos toolbar popup, check the role and employer, and select **Fill application**. The keyboard shortcut is **Alt+Shift+O**.
3. Odos scans the active step and leaves existing answers alone. For every other question it shows a card in the on-page panel before it enters anything (see [Approving answers](#approving-answers)), then checks for questions revealed by those answers.
4. When the step's cards are answered, the panel shows the review: questions that still need you first, then every answer on the step marked **Approved**, **Edited by you** or **Skipped**. Select **Go to question** to focus the employer’s field. On supported fields, expand **Answer in Odos** to fill an answer. On the last step the review is headed **Review before you submit** and also lists the answers from earlier steps.
5. Review the form and use the employer’s **Submit** button. Once the submission is recorded, Odos lists every answer you changed or wrote and asks which to remember (see [Teaching Odos new answers](#5-teaching-odos-new-answers)). Odos updates your application to **Submitted** when it recognizes the employer’s confirmation, including after a same-site redirect. If the status stays at **Prefilled**, you can record the submission using **Already submitted? Record it** in the panel or update it in the dashboard.

When a supported posting has a **Submitted** record, Odos shows a small dated marker and blocks Apply, Prefill and submission for that posting. Select **View application** in the marker or popup to open the matching record, including a manually logged applied link. The record stays in your local browser profile. After 90 days, it moves to **Dashboard → Applications → Archive** and you can apply again. You can correct a mistaken submission status in the dashboard.

### Profiles

Profiles are per country: keep one for each country you apply in, with its own address, phone and work authorization.

- **Make one:** Application Hub → Profile → **Country profiles** → **Add a country profile**. Name it after the country and fill in the address, phone, location and work authorization for jobs there. Anything left blank comes from your main profile (the details at the top of the page). Select **Save changes**.
- **Choose one:** with more than one profile saved, Odos opens every new application with **Which profile should Odos use?** before it writes anything. Each choice shows its location and phone. A profile whose country matches the job is marked, never preselected. Closing the panel stops the run with nothing filled.
- **It is remembered per application:** later steps, reloads and reruns of the same application do not ask again. The review shows **Profile: <name> · Change**; Change asks again and replaces the answers on the current step that came from the profile. Answers you typed are kept.
- **Shared by every profile:** name, email, links, education, work experience, skills, documents and saved answers.

### Choosing a résumé

Which résumé to attach is chosen on each application, at the résumé question, not in a profile.

- Upload your résumés under Application Hub → Profile → **Application documents** and mark one as the default.
- When Odos reaches a résumé upload it shows a card with the default file: **Attach**, **Choose another** or **Skip**. Choose another lists every saved résumé; pick one and select **Attach**. The same works for a cover letter upload.
- The choice is kept for that application, so a later step or a rerun attaches the same file. It does not change your default.
- On Workday, and when Odos fills first and reviews after, pick the file under **Application documents** in the review; Workday uploads are still done by you on the form.

### Approving answers

By default Odos asks before each answer. Nothing is written to the form until you decide.

- **A card per question.** The card shows the question, the answer Odos would enter and where it came from (your profile, a saved answer), then three choices: **Approve**, **Edit** or **Skip**. Approve enters the answer and Skip leaves the field alone. Enter approves and Esc skips while the panel has focus.
- **Edit matches the question.** Edit opens an editor of the same kind as the form's control: the form's own choices as buttons or tick boxes, a dropdown for a long list, a date picker, a large box for a long answer, or a line to type in. **Use this answer** enters your version; **Cancel edit** (or Esc) puts Odos's answer back. For a custom dropdown whose choices Odos cannot list, Edit asks you to pick in the employer's control, and Odos carries on once you have.
- **No saved answer.** The card opens in the editor: answer and select **Fill**, or skip it.
- **Groups.** An address block, a job or a school is one card with a line per question. Edit opens every line; leave a line empty to skip just that line.
- **Rows.** Before Odos presses a form's **Add** button for work experience, education or websites, it asks. **Don't add** leaves the section as it is.
- **Files.** Odos asks before attaching a saved résumé or cover letter, and **Choose another** lists your other saved files (see [Choosing a résumé](#choosing-a-résumé)).
- **You stay in control of the page.** Typing on the form while a card waits is kept. Pressing the employer's **Submit** or **Next** while a card waits stops the questions and holds the press; the panel says why, and **Recheck answers** or **Continue** asks the rest. Closing the panel stops the run.
- **The next step is your call.** On step-by-step applications Odos stops when a step's questions are answered. Select **Continue** in the panel, or use the employer's own **Next** button; Odos then asks about the next step.

The small character beside the Odos name stands still while a card is waiting, with the card's question in its bubble, and turns while Odos is filling.

To have Odos fill a page first and show you afterwards, choose **Fill the page, then show me what was entered** in **Dashboard → Settings → How Odos fills**. The rest of this section describes that mode where it differs.

### Multi-page applications

On step-by-step applications (Workday, and wizards on other sites), Odos works through the pages under one application record, and the panel shows the page number and step name. When it asks before each answer, it stays on a step until you select **Continue** or the employer's **Next**. In fill-then-review mode it fills a page, clicks **Next** / **Save and Continue**, and fills the next one. Odos stops, and tells you why, when:

| Stop | What to do |
|---|---|
| Reached the review page | Check everything and submit yourself. Odos never clicks Submit |
| Required fields need your answer | Answer them, then press **Continue** in the panel |
| Workday changed an answer after filling | Compare the intended and displayed values. Correct the field, or select **Use the current answer** to accept the displayed value |
| Workday uses an unfamiliar control | Answer on the employer’s form. If the widget hides its value from Odos, the panel asks you to confirm that specific question |
| The page shows errors, or did not change after Next | Fix the errors, then **Continue** |
| The Next button submits the page to the server | Click Next yourself. Odos fills the next page automatically when it loads |
| Page limit reached | **Continue** to keep going |

Turn automatic page advance off, or change the page limit, in **Dashboard → Settings → Multi-page applications**. Automatic page advance applies to fill-then-review mode only. Closing the panel stops a run.

### Greenhouse, Lever and Ashby

On these single-page applications, the review panel lists unfamiliar questions, including questions that appear after you choose an answer. If the employer changes an answer, the panel shows what Odos intended and what the form now contains. Correct it on the form or choose **Use the current answer**. For a widget whose answer Odos cannot read, check the selection on the employer's form and confirm that question in the panel.

Select **Recheck answers** after reviewing the questions. You can leave optional questions blank. When you click the employer's **Submit** button with review active, Odos reads the form again. If an answer changed or a required question appeared, the panel identifies what needs attention before you try again.

Embedded forms (a company careers page with a Greenhouse or Lever form inside an iframe) are handled: only the frame that holds the form is filled.

On Workday, expand **Application documents** in the panel to choose a saved résumé or cover letter, then attach that file through Workday’s upload control. Essay drafts appear for editing when Odos has relevant saved material. On unsupported forms, **Copy from profile** in the popup lets you copy an individual saved detail.

On a careers site outside the built-in list, **Try autofill** checks the tab for an application form. Pages Chrome protects (`chrome://`, the Web Store) cannot be filled.

---

## 5. Teaching Odos new answers

Odos learns from answers you give, in four ways:

- **On the page:** answer a question Odos left blank (or fix one marked "to check"). The panel shows **Remember for next time?** with that question and your answer. Click ✓ to save, ✕ to ignore.
- **In the panel:** expand **Answer in Odos**, choose where to reuse the answer, and select **Fill & remember**.
- **After you submit:** cards never ask about remembering. Once the submission is recorded, Odos asks one question: it lists every answer you edited on a card, wrote on a card or typed on the form, with what Odos had suggested, and you tick the ones to remember. If saving fails, the list stays with **Retry save**. If the panel was closed when the confirmation page appeared, those answers are saved as drafts with autofill off.

Saved answers appear in **Dashboard → Saved answers**, where you can edit their phrasings, change the answer, or turn autofill on or off.

---

## 6. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Nothing changes after editing code | Not rebuilt, or tab not reloaded | Section 3 |
| Old name, email, school or job filled | Older details in the Application Hub | Update and save your details under **Profile**, then start a new autofill run |
| Resume never attached | Resume not in the stored profile, or the site is Workday | Check Dashboard → Profile → Resumes. Workday uploads must be done by hand (Workday breaks on scripted uploads) |
| "No application form found in this tab" | You are on the job description, or the form has not loaded | Open the application page, wait for it to load, run again |
| "Odos cannot run on this page" | A browser-protected page | Use a normal tab |
| Panel shows a build id that is not your latest | Chrome loaded a different folder or an old build | `chrome://extensions` → Odos → **Details** → check the source path, then section 3 |
| Gender, address, start date, salary left blank | No data for them | Section 1, "Where to enter common answers" |
| A dropdown shows "to check" | The widget ignored the scripted click | Pick the option by hand. Then send diagnostics (section 7) |
| A custom question is left blank | No stored answer close enough | Answer it once on the page and click ✓ |
| Answer typed into the wrong field | Bug | Copy diagnostics (section 7) and report it |

---

## 7. Diagnosing a page that fills badly

**From the browser:**

1. Open DevTools (Cmd+Option+I / Ctrl+Shift+I) → **Console**, set the level filter to include **Verbose**.
2. Run Odos.
3. Expand `[Odos] run diagnostics — build …`: a table of every field with its question text, type, status, reason and value. `[Odos:combobox]` lines show each dropdown step (opened, typed, pressed Enter, which list it read, what it clicked).
4. In the panel, **Review tools → Copy diagnostics** puts the same report on your clipboard.

The `reason` column explains each outcome:

| Reason | Meaning |
|---|---|
| `no_match` | No profile value or stored answer for this question |
| `no_option_match` | Odos had an answer but no option was a close enough match |
| `no_results:enter:…` | The dropdown's search returned nothing |
| `popup_not_found` | The dropdown's list never appeared |
| `selection_not_confirmed` | Odos clicked an option but the widget did not show it |
| `workday_upload_requires_human` | Workday resume upload, by design |

Multi-page runs also print a status line per page. The panel explains the stop reason alongside its next action.

**Offline, from a saved page:** save the application page (File → Save Page As → "Webpage, HTML only"), then:

```bash
npm run scan -- ~/Downloads/application.html https://jobs.lever.co/company/id/apply
```

This prints the adapter Odos picks and, for every field, the question text it reads, what it maps to, and the value it would use. Site JavaScript does not run in a saved page, so custom dropdowns show `popup_not_found` there; everything else is accurate.

---

## 8. Supported sites

| ATS | Detection | Pages | Notes |
|---|---|---|---|
| Greenhouse (classic and job-boards) | host, form markers | single | React-Select dropdowns, async School/Location search |
| Lever | host, form markers | single | Native selects, radio and checkbox cards |
| Ashby | host, `_systemfield_` markers | single | Yes/No toggle buttons, location typeahead |
| Workday | host, `data-automation-id` markers | multi: footer "Save and Continue", stops at Review | Prompt typeaheads that search on Enter, "+ Add" sections. Resume upload is manual |
| Anything else | Generic adapter | multi: buttons labelled Next / Continue | Any page that looks like an application form |

Content scripts load automatically on Greenhouse, Lever, Ashby and Workday hosts. On other sites, select **Try autofill** in the popup to check the current page.

---

## 9. Development

```bash
npm run typecheck   # TypeScript
npm test            # unit tests (vitest + jsdom), including behavioural simulations of react-select and Workday prompts
npx playwright install chromium  # once, for the application browser tests
npm run test:e2e:applications     # build and test Greenhouse, Lever and Ashby in Chromium with local employer fixtures
npm run build       # writes extension/dist and prints the build id
npm run scan -- <saved.html> [url] [backup.json]  # dry-run on a saved page
```

Where things live:

| Path | Responsibility |
|---|---|
| `extension/src/content/index.ts` | Content-script bootstrap and message listener only |
| `extension/src/content/run/applicationRun.ts` | One run across pages: fill, decide, advance, panel, submission |
| `extension/src/content/run/pageFill.ts` | Fill the step on screen |
| `extension/src/content/run/{messaging,fieldValues,learning,frameGate}.ts` | Background calls, reading field values, learning listeners, frame selection |
| `extension/src/core/navigation.ts` | PageNavigator contract, generic navigator, safe Next click |
| `extension/src/content/adapters/*` | Per-ATS detection, field discovery, and navigator |
| `extension/src/content/autofillEngine.ts` | Field → value → filler, under the verified-fill contract |
| `extension/src/core/*` | Classifier, label reading, matching, fillers, models, storage, settings |

Architecture and the reasoning behind the fill engine: `docs/AUTOFILL_RESEARCH.md` and the header of `extension/src/content/autofillEngine.ts`.
