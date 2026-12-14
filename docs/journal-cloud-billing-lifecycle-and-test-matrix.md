# Journal Cloud billing lifecycle and test matrix

Status: cross-platform billing and trusted entitlement foundation deployed,
November 17, 2026. RevenueCat 11.0.2 is installed in Journal by siFia and
verified by focused tests plus native iOS and Android builds. Apple and Google
catalog products are attached to the current offering. A non-purchasing screen
displays validated localized prices and plan scope. The additive Supabase
entitlement schema, service-only reconciliation RPC, and isolated production
and sandbox webhooks are deployed and verified. Signed RevenueCat `TEST`
events from both App Store and Play Store were recorded and deliberately
ignored. Ordinary-user checkout, restore, and private cloud storage remain
disabled until sandbox lifecycle and encrypted recovery gates pass.

On November 28, 2026, a Google Play license tester bought the monthly plan
on the Pixel emulator. The Journal SDK reported an active `journal_cloud`
entitlement for the signed-in QA account. The manual database check found a
reconciled `INITIAL_PURCHASE` for `journal_cloud:monthly`, an active sandbox
source and the closed production fixture from Step 37. The final Step 38 check found six reconciled
renewals with active access at processing, followed by cancellation and
expiration. Both final events recorded inactive access at processing. The
sandbox source was inactive and the QA account’s production fixture was still
closed. [Pixel sandbox purchase check](manual-sql/journal-cloud-upload/38-check-pixel-sandbox-purchase.sql)

On the same day, Apple confirmed a sandbox monthly purchase on the physical
iPhone Duo. RevenueCat returned an active `journal_cloud` entitlement for
`app.journal.sifia.cloud.monthly` with store `APP_STORE` and sandbox set to true.
The billing identity matched the confirmed iPhone QA login. Step 39 showed one
reconciled sandbox initial purchase, active access at processing, and an active
sandbox source for that account. Its production test entitlement stayed expired.
A second Step 39 check confirmed the first monthly renewal, active sandbox
access at processing, and the same closed production fixture. A later Step 39
result showed a billing issue and expiration with inactive access, followed by
renewals with active access. Access was still active when the final cancellation
was processed and inactive at final expiration. The sandbox source ended
inactive and the QA production entitlement stayed closed. The tester reported
that Restore sandbox purchase on the Duo returned no active subscription,
consistent with that final state. After resubscribing in the Apple sandbox,
the tester ran the same command on the Duo and reported an active Journal
Cloud subscription for the same account. Both Apple monthly purchase restore
outcomes are verified on-device. [iPhone sandbox purchase check](manual-sql/journal-cloud-upload/39-check-iphone-sandbox-purchase.sql)

On the Pixel 8 emulator, the same Android QA account resubscribed to the monthly
plan using Google Play’s no-charge test card. Play displayed Payment successful.
After the optional purchase-authentication screen was dismissed, Journal’s
checkout callback reported cancellation. A separate Restore sandbox purchase
returned an active Journal Cloud subscription for that account. This verifies
active monthly restore on Android. The emulator also showed intermittent
app-not-responding prompts. The release checkout experience still needs verification.

The development menu includes **Check annual sandbox purchase** on both
platforms. Use the signed-in QA account with a previous sandbox receipt from
that store. If monthly is active, the check waits for it to expire. If annual
is active, it restores the plan directly. For an expired receipt, confirm only
the annual sandbox checkout, then look for the annual restore confirmation.
The iPhone Duo and Pixel 8 both stopped at the active monthly check on first use.
Steps 38 (Pixel) and 39 (iPhone) also report annual events for these QA accounts.

Google Play showed payment success for the annual sandbox checkout. Journal
received a cancellation callback, and the next Step 38 result contained two
completed monthly cycles, with the sandbox source inactive and the production
fixture closed. Use **Restore annual sandbox purchase** to check the existing
order without opening checkout again. Count annual restore as passed when the
signed-in QA account receives an active annual sandbox receipt from its store.
The Pixel's subsequent restore returned no active annual plan, and the Play
subscription management page could not find the subscription. Track the
annual receipt and Step 38 event separately on the retry. On the second
no-charge annual checkout, Play confirmed payment and Journal displayed its
active annual sandbox restore confirmation for the same account. Step 38
then showed an active initial purchase of `journal_cloud:annual`, an active
sandbox source, and a closed production fixture.

On the Duo, Apple confirmed the annual sandbox order. Step 39 recorded
a monthly product change followed by an active renewal for
`app.journal.sifia.cloud.annual`. The sandbox source was active and the
production fixture stayed closed. Journal's billing service restored the
active annual App Store sandbox entitlement on the same signed-in account.

