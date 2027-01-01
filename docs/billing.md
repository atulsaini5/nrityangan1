# Payments received dashboard

Admin > Billing opens the compact receipt grid, defaulting to the current year in America/Los_Angeles. It is a tally of imported and manual receipts. No monthly tuition reference amount, invoices, expected amounts, collection indicators, summary cards or chart appear. Existing legacy data remains intact.

## Daily use

- Active Students and Active Households start expanded; Inactive Students and Inactive Households start collapsed. Standalone students have individual financial rows. Explicit household members share one household financial row, with each receipt counted once.
- Expanding inactive lists shows the same clickable month tiles and full selected-year history. Inactive members in mixed households have a roster entry linking to shared household history, rather than a duplicate financial row. A household is active if any member is active.
- Inactivate and Reactivate are single clicks. Household actions change currently active or inactive member students together in one transaction. Effective date defaults to today in Pacific time. Undo checks student versions before restoring prior statuses. Student records, status history and all receipt identifiers are retained. Empty households need a member before changing student status.
- Month cells use receipt date. A February payment covering January through April stays in February. Green tiles show receipts; neutral negative tiles show net refunds; a dash means No receipts recorded. Tiles round up to whole dollars. Details, calculations and CSV retain exact cents.
- Click a tile to inspect contributing receipts and linked refunds, then open a payment for source, payer, amount, date, original description and note. Correct the student or household match, mark Not tuition or Ignore, record a linked refund, or undo a correction. Original evidence stays intact.
- Add or edit students without a household to track them individually. Add a household only for a shared payment unit. Similar names never trigger household merging. Existing household reference values remain stored for compatibility and are hidden.
- Import payments uses Upload > Preview > Confirm, reusing Zelle, Venmo and PayPal parsers, column settings and evidence storage. Choose an individual student or household per line. Confirmed household payer identities are remembered; individual payer contacts supply suggestions for review. Unmatched and ambiguous lines stay outside confirmed totals. Not tuition and Ignore exclude unrelated transactions. File hashes and provider identifiers prevent repeat imports; payouts and transfers do not count again.
- Record payment asks for a student or household, date, amount, method and optional note. It creates a receipt only.
- Payment history & imports includes import undo/restore and correction audit history. Undo refuses to overwrite later changes. An undone import retains its evidence and hash; restore it rather than importing again.

## Consistent amounts

`lib/paymentDashboard.ts` supplies financial rows, drilldowns and CSV using integer cents. Completed USD receipts with an explicit valid student or household match count once. Existing recipient matches remain valid without creating households. Member matches roll into their household row. Conflicting legacy relationships and mixed-purpose allocations require review.

Linked refunds follow the original receipt's match and reduce totals on the refund date, even across years. Fees are not subtracted. Non-tuition, ignored, pending, invalid, unknown incoming transactions, transfers, unlinked refunds and voided imports stay outside confirmed totals. Status never changes receipt eligibility.

Search filters visible lists by student, household or payer. CSV covers the whole selected year, including inactive rows, with exact cents and a whole-year total. Sticky names and month headers keep context; smaller screens scroll within the grid. Dialogs support keyboard focus and Escape.

## Migration and review

Apply existing reconciliation and monthly import migrations, `20261231223000_billing_households.sql`, `20261231230000_household_tuition_control.sql`, then `20261231233000_individual_payment_dashboard.sql`. Never replay installed migrations. The last migration replaces service-only functions to accept individual targets and atomic status changes. It does not rewrite imported transactions, merge households or change student membership.

Review unmatched or conflicting payment relationships, mixed-purpose receipts, undated/pending/invalid transactions, possible duplicates and unlinked refunds. Students without households are valid individual tracking entities and need no household setup. Existing payer contacts, allocations, charges, receipt IDs, batches and audit records remain. Past enrollment dates are not inferred.

## Validation and release

Run all tests, TypeScript check, client build and blog-server build. The PGlite integration tests exercise real migrations and authenticated Edge handlers: individual and household receipts, linked refunds, status transitions, stale-version rollback, shared-payment deduplication, repeat/transfer protection, correction/import undo, exact CSV and admin-only access.

Release the new migration, billing Edge function and frontend in that order, preserving current authorization and server configuration. Compare production counts and evidence fingerprints before and after. Retain history tables and evidence if rolling back the interface; never delete receipts or replay imports. Use synthetic data in previews and source control.
