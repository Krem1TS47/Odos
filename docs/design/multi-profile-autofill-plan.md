# Plan: country-specific autofill sets (US address for US jobs, Canadian address for Canadian jobs)

Status: **first version implemented 2026-12-11.** The sections below the next heading are the
original proposal, kept for the reasoning; where they differ, "What was built" is current.

## What was built

Decisions taken: address sets rather than full profiles, phone per set, and **Odos asks, it does
not pick**.

- **Model** (`core/models/profile.ts`, schema v3): the profile keeps its address, phone and work
  authorization as the first set and gains `sets: [{ id, label, data }]` plus `primarySetLabel`.
  `data` is a partial profile laid over the shared one. A v2 profile needs no rewriting.
- **Growing into full profiles later**: `applyProfileSet` (`core/profileSets.ts`) is generic. A
  filled-in `data.contact` value replaces the shared one; any other section in `data` replaces
  the shared section. Letting a set carry its own education, experience or documents means adding
  those optional fields to `ProfileSetSchema.data` and inputs to the editor. No migration, no new
  table, no new dependency.
- **Asking**: with more than one set saved, the panel opens with "Which details should Odos use?"
  before anything is typed. The set whose country matches the job location is marked "Matches
  this job's location" but is not selected. Closing the panel stops the run with nothing filled.
- **Remembering**: the choice is stored on the application (`profileSetId`), so later Workday
  steps, page reloads and reruns of the same application do not ask again.
- **Changing**: the review shows "Filling from: Canada · Change". Change asks again and replaces
  the answers on the current step that came from the profile; answers you typed are left alone.
  Earlier steps already saved by the employer's site are not revisited.
- **Editing**: Dashboard → Profile → "Other addresses". The popup's Copy from profile lists each
  set.
- **Job country** (`jobCountry`): a named country ("Toronto, Canada") or a state or province
  ("Austin, TX", "Toronto, ON"). Used only for the suggestion mark.