Checkout and restore keep the store identity tied to the Journal account
that started the operation. Automated tests cover switching accounts while
prices load and signing out while the checkout sheet is open. The customer
preview describes the paid download and optional cloud subscription separately.

This document implements the product boundary in
[Journal Cloud entitlement and free-sync boundary](journal-cloud-entitlement-boundary.md):
free compatible-record sync remains available to every signed-in account, while
only Journal-owned documents, extensions, media, and recovery snapshots require
the optional Journal Cloud entitlement.

## Testing checkout from Account & Data

The internal test build opens the normal **More → Account & Data → Get Journal Cloud** screen for the confirmed iOS or Android practice account used in Steps 39 and 38 respectively. The build reads `JOURNAL_CLOUD_STORE_TEST=true` from a private mobile environment file. A build with the setting absent or false shows the preview for everyone. The test account must also match the current RevenueCat billing identity before either button opens the store.

1. For an internal build, copy the public mobile configuration from `.env.mobile` into the ignored `.env.mobile.store-test` file and set `JOURNAL_CLOUD_STORE_TEST=true` in that copy. For iOS, open `ios/JournalBySiFia.xcworkspace` in Xcode 27 or later, select the **JournalBySiFia Internal** scheme and **Any iOS Device**, then choose **Product → Archive**. The internal scheme selects the test configuration automatically. Use the **JournalBySiFia** scheme for public distribution. For the Play internal build, pass `ENVFILE=.env.mobile.store-test` to the Release bundle build.
   For an internal release that also tests the weekly local backup reminder, run the following from the repository root. Check that `xcodebuild -version` reports the intended Xcode before archiving. Build 10 used Xcode 27.1 for iPhone Duo. If another Xcode is selected, set `DEVELOPER_DIR` to the 27.1 installation’s `Contents/Developer` directory in the build shell. Choose a new archive path for each build. Open the resulting archive in Xcode Organizer for manual TestFlight distribution.

   ```sh
   xcodebuild -workspace ios/JournalBySiFia.xcworkspace -scheme 'JournalBySiFia Internal' -destination 'generic/platform=iOS' -xcconfig ios/JournalLocalBackupPreview.xcconfig -archivePath "$HOME/Library/Developer/Xcode/Archives/$(date +%F)/Journal-$(date +%H%M%S)-Internal.xcarchive" archive
   (cd android && ENVFILE=.env.mobile.store-test ./gradlew :app:bundlePlayRelease -PjournalLocalBackupPreview=true)
   ```

2. Install the build from TestFlight or the Google Play internal testing track. On Google Play, select the license tester's store account. Sign in to Journal with that platform's verified QA account.
3. Open **More → Account & Data → Get Journal Cloud**. Select the plan and tap **Continue**. Confirm only if the Apple sheet shows Sandbox or Play offers a test payment method. Record the result shown in Journal.
4. Reopen the same screen and tap **Restore purchases**. An active test purchase should display **Sandbox subscription restored**. If the previous test period has already ended, an inactive result is expected. In Android build 6 and iOS build 9, the same button also asks the signed-in restore worker to verify production access. For either an active or expired sandbox purchase, the expected second sentence is “The server confirmed production cloud access is off.” An unavailable server or unexpected active production grant requires investigation. This check needs no new purchase.
5. In the manual Supabase SQL Editor, use Step 38 for Pixel or Step 39 for iPhone to corroborate a new checkout event and the closed production fixture. A restore of an existing purchase can return its current status without generating a new purchase event.

The November 28 local artifacts are Play version 1.0.3 (5) and iOS version 1.0.0 (2). The Play bundle signature and the iOS archive signature were verified, and the archived app and widget both report build 2. The checkout and billing suites passed 37 tests and four related suites passed another 73.

On November 29, the Pixel running build 5 installed by Google Play showed “Sandbox purchase confirmed.” after the tester selected the ₱59 monthly plan on the normal Journal Cloud screen. Tapping **Restore purchases** then showed “Sandbox subscription restored.” The manual Step 38 result recorded a new `INITIAL_PURCHASE` for `journal_cloud:monthly` at 10:03:20 a.m. Manila time. The server reconciled the purchase as active, the sandbox source was active at verification, and the QA production fixture remained closed.

On November 29, the tester reported that Apple confirmed the monthly sandbox checkout on the iPhone Duo and Journal displayed “Sandbox subscription restored.” after **Restore purchases**. Step 39 recorded the new monthly purchase (`INITIAL_PURCHASE`, `app.journal.sifia.cloud.monthly`) at 10:17:57 a.m. Manila time. Supabase reconciled it as active. The sandbox subscription was active at verification and production access for the QA account stayed closed.

### Independent sandbox billing check (R-06)

