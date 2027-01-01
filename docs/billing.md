# Household tuition receipts

Admin → Billing opens the Billing Year page. The default is the current Pacific calendar year and month. This is a tally of actual tuition receipts; it does not generate charges or collect payments. The previous charge/allocation tables remain intact for historical preservation and compatibility, but are absent from the new experience.

## Daily use

- Each household has one financial row. Active students appear in that row; inactive students appear only in the collapsed roster at the bottom. A household stays in the table if it has active students or confirmed receipts/refunds in the selected year. Manage households & students also includes empty and inactive households and students needing a household.
- Household Tuition / month is an optional reference amount. Enter it directly; it is never calculated from student rates or compared with receipts. Changing a household's display name retains its existing identifier and payment links.
- Change a student's Active / Inactive status with an effective date through today. Each transition is retained, including a return to Active. Existing status at migration is a baseline observation, not an invented enrollment start date. Changes from the existing student manager are also recorded. Historical receipts never depend on student status.
- Monthly cells use the original Pacific receipt date. A February payment covering January–April counts entirely in February. A dash means **No receipts recorded**. Click an amount to see the contributing receipts and refunds, then open a payment to inspect or correct it.
- Import payments opens Upload → Preview → Confirm. The existing statement detection, column settings, Pacific date conversion, provider IDs, file hashes and original evidence storage are reused. Confirm a household and classification; unrelated activity can be Not tuition or Ignore. Unresolved rows remain outside tuition totals. Exact saved source/account/payer identities are recalled; new or conflicting identities require review. Multiple payers may belong to one household. Bank payouts and platform transfers do not count as tuition.
- Record payment takes only a household, receipt date, USD amount, method, and optional reference/note. Use it for cash, checks or omitted receipts.
- Payment history & imports includes transfers, excluded transactions, import undo/restore and correction history. Payment corrections require a reason. Original imported descriptions, amounts and evidence are preserved. An undo checks the current snapshot before changing a corrected payment; it refuses to overwrite later changes. Import undo also reverses pending-to-completed updates if those rows have not since changed, and retains file hashes to prevent duplicate reimport. Restore the original import instead of uploading it again.

## One definition of totals

`lib/householdBilling.ts` supplies the table, dashboard, payment drilldown and year CSV. All arithmetic uses integer cents. Confirmed, completed, USD tuition receipts with a household count once. Confirmed linked refunds reduce tuition on the refund's date, even when the original receipt was in another year. Fees are not subtracted from tuition received. Non-tuition, ignored items, transfers, unlinked refunds, invalid or pending rows, unmatched incoming funds and undone imports are excluded. A refund follows its original receipt's current household match. Undoing the original import excludes its linked refunds too.

Dashboard cards, the chart and CSV cover the whole selected year, including inactive households. Search filters only the table and its explicitly labeled footer; it searches household, student and payer names. Review also includes undated items. The table scrolls horizontally on small screens and keeps its household column and header sticky. Dialogs retain keyboard focus and support Escape.

## Migration and manual review

Apply `20261231230000_household_tuition_control.sql` **after the existing reconciliation, monthly import and `20261231223000_billing_households.sql` migrations**. The last migration is reused unchanged from the existing household-management worktree; skip it if already installed. The new control migration adds household reference amounts and display names, explicit receipt classification, dated student status history, saved household payer identities, import reversal snapshots and correction history. It reuses membership-only profiles as the single source of household membership and preserves all original students, household keys, receipt IDs, import evidence, charges, allocations and audit records. The student directory's household link and existing payer-contact editor remain available.

The old schema has no reliable household monthly tuition field. Therefore **all household reference amounts start unset**, with no summing or guessing from student rates. Existing explicit profile-to-household relationships are reused. No name-based merges occur. Existing matched payments enter confirmed tuition only when their explicit household/student/allocation relationships identify exactly one household, with no missing student household and no non-tuition charge allocation. Other receipts remain review items. Linked historical refunds follow confirmed originals. Baseline statuses are recorded at migration time without reconstructing earlier enrollment history.

Review these categories after migration:

1. Households with an unset tuition reference amount.
2. Students without an explicit household relationship, including siblings who previously shared only a payer contact.
3. Conflicting receipt/recipient/allocation household relationships, or mixed tuition and optional-charge payments. A mixed-purpose receipt must be reviewed; this simplified release confirms or excludes the whole receipt rather than guessing a tuition share.
4. Unmatched, duplicate, invalid, pending and undated transactions, plus unlinked refunds.
5. Previously saved student payer contacts. They are preserved; the new automatic household matching uses explicitly confirmed household payer identities, avoiding an automatic merge from ambiguous shared contacts.

The migration does not contact production or claim live counts. The review categories are surfaced in the page's roster, unset fields and payment review drawer. No real statement data belongs in source control or browser preview fixtures.

## Validation and release

Run `npm test` and `npm run build` (or the equivalent local Node binaries). `tests/household-billing.test.mjs` exercises the real migrations and authenticated Edge handler on PGlite, receipt/refund arithmetic, sibling households, inactivity/reactivation, concurrency conflicts, imports, remembered matches, transfer exclusion, repeat imports, correction undo, import undo/restore including pending updates, CSV consistency, and private-table/RPC privileges. The existing billing suite remains in place for legacy compatibility. `node scripts/preview-household-billing.mjs` starts a loopback-only synthetic preview on port 5178 with its in-memory API on port 4199; the printed preview code has no access to production.

Release in order: the additive SQL migration, the billing Edge function, then the frontend. Reuse the existing admin key, service-role server configuration and allowed origins. RLS and revoked direct grants protect all new private tables; only the authenticated billing handler can invoke the service-only control RPC. The receipt-only RPC permits audited corrections in legacy closed months without exposing month-closing controls. Existing legacy APIs retain their prior closing rules. Do not replay older migrations on an installed database or apply unrelated migration backlogs.

Before production, verify the target project's migration history and recovery point and repeat the concurrency check from two staging sessions. Roll back the frontend/function if needed; keep the additive tables and original evidence. Do not delete historical payments or replay imports to roll back the interface.