**Added 2026-12-14: country profiles and a separate résumé choice.** Sets are presented as
country profiles (Dashboard → Profile → "Country profiles"; the panel asks "Which profile should
Odos use?"). A set that fills in no work authorization keeps the shared one. Profiles do not
carry documents: a version that did was built and withdrawn the same day, because a résumé
changes independently of the country. Instead the résumé card of each application offers every
saved résumé ("Choose another"), stored per application in `documentSelections`.

Not built from the original proposal: automatic selection (replaced by asking), a picker in the
popup (the panel asks instead), "make default", and the "Update this set" offer when you edit an
address on the form (moved to `interactive-fill-plan.md`).

## Goal

One applicant, several sets of location-dependent details. When a job is in Canada, Odos fills the
Canadian address, phone and work-authorization answers; when it is in the US, the US ones. The
applicant always sees which set was used and can switch it in one click.

## What other tools do

- Simplify and Jobright keep a single profile. Neither publishes a way to hold two addresses or to
  switch by job country; users retype or keep two accounts.
- Formhand (open source) has named profiles (`[{id, name, data}]` plus `activeProfileId`) with a
  manual picker and one shared answer bank. It never picks a profile automatically.
- No tool found selects by job country. That is the part worth building, and also the part with
  risk, so the design keeps the choice visible and reversible.

## Design decision: address sets inside one profile, not whole duplicate profiles

Full duplicate profiles (the Formhand model) would make you maintain education, experience, skills
and documents twice, and they would drift. Only a few things actually differ by country:

| Differs by country | Stays shared |
|---|---|
| Address (line 1/2, city, state/province, postal code, country) | Name, email, links |
| Phone number (optional override) | Education, experience, skills |
| Work authorization and sponsorship answer | Resume and documents |
| | Saved answers (answer bank) |

So the profile gains a list of **address sets**. The existing single address becomes the first set.

```ts
// core/models/profile.ts, schema v3
AddressSet = {
  id: string,                 // stable uuid
  label: string,              // "United States", "Canada"; shown in the panel and popup
  country: string,            // ISO code this set applies to: "US", "CA"
  address: Address,           // existing AddressSchema
  phone: string,              // '' means use contact.phone
  authorized: boolean | null, // legally authorized to work in this country
  requiresSponsorship: boolean | null
}
profile.addressSets: AddressSet[]      // at least one
profile.defaultAddressSetId: string    // used when the job country is unknown
```

`contact.address`, `contact.phone`, `workAuthorization.authorizedCountries` and
`workAuthorization.requiresSponsorship` stay as derived read-only views of the *active* set, so the
field mapper, the repeat-row code and the eligibility rules need no changes: the fill run builds an
"effective profile" once and passes it down as today.

### Storage

The profile is a single document read and written whole (`profile` table, key `'current'`), so the
sets live inside it. No new Dexie table or index.

- `PROFILE_SCHEMA_VERSION` 2 → 3. `migrateProfileInput` wraps the existing address, phone and work
  authorization into one set, labelled from its country, and makes it the default. Runs on read,
  import and backup restore, the same path v1 → v2 uses.
- A v2 backup imports cleanly; a v3 export carries all sets.
- `Application` gains `addressSetId` so a resumed or multi-page application keeps the set it started
  with, and the tracker can show which one was used.

## Choosing the set for a job

Resolved once at the start of a run, in this order. The first rule that gives exactly one country
wins.

1. **The applicant's earlier choice for this application** (`application.addressSetId`).
2. **A country named in the job location**: "Toronto, Canada", "Remote - United States".
3. **A state or province in the job location**: "Austin, TX" → US, "Toronto, ON" → CA. The region
   table added to `dropdownResolver.ts` already maps codes and names. A trailing "CA" after a city
   is read as California, as it is in practice; "Vancouver, BC, CA" resolves through BC.
4. **The form itself**: a pre-selected country field, or a Workday country prompt.
5. **Otherwise the default set**, and the panel says the country could not be determined.

Then: a set whose `country` matches is used. If the job country is known but no set matches
(a UK job), the default set is used and the panel says so.

Locations naming several countries ("US or Canada") give no single answer, so rule 5 applies.

This inference only picks which address to type, and it is shown and reversible. It does not loosen
`workEligibility.ts`: a legal-status question is still answered only when the question or a full
location component names the country. With a set chosen, the answer comes from that set's
`authorized` and `requiresSponsorship` when the countries match, and stays blank for review when
they do not.

## What the applicant sees

- **Review panel header**: a chip, "Address: Canada ▾". The menu lists the sets. Picking another
  refills only the fields that came from the set (address, phone, work authorization), leaves
  everything the applicant typed alone, and saves the choice on the application.
- **When the choice was a fallback**, the chip reads "Address: United States (default)" with a
  one-line note: "Couldn't tell which country this job is in."
- **Popup**: the same picker before starting a fill, preselected by the rules above.
- **Dashboard → Settings**: the address section becomes a list of sets with add, edit, delete and
  "make default". Deleting the last set is not allowed. Work authorization moves into each set.

Odos still never clicks submit; switching sets only changes field values.

## Edge cases

| Case | Behavior |
|---|---|
| Remote job with no country | Default set, flagged in the panel |
| Job in a country with no set | Default set, flagged; sponsorship answers left for review |
| Applicant switches set mid-application (Workday step 3) | Later steps use the new set; earlier steps are not revisited, and the panel says which steps used the old one |
| Applicant edited an address field by hand, then switches | Edited fields are kept (existing `source: 'existing'` protection) |
| Two sets for the same country | Allowed; the default wins, otherwise the first; picker shows both |
| Saved answer that contradicts the set ("Do you require sponsorship?" saved as No) | Set wins for country-scoped eligibility questions; the saved answer is used only when no set covers the country |
| Learned answers from manual edits | Address and eligibility edits are not learned into the answer bank; the panel offers "Update Canada set" instead |

## Work breakdown

1. **Model and migration.** Schema v3, `migrateProfileInput`, `effectiveProfile(profile, setId)`.
   Unit tests: v1 and v2 inputs migrate, round-trip export/import, empty profile.
2. **Country resolution.** `resolveJobCountry(job, doc)` in `core/`, pure and table-driven. Unit
   tests over real location strings from saved fixtures, including the ambiguous ones above.
3. **Run wiring.** `applicationRun.ts` resolves the set, stores `addressSetId`, passes the effective
   profile to `fillCurrentPage`. Background message for "switch set". Unit tests in
   `content_runtime.test.ts`.
4. **Panel and popup picker.** Chip, menu, fallback note, refill of set-sourced fields only. Panel
   tests plus one e2e flow: a Canadian Greenhouse fixture fills the Canadian address, switching to
   US replaces it and nothing else.
5. **Settings UI.** Set list editor in `SettingsView.tsx`; `ProfileCopy.tsx` copies from the active
   set.
6. **Eligibility.** `workEligibility.ts` reads per-set answers. Extend `resolver_policy` and
   eligibility tests: Canadian job + Canadian set answers; UK job leaves blank.

Steps 1 to 3 give working automatic selection with no UI beyond Settings; 4 makes it visible and
correctable and should ship in the same release, since silent selection is the main risk.

Bundle note: `application-run.js` is at 49.45 KB gzipped against a 50 KB budget. Country resolution
adds little (the region table is already in), but step 3 and 4 should keep picker UI in
`review-panel.js` (16.7 KB), not the run bundle.

## Decisions needed from you

1. **Address sets vs. full separate profiles.** This plan assumes one identity with per-country
   sets. If you also want different resumes or experience per country, the alternative is full
   named profiles, which is a larger change (profile table keyed by id, every reader takes an id).
2. **Phone per set**: included as an optional override. Drop it if you use one number everywhere.
3. **Automatic vs. ask first.** Planned: pick automatically and show the chip. Alternative: always
   ask in the popup before the first fill of each application.