On November 29, manual Steps 40 and 41 confirmed scheduling support and the server-only lookup for the two confirmed QA accounts with closed production fixtures. The deployed `journal-cloud-sandbox-billing-recovery` function accepts a server-authorized POST, looks up both accounts directly in RevenueCat’s sandbox, and compares each result with its stored sandbox access and paid-through date. The first hosted run matched both accounts, with zero writes or failures. This check runs on demand.

On November 29, Step 42 staged one stale sandbox record on the Pixel tester. The first hosted run matched one account, repaired one, and reported zero failures. The immediate repeat matched both accounts with zero repairs and zero failures. Both requests returned HTTP 200. Automated scheduling and recovery for production subscribers still need separate verification.

Step 43 created a dedicated sandbox credential in Vault. The original Step 44 stopped before scheduling because a client role had database permission to read queued headers. The revised one-time cron job queues a public dispatch ID. The worker claims that ID once against a private database row with a five-minute deadline. The server chooses the two sandbox accounts and records the outcome privately. Step 45 reads that record. The first hosted dispatch returned HTTP 503 before the worker claimed it. After correcting the database credentials used by the scheduled worker, the same unused dispatch ID returned HTTP 202 and was declined as expected. On November 29 the repeated Step 45 passed. The worker claimed the scheduled job, both delivery and worker returned HTTP 200, both accounts matched, zero needed repair, zero failed, and the one-time schedule ended. Step 42 separately demonstrated repair of a stale record.

Step 46 previews the scope of a future production billing check using counts of Journal Cloud billing records. It distinguishes accounts with a production RevenueCat source from grants without a corresponding source, including possible rehearsal grants. An access record alone is insufficient evidence of a store purchase. Accounts missing from both tables are outside this comparison, so recovery of a completely missed first purchase also needs an independent trigger such as an authenticated purchase or restore verified against RevenueCat. Ordinary customer checkout and recurring production reconciliation remain pending.

On November 29, Step 46 counted zero production source accounts and three grants without a corresponding production source. There were no source-only records or paired records to compare. Steps 07a, 27 and 31 each created one time-limited production-labelled test grant. Step 47 matched all three accounts and their original verification timestamps. It found zero unrecognized grants and zero grants eligible to upload without a production source. This closes the rehearsal-grant review.

Step 48 prepares a server-only lookup for the production worker. It pages through verified production source records by owner ID, 25 accounts at a time, including inactive sources. A missing grant is returned with a null grant state so the worker can detect it. The manual check returns only the first-page count. The manual deployment passed and the first page contained zero production source accounts. The three closed rehearsal grants were outside the lookup.

The on-demand `journal-cloud-production-billing-check` worker compares one page of stored production sources and grants with RevenueCat. A service-role caller sends POST with an optional `after` UUID query parameter. Counts distinguish matches, differences and failed provider lookups. On HTTP 200, continue with `next_after` until it is null. On HTTP 503 retry the same cursor. A difference grants no access and triggers no repair. The deployed on-demand check returned HTTP 200 with zero accounts and zero failures on November 29. Provider comparisons with nonempty pages were tested locally.

Step 49 returned `production_billing_comparison_scheduled: true` in the siFia SQL Editor, confirming that the daily production comparison is enabled. Cron checks for due work every two minutes. Each delivery handles up to 25 accounts. An interrupted page retries after ten minutes with its previous cursor. Step 50 shows the most recent completed scan and its mismatch count. A nonzero mismatch calls for billing review. The schedule changes its own bookkeeping only. To pause it, the operator can disable the `journal-cloud-production-billing-comparison` job in Supabase Cron. Step 50 confirmed the first scheduled scan completed at 03:08:02 UTC on November 29. The schedule was active, with zero matches, mismatches and failures. The next scan was due November 30 at 03:08 UTC. This verified scheduling against an empty production source list.

Step 51 prepares a service-only function to restore a missing or inconsistent access record from the current production billing source and its verified event. The caller supplies the account and expected event ID. The database supplies the access state and original dates. A newer grant, a changed event, or quarantined evidence prevents repair. The manual script rehearses these conditions and checks that an ordinary expiry retains its recovery deadline. Step 51 passed in the hosted database on November 29. The daily comparison continues to report differences for review.

Step 52 passed in the hosted database and returned zero production accounts on its first page. The deployed on-demand worker accepts an explicit service-authorized POST with `?mode=repair_verified_grants` and the same optional `after` cursor. It reads the source event ID before checking RevenueCat, then passes that ID to Step 51 only when RevenueCat agrees with the source and the access record needs repair. A conflict or changed event counts as a mismatch for review. On HTTP 503, retry the same page. Successful repairs count separately under `repaired`. The scheduled worker continues comparing in read-only mode. The billing test suite passed 114 tests across seven suites. A hosted request with an unsupported mode returned the expected HTTP 400 before database access. No real subscriber repair was exercised.

