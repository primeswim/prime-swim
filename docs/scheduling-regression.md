# Local scheduling changes and regression coverage

## User-facing model

Training Days is the single editor for a swimmer's fixed weekly schedule.
Check the weekdays they regularly attend, then choose one offered time and pool
per checked weekday. Unchecking the weekday removes it from that fixed plan.
The former opposing “No weekly training” radio option and duplicate “Initial
day-only setup” controls have been removed. First training date remains a
separate date field, not a second day-selection workflow.

A schedule saved from January 2027 continues into February, March and subsequent
months until another explicit effective-month change is saved. A March change
preserves the January and February choices. This effective-month history is
stored in `regularSlotsByMonth`; resolving earlier months uses their old plan.
No automatic migration of legacy enrollment documents is performed.

Training Days has combinable level and case-insensitive swimmer-name filters,
result counts, clear filters and an empty state. Filtering does not reload or
mutate rows, so unsaved edits survive hiding and showing a swimmer. Small-screen
layouts show labelled cards; desktop layouts retain the table.

Swimmer Responses is for coach adjustments to one month's plan, not regular
weekly enrollment. Skip, Restore and Swap remain available and use concrete
session IDs with date/time/pool labels. Its weekday exclusions are explicitly
labelled as temporary for that month. Routine leave reported by text is recorded
by staff in Attendance. No Attendance save code or billing linkage was changed.

## Level schedules and pools

A level may offer several times on one weekday. Generation expands all times;
a swimmer can select at most one recurring time for that weekday. Legacy
weekday-only swimmers use the first configured time, so appending another time
does not automatically enroll or bill them for it. Existing time fields remain
editable in future-month Level Plans.

Level Plans / Schedule periods retains the original date-range overwrite:
inside the period regular weekly slots are ignored and explicit dated trainings
apply; outside the period the weekly plan resumes. These level-wide periods
retain their existing all-at-level billing behavior unless skipped/unavailable.
They are separate from the swimmer's regular plan. Swimmer Responses includes
an Edit level schedule periods shortcut to the corresponding level's editor.

Pools is an authenticated append-only registry in `tuition_v2_settings/pools`.
Pool names normalize whitespace and reject case-insensitive duplicates in a
transaction. The shared dropdown is used for template slots, monthly weekly
slots and explicit training dates. Existing saved names stay available on their
rows. Adding a name never renames historical plans, invoices or enrollments.

## Preserving current-month data

- January Level Plans writes and derived refreshes are scoped to January.
- Saving a future fixed schedule writes only the selected swimmer's effective-
  month timeline. It does not recalculate or publish invoices or rewrite rosters.
- Loading the time editor uses `sync=0`, avoiding an implicit roster refresh.
- Saved month plans do not inherit later template changes; explicitly empty
  schedules remain empty. Template auto-sync rejects current/past months.
- First training date correction is a separate pre-existing operation with its
  original behavior. Use Save fixed schedule for future recurring time changes.
- Existing explicit month-edit/regenerate APIs are retained; this feature does
  not disable deliberate administrative corrections in the real application.

## Offline preview using the original application code

Run `python3 scripts/prepare-offline-admin-preview.py` to prepare the isolated
Next app at `/private/tmp/primeswim-slot-preview`. From that directory run:

```sh
node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 -p 3107
```

Open `/admin/tuition-v2/plan?month=2027-01` on that localhost server. The original
Monthly Plan, Review, Header, components and 11 original API handlers are copied
byte for byte. Only four environment adapters are replaced: client auth, admin
status, server auth and server Firestore. The driver uses in-memory fictional
records and rejects December writes. No environment files or credentials are
copied, no Firebase app is initialized, and outbound browser connections are
restricted to the same origin. Email and publishing are outside this sandbox.

`output/offline-admin-source-parity.json` records hashes of copied source files.
Preparation avoids writing unchanged files to preserve the running preview.
All original scheduling tabs are retained. A sample January 11–15 level period
with January 13 training is fictional fixture data for testing the old override
workflow. The reset control recreates only these in-memory test records.

## Verification

`npm test` includes `npm run test:scheduling` and `npm run test:offline-admin`.
They do not use live Firebase, credentials, seeded production records or email.

Coverage includes:

- Both Monday times generate, while one swimmer chooses only one.
- Weekday toggles add/remove a day; choosing another time replaces its hour.
- A January schedule persists in later months without resaving, and a March
  change leaves January/February and December intact.
- Saving templates or future time choices leaves current/past plans, stored
  invoices and rosters unchanged, with exact write-path assertions.
- Dated Skip/Restore/Swap affects the correct time and pool, with roster/invoice
  agreement and no same-date double attendance.
- Original schedule-period overwrite and editing the first existing time.
- Start dates, cancellations, pool/time closures, inactive swimmers, discounts,
  finalized invoice protection and the existing application regression suites.
- Pool registry authorization and write isolation.
- Combined filters, case-insensitive trimmed search and retained draft objects.

The offline admin smoke test calls the original API handlers with fixture auth
and the in-memory driver. It verifies the whole pool → level plan → swimmer
schedule → response → invoice flow, invalid-save zero writes, period overwrite,
and byte-for-byte current-month invariance. Its clock is frozen for repeatability.
The browser preview exercises the original page and original handlers, rather
than a separately reimplemented mock UI.

Session IDs retain date/level/time identity. Identical times for one level at
different pools remain outside this different-time feature's scope. No push,
production database write, migration or deployment has been performed.
