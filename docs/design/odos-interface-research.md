# Odos interface design study

December 1, 2026 · [Open the interactive preview](odos-interface-preview.html) · [See all three screens together](odos-interface-overview.png)

Someone opening Odos on a job posting needs to recognize the role and start filling. A moment later, that same person may need to compare two nearly identical email addresses. In the dashboard, they may be looking for a role they applied to weeks ago. Giving each screen its own hierarchy would do more to make Odos feel orderly than recoloring its existing cards.

## Toolbar popup

**What feels crowded today.** At 320 pixels wide, the popup shows a version, application count, animated detection dot, confidence percentage, hostname and page-type badge. The role is a small, single-line label that can truncate. A failed action also gets the same checkmark as a successful one. [Current popup](../../extension/src/popup/App.tsx)

**Design choice.** Lead with the role, then employer and application platform. Give **Fill application** the strongest contrast. Keep **Copy from profile** available under a disclosure and give the dashboard a single link. An already-submitted role should show its submission date and a route to its record. An unsupported page still needs a useful fallback, and a failed attempt needs an explicit recovery action.

Bitwarden's toolbar puts items matching the active site first. Chrome dismisses the popup when focus moves back to the page. Together these favor a compact launcher and explain why correcting a form field belongs on the employer page. [Bitwarden browser autofill](https://bitwarden.com/help/auto-fill-browser/) · [Chrome popup behavior](https://developer.chrome.com/docs/extensions/develop/ui/add-popup)

## On-page application review

**What feels crowded today.** Three count tiles, search, answer editors, diagnostics and a submission-recording action share a narrow panel. Both the question and its values can end in an ellipsis. That matters when the only difference between two addresses is their domain. [Review panel](../../extension/src/content/ui/panel.ts) · [Current text layout](../../extension/src/content/ui/panel.styles.ts)

**Design choice.** Open with the number of questions needing attention. Show the full employer question and, when a value changes, put **Odos entered** directly above **On the form**. Let the applicant jump to the exact field or explicitly accept its current value. Keep verified answers in a disclosure. Keep an unfamiliar, required question visible until answered or individually confirmed for a widget whose value cannot be read. When everything checks out, direct the applicant to the employer's own Submit button.

GOV.UK links each error in its summary to the affected field and lets people change an individual answer from a review list. A keyboard-operable disclosure gives Odos room for the verified answers without making the applicant scroll through them to find a problem. [Error summary](https://design-system.service.gov.uk/components/error-summary/) · [Check answers](https://design-system.service.gov.uk/patterns/check-answers/) · [W3C disclosure pattern](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/)

## Dashboard

**What feels crowded today.** Reload and import appear at the top of every destination. Applications adds search, sorting, a history switch and a row of status buttons. Its quick filters leave out Withdrawn and Abandoned even though both are available on individual records. [Dashboard navigation](../../extension/src/dashboard/App.tsx) · [Application history](../../extension/src/dashboard/components/ApplicationsView.tsx)

**Design choice.** Give Applications, Profile, Saved answers and Settings a consistent navigation rail. In Applications, let role and employer anchor each row. Use one toolbar for finding records, label the date precisely, and open details on demand. Keep **Prefilled** distinct from **Submitted**. Keep the archive and 90-day rule discoverable. Put file import in Settings and surface it elsewhere when a setup problem actually needs attention.

Linear's redesign shows how quieter navigation gives the working area more prominence. IBM Carbon groups search and filters above the table and expands individual rows for detail. Teal's job tracker illustrates why distinguishing the date saved from the date applied matters when scanning an application history. [Linear's design walkthrough](https://linear.app/now/behind-the-latest-design-refresh) · [Carbon data tables](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines) · [Teal's tracker](https://help.tealhq.com/en/articles/9524944-exploring-the-dashboard)

## Color and typography

Warm paper and white keep the employer's form readable. Deep plum anchors the dashboard rail, with a lighter plum reserved for the primary action. Amber draws attention to work left to do. Teal accompanies an explicit verification or submission label. The serif wordmark and titles lend Odos a recognizable voice while controls, questions and records use a compact sans serif.

| Role | Colors | Measured text contrast |
| --- | --- | --- |
| Main text on warm paper | Ink `#231F26` on `#F8F6F3` | 15.03 to 1 |
| Secondary text on paper | `#615962` on `#F8F6F3` | 6.25 to 1 |
| Primary action | White on plum `#653A6A` | 8.87 to 1 |
| Dashboard rail | White on dark plum `#302337` | 14.78 to 1 |
| Verified text on white | Teal `#176452` | 7.04 to 1 |
| Attention text on white | Amber `#80500E` | 6.84 to 1 |

These measurements use the WCAG relative-luminance calculation for the listed pairs. Normal-size text needs at least 4.5 to 1 at level AA. Status labels also communicate meaning in words. [W3C contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)

## What to try in the preview

1. Open the toolbar popup on the sample role. Compare the primary action with the already-submitted and unsupported states.
2. Fill the sample application, find the changed email and the unfamiliar question, correct them on the form, then recheck.
3. Open the dashboard. Find Northline Studio, inspect the application, then look for a submitted role in the archive.

The preview uses fictional records. Chromium checks exercised popup-to-form navigation, correcting and accepting an answer, opening the matching submitted record, filtering history and finding an archived application. All three layouts fit widths from 320 to 1240 pixels. On a narrow screen, jumping to a question collapsed the panel and focused the employer field. Testing the three tasks above with applicants would establish how easily people can find these actions.