Step 53 passed in the hosted SQL Editor on November 29. The signed-in restore worker can recover a first subscription when both the production source and access record are absent. It checks RevenueCat for an active production Apple or Google subscription with the Journal Cloud entitlement, the same current and original customer, and a future expiry. A one-minute ticket limits repeat requests. A competing webhook takes precedence if it has already created either record.

The deployed `journal-cloud-restore-first-purchase` endpoint returned HTTP 401 without sign-in and HTTP 200 with `existing_records` for the signed-in Pixel tester, whose production fixture was closed. In the app, a server entitlement read determines whether to show “Journal Cloud subscription restored.” The opt-in build setting `JOURNAL_CLOUD_PRODUCTION_RESTORE` defaults to false. The eight local billing suites passed 139 tests, including continued access when one store subscription expires while the other is active. Recovery of a real paid subscription with both records missing still awaits a controlled production case.

The internal Restore purchases change passed 143 tests across the eight billing suites. The signed Android 1.0.3 build 6 bundle contains the new restore result and matches the build 5 upload certificate. On November 29, Google Play marked build 6 active on the internal track for the selected three-address siFia Test list. Play reported a missing deobfuscation file. On November 29 the Pixel updated in place from build 5 to build 6 through Google Play. Under More → Get Journal Cloud → Restore purchases, the signed-in tester saw “The store returned no active Journal Cloud subscription for this account. The server confirmed production cloud access is off.” The Android restore check passed for an inactive sandbox subscription.

On November 29 the iPhone Duo tester reported that Restore purchases restored an active sandbox subscription and that the server confirmed production cloud access was off. This complements the inactive-subscription result on the Pixel. Both checks exercised the customer-facing Restore purchases button. Recovery of a missing production purchase remains open.

### Production checkout client path (prepared, disabled)

The app now has a separate `JOURNAL_CLOUD_PRODUCTION_PURCHASE` build setting. It is `false` in the checked-in example files and must remain false in release configuration until the production launch is explicitly approved. With the flag off, normal users still see the preview and cannot open checkout; the internal sandbox flow remains restricted to its existing verified QA accounts.

When deliberately enabled in a controlled build, a confirmed Journal account can purchase through the current RevenueCat offering. The app does not grant cloud access from the SDK receipt: it calls the signed-in first-purchase recovery endpoint, which verifies a production Apple or Google subscription before the entitlement screen can show active access. A sandbox purchase can complete for store review, but the app reports that it is a test purchase and does not call the production grant path. Unconfirmed or signed-out users cannot purchase; the screen directs signed-out users to account creation or sign-in. The existing production restore flag remains independently supported, and foreground upload resumption is enabled when either production purchase or restore is configured.

This is client wiring only. No store transaction was made, no production feature flag was turned on, and no Supabase SQL or hosted configuration was changed in this step. Before enabling checkout, finish review of the product/prices and legal copy, and prepare the release build configuration on both platforms.

## Recommended billing path

Use Apple In-App Purchase and Google Play Billing for purchases made inside the
mobile apps. For the first release, use RevenueCat to normalize store purchase
verification and lifecycle events, then mirror only the resulting access state
into a dedicated server-owned Supabase entitlement.

RevenueCat is recommended for this small-team release because it removes much
of the duplicated StoreKit/Play lifecycle plumbing while leaving Supabase as the
authority for Journal Cloud storage operations. Its current public pricing is
free through USD 2,500 in monthly tracked revenue, then 1% of tracked revenue;
this is a commercial dependency and must be rechecked before adoption.

Important boundary: RevenueCat customer data may help the client render honest
UI, but neither RevenueCat client state nor a mobile boolean authorizes a cloud
write. Journal Cloud upload/download endpoints read the dedicated Supabase
projection written by a trusted webhook/reconciliation path.

### Compatibility gate — passed for the client foundation

Journal now uses React Native 0.88.1. Exact `react-native-purchases` and
`react-native-purchases-ui` 11.0.2 dependencies are installed. CocoaPods
resolved and an unsigned iOS simulator build succeeded; the app then launched
and rendered normally with RevenueCat keys absent. A full four-architecture
Android Play debug APK also built successfully using Android Studio's bundled
Java runtime. This passes the SDK/runtime compile gate, not the store lifecycle
or launch gate.

The SDK configuration is intentionally inert when a platform public SDK key is
missing. No private provider key belongs in the mobile application. Both public
SDK keys are configured privately for local/store builds. Webhook
authentication, authoritative provider reconciliation, forced-RLS projection,
and owner-only entitlement reads now pass focused and synthetic tests. Real
store sandbox purchases, restores, account switching, lifecycle transitions,
and encrypted cloud recovery remain mandatory before sale.

### Direct-store fallback

If the ongoing vendor fee or data-processing terms are unacceptable, integrate
StoreKit 2/App Store Server API and Google Play Billing/Developer API directly.
That avoids a billing aggregator but adds two verification stacks, App Store
Server Notifications V2, Google Cloud Pub/Sub RTDN, reconciliation jobs, key
rotation, and more on-call responsibility. It does not change the Supabase
entitlement or cloud-access contract below.

## Paid app purchase is separate from Journal Cloud

Journal by siFia is configured as a paid download in both stores. The current
launch price is PHP 599 in the Philippines and USD 12.99 in the United States,
with store-localized equivalents elsewhere. This is a launch/founding price,
not an introductory-offer object or an in-app purchase. The store price may be
changed later for future buyers; existing owners do not repay merely because
the download price changes.

RevenueCat does not represent the upfront App Store/Google Play app download as
the `journal_cloud` entitlement. RevenueCat remains scoped to the optional
monthly/annual cloud subscription. Marketing may say “Launch price” and “Price
may increase in the future,” but must not promise a permanent discount or
confuse paid app ownership with 5 GB Journal Cloud access.

## Product catalog

Recommended v1 catalog:

| Store | Product structure | Maps to |
| --- | --- | --- |
| Apple | One `Journal Cloud` subscription group with monthly and annual auto-renewable products | `journal_cloud` |
| Google Play | One `journal_cloud` subscription with monthly and annual base plans | `journal_cloud` |

Working identifiers may be `app.journal.sifia.cloud.monthly` and
`app.journal.sifia.cloud.annual` on Apple, and `journal_cloud` with `monthly`
and `annual` base plans on Google. Final identifiers must be checked in both
consoles before any code freezes them; store product identifiers are difficult
or impossible to rename after use.

V1 recommendations:

- no free trial, offer code, discount, upgrade tier, lifetime purchase, or
  family sharing until the base lifecycle passes production-like sandbox tests;
- monthly and annual provide the same capability and storage allowance; annual
  is a billing discount, not a different entitlement;
- approved launch pricing is USD 1.99 monthly / USD 19.99 annual as the United
  States base, with a Philippines override of PHP 59 monthly / PHP 349 annual;
- both plans provide 5 GB total per account for documents and compressed
  photos; v1 excludes video and never describes the allowance as unlimited;
- display localized store price/period from the store SDK, never a hard-coded
  price;
- require a Journal/siFia account before purchase because the capability is
  cross-device and account-owned;
- allow a signed-out user to keep journaling locally and to view the paywall,
  but require sign-in or account creation before opening the store purchase
  sheet.

## Identity and ownership

1. `auth.users.id` is the internal owner of the Journal vault.
2. V1 uses the Supabase Auth UUID as RevenueCat's App User ID. It is an opaque,
   stable identifier and is never replaced by email, name, journal data, or an
   admin identifier. If a later privacy migration introduces a separate billing
   subject, it must preserve ownership without silently transferring purchases.
3. Never silently merge an anonymous billing identity into a signed-in user.
   V1 starts purchase only after account connection, avoiding ambiguous aliases.
4. A store transaction/source may be claimed by only one billing subject. If a
   restore finds it attached to another account, stop and use an account-recovery
   flow; never transfer it automatically.
5. Multiple valid store sources may grant one account entitlement. For example,
   if a user accidentally has an active Apple and Google subscription, cancelling
   one must not revoke access granted by the other. The UI should warn them how
   to manage both.
6. Cross-platform access follows the Journal account: an Apple purchase can
   unlock Journal Cloud on the user's Android device after server verification,
   without requiring a second Google purchase.

If direct store integration is selected, send Apple's `appAccountToken` and
Google's obfuscated account identifier during purchase. They improve account
attribution but do not replace server verification.

## Logical server records

These are design names, not SQL:

| Record | Access | Purpose |
| --- | --- | --- |
| `journal_cloud_entitlement_sources` | Trusted server only | One normalized Apple/Google/provider source, environment, product, period, renewal and verification state |
| `journal_cloud_entitlements` | Owner reads a minimal projection; trusted server writes | Effective account-level state derived from all valid sources |
| `journal_cloud_billing_events` | Trusted server/support only | Idempotent normalized event ledger with provider event ID, event time, receipt time and payload hash |
| `journal_cloud_webhook_inbox` | Trusted server only | Short-lived processing/retry/dead-letter state; no client access |

Raw signed store/provider payloads must never be returned through the Data API.
Keep only the minimum evidence needed for verification, disputes, replay
defense, and audit; encrypt sensitive evidence and define deletion periods.

The entitlement projection needs at least:

- owner, effective state, reason, and monotonic revision;
- remote-write allowed through and retrieval allowed through timestamps;
- effective product and source summary;
- latest provider verification time;
- deletion scheduled time, when applicable.

## Effective lifecycle

`pending` is a purchase-processing condition, not an entitlement state. It never
grants cloud access. The durable access states remain `none`, `active`, `grace`,
`expired`, and `revoked`.

| Store/provider condition | Effective state | Remote write | Retrieve/export existing cloud data | Required behavior |
| --- | --- | ---: | ---: | --- |
| Never purchased | `none` | No | No remote inventory | Local journal, manual export, and free compatible sync continue |
| Purchase pending or unverified | unchanged/`none` | No | Existing access only if another source grants it | Show processing; never grant from client success alone |
| Verified initial purchase | `active` | Yes | Yes | Record source, advance revision, start first encrypted upload only after account/key enrollment |
| Verified renewal | `active` | Yes | Yes | Extend period idempotently; do not create a second entitlement |
| Auto-renew turned off | `active` until paid-through date | Yes | Yes | Show cancellation date and Manage Subscription; do not revoke early |
| Store-defined billing grace | `grace` | Yes through grace end | Yes | Show billing issue without blocking local work |
| Billing retry/account hold without service grace | `expired` | No | Yes during disclosed recovery window | Keep local outbox; direct user to store billing management |
| Paid period ends | `expired` | No | Yes during disclosed recovery window | Free sync/local/export continue; schedule vault retention workflow |
| Refund/revocation | `revoked` unless another source remains valid | No | Recommended read/export-only recovery, except account-security hold | Stop paid writes immediately; preserve local content and audit reason |
| Resubscribe/billing recovery | `active` | Yes | Yes | Cancel pending deletion and resume the same vault; never create duplicates |
| Provider/webhook temporarily unavailable | last verified state, bounded by server dates | Based on last verified dates | Yes if previously authorized | Fail closed for new paid access, fail safe to local outbox, reconcile later |
| Account deleted | separate deletion workflow | No | No after verified deletion request | Revoke sessions, remove mapping, delete vault under disclosed retention policy |

Approved for ordinary subscription expiry on 2026-11-28. A subscriber can restore or export existing Journal Cloud backups for 90 days from the verified end of service. Turning off renewal leaves access available through the paid period. Store-authorized billing grace also keeps service active until grace ends. Once service ends, new cloud uploads stop. Journal on the device, manual backup and free compatible siFia sync continue.

Show the exact recovery deadline and send reminders before it, including by email. Renewal during recovery resumes the same vault. At the deadline the expired cloud backups become eligible for deletion. Refunds, security holds, explicit account deletion and the timetable for erasing disaster-recovery copies require separate handling. The proposed additional 30 days for disaster-recovery copies is pending operational review. Publish the final terms before enabling sales.

The source record may lose its current expiry when RevenueCat reports inactive. Step 33 preserves the last end date observed while the production subscription gave access. A delayed notification must never extend the recovery window. This historical date alone cannot distinguish ordinary expiry from revocation. Before granting restore, verify the reason service ended, check the trusted device or recovery proof, and bind the download to the verified object. An already inactive source with missing history requires authoritative evidence. Never substitute the time the webhook arrived.

## Event processing rules

1. Authenticate the webhook and reject invalid signatures/authorization.
2. Insert the provider event ID under a unique constraint before processing.
3. Acknowledge receipt quickly; process asynchronously and retry safely.
4. Fetch current customer/subscription state from the provider after an event
   instead of trusting event order as the whole truth.
5. Update the provider source and recompute the account projection in one
   transaction with a monotonic revision.
6. Ignore duplicate and stale events. An older event cannot shorten a newer
   verified period unless a current provider lookup confirms revocation.
7. Run periodic reconciliation so a missed webhook cannot leave access wrong.
8. Separate sandbox/test and production sources. Sandbox can never grant a
   production entitlement.
9. Log event IDs, state transitions and correlation IDs—not receipts, tokens,
   journal text, encryption keys, email, or full webhook bodies.
10. Alert on dead letters, verification failures, event lag, reconciliation
    drift, and unusual cross-account claim attempts.

For Google Play, verify using `purchases.subscriptionsv2.get`, grant only a
purchased/active result, and acknowledge the initial purchase through the
trusted backend within the store deadline. Do not use order ID as the unique
purchase key. For Apple, verify signed transaction information/App Store Server
API state; the deprecated `verifyReceipt` endpoint is not the new design.

## Client behavior

| Situation | Journal client behavior |
| --- | --- |
| Signed out | Local mode. No billing SDK customer is allowed to authorize cloud operations. |
| User signs in | Switch to the account namespace only after the existing combine preview/confirmation; obtain billing subject separately. |
| Paywall opens | Fetch provider offering and server projection; present localized products and clear renewal/cancellation terms. |
| Purchase succeeds on device | Send/refresh through provider, then poll/refetch the server projection. Keep local data safe until server says active. |
| Restore Purchases | Explicit user action; refresh provider state and server projection. Account conflicts go to support/recovery. |
| Entitlement active | Enroll keys/device, then enable protected cloud outbox processing. |
| Billing fails/expires | Continue all local editing and free compatible sync; pause only paid cloud uploads. Never discard the outbox. |
| User changes account | Stop jobs, clear cached entitlement UI, lock the old account key, and initialize the new billing identity. |
| Server unreachable | Keep local writes/outbox. A cached badge may be shown, but cached access cannot bypass server enforcement. |

Apple states that transaction information normally refreshes automatically;
force `AppStore.sync()` only after an explicit Restore Purchases action because
it can prompt for App Store credentials.

## Required test matrix

Every test uses synthetic accounts and store sandbox/test environments. SQL,
when later prepared, is run manually by the user.

### Identity and authorization

| ID | Test | Pass condition |
| --- | --- | --- |
| I-01 | Anonymous client calls entitlement/vault endpoints | No owner data or paid operation is returned |
| I-02 | Account A requests B's entitlement, event, object, or snapshot | Denied; no existence leak or mutation |
| I-03 | Client sets `active`, product, expiry, source, quota, or owner | Rejected; projection unchanged |
| I-04 | A restores a transaction already linked to B | No transfer; recovery path shown and both vaults unchanged |
| I-05 | Sign out A, sign in B with queued uploads | A jobs stop; no A bytes/keys/metadata enter B namespace |
| I-06 | Same account on iOS and Android | One effective entitlement and one vault; no duplicate canonical records |

I-04 has local app coverage for both RevenueCat receipt ownership errors. The app directs the user to the original Journal account for checkout or restore. A server verification error still offers a retry. The two-account Play receipt check passed on the Pixel. Android internal build 7 enables Restore purchases for the confirmed recovery practice account used in the quota rehearsal. This account can only ask the store to restore. Checkout stays with the original Pixel tester. The second account's test ends before the production recovery request.

Google Play listed version 1.0.3 (7) as available to the three internal testers on November 29. The Pixel updated in place from version code 6 to 7. Android reported `com.android.vending` as the installer for both builds.

On build 7, the Pixel initially reported no active subscription. After a new sandbox purchase, tapping **Restore purchases** displayed “Sandbox subscription restored. The server confirmed production cloud access is off.” With the same Google Play login, the recovery practice account then received “Sign in to the Journal account you used to subscribe, then tap Restore purchases.” After switching Journal back to the original Pixel tester, Restore succeeded again and the server confirmed production cloud access was off. This run verified receipt ownership. It did not inspect either vault’s contents.

For the device check, first restore an active monthly or annual sandbox subscription with the original Pixel tester. Keep the same Google Play login, switch Journal to the recovery practice account, then tap **Restore purchases**. Record the store response. An active entitlement on the second account requires investigation. Switch Journal back to the original account and restore once more to verify it still has the active subscription. An already expired subscription leaves this check inconclusive.

After an existing or recovered purchase, the mobile restore flow asks the database to check upload eligibility using the signed-in account and the database clock. Local regression tests cover active and inactive responses, account switching, and an unavailable or malformed response. The device runs above predate this change.

### Store lifecycle

| ID | Test | Pass condition |
| --- | --- | --- |
| L-01 | Monthly and annual initial purchase | Server-verified active state; one source; upload begins only after key enrollment |
| L-02 | Pending, cancelled, or failed purchase | No paid entitlement; local content remains available |
| L-03 | Renewal | Period advances once; duplicate notification is a no-op |
| L-04 | User disables auto-renew | Access remains active through paid-through time |
| L-05 | Grace period | Cloud works only through verified grace end; honest billing UI shown |
| L-06 | Account hold/billing retry without grace | Upload pauses; local/outbox/export/free sync continue |
| L-07 | Expiry | Paid writes denied; retrieval policy and deletion schedule are correct |
| L-08 | Resubscribe before deletion | Same vault resumes; deletion cancelled; no duplicate objects |
| L-09 | Refund/revoke | Paid writes stop; reason and recovery policy apply; no local deletion |
| L-10 | Apple/Google subscription active simultaneously | Either source grants access; expiry of one does not override the other |
| L-11 | Sandbox event hits production endpoint | Cannot grant production access |
| L-12 | Reinstall/new device/explicit restore | Entitlement and decryptable vault recover only for the correct account/key flow |

### Reliability and adversarial delivery

| ID | Test | Pass condition |
| --- | --- | --- |
| R-01 | Same event delivered repeatedly/concurrently | One ledger entry and one effective transition |
| R-02 | Newer renewal arrives before older failure/expiry | Projection never moves backward without current provider confirmation |
| R-03 | Webhook signature/header invalid | Rejected, alerted, no state change |
| R-04 | Provider lookup times out | Event retries; no guessed access or premature revocation |
| R-05 | Database transaction fails mid-processing | Source/projection remain atomic and event can retry |
| R-06 | Webhook disabled or missed | Reconciliation repairs drift within the documented objective |
| R-07 | App/server offline during device purchase success | Store purchase can be recovered; no data loss or duplicate charge |
| R-08 | Google purchase remains unacknowledged | Alert/retry before deadline; entitlement is not silently left inconsistent |
| R-09 | Cloud kill switch activated | Remote writes stop while local edits/outbox remain intact |
| R-10 | Entitlement cache tampered with on device | Server denies unauthorized cloud operation |

### Data lifecycle and recovery

| ID | Test | Pass condition |
| --- | --- | --- |
| D-01 | Cancel with active paid period | Nothing deleted; active until store expiry |
| D-02 | Expire then export during recovery window | Complete decryptable export succeeds with no new cloud writes |
| D-03 | Retention deadline reached | Primary objects deleted once; audit proof remains minimal |
| D-04 | Disaster-recovery restore | Entitlement projection and encrypted object inventory restore to measured RPO/RTO without exposing plaintext |
| D-05 | Account deletion with active subscription | User is warned to manage store subscription; backend deletion does not claim store cancellation unless actually performed |
| D-06 | Key lost but billing active | Billing access does not bypass encryption; recovery flow is explicit and tested |

## Rollout gates

1. Approve billing provider, data-processing terms, product identifiers, pricing,
   storage allowance, recovery period, deletion period, and support process.
2. Resolve the React Native/billing SDK compatibility gate.
3. Prepare the additive Supabase schema and RLS/RPC/webhook design with rollback;
   user reviews and manually runs all SQL only after the design is accepted.
4. Implement provider test-store integration and synthetic webhook handling with
   the cloud feature disabled.
5. Pass the complete matrix in Apple sandbox/TestFlight and Google license-test
   tracks on physical devices.
6. Enable for internal accounts, then a small cohort, with a kill switch and
   monitored event/reconciliation objectives.
7. Charge ordinary users only after encrypted upload, restore/export, retention,
   operational recovery, and support runbooks pass—not merely when the paywall
   can complete a purchase.

## Primary current references

- Apple App Store Server API and signed transaction information:
  <https://developer.apple.com/documentation/appstoreserverapi>
- Apple App Store Server Notifications V2 event meanings:
  <https://developer.apple.com/documentation/appstoreservernotifications/notificationtype>
- Apple account association token:
  <https://developer.apple.com/documentation/storekit/transaction/appaccounttoken>
- Apple restore/synchronization behavior:
  <https://developer.apple.com/documentation/storekit/appstore/sync()>
- Apple receipt-validation migration guidance:
  <https://developer.apple.com/documentation/storekit/validating-receipts-with-the-app-store>
- Google subscription lifecycle and `subscriptionsv2.get` source of truth:
  <https://developer.android.com/google/play/billing/lifecycle/subscriptions>
- Google purchase security and backend acknowledgement:
  <https://developer.android.com/google/play/billing/security>
- Google account attribution:
  <https://developer.android.com/google/play/billing/developer-payload>
- RevenueCat pricing:
  <https://www.revenuecat.com/pricing>
- RevenueCat React Native prerequisite and installation guide:
  <https://www.revenuecat.com/docs/getting-started/installation/reactnative>
- RevenueCat entitlements and webhook behavior:
  <https://www.revenuecat.com/docs/getting-started/entitlements> and
  <https://www.revenuecat.com/docs/integrations/webhooks>
- RevenueCat HMAC signature verification over the raw webhook body:
  <https://www.revenuecat.com/docs/integrations/webhooks#webhook-signature-verification-hmac>
- RevenueCat server-side active-entitlement lookup:
  <https://www.revenuecat.com/docs/api-v2/customer/resources>
- Supabase external-webhook function authentication and secrets:
  <https://supabase.com/docs/guides/functions/auth-headers> and
  <https://supabase.com/docs/guides/functions/secrets>
