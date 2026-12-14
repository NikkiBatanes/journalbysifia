# Shared Journal inventory and implementation plan

Status: Finalized implementation baseline, 2026-11-03; Journal-only cloud
entitlement boundary clarified 2026-11-16. Planning and repository inspection
are underway; production shared sync, encrypted file backup, and Journal Cloud
are not delivered.

This plan supersedes the earlier proposal to migrate all siFia content immediately into one paid encrypted vault. Its product model is **two independent apps, one optional account identity, free compatible-record sync, and optional paid Journal Cloud**.

## Product rules already agreed

1. Every record saved by siFia should be visible in Journal by siFia when the same account is connected and Journal has a compatible renderer.
2. Records supported by both apps have one logical identity. Create, base-field edit, and deletion synchronize in both directions.
3. A siFia artifact that Journal cannot safely edit is display-only in Journal, with an `Open in siFia` fallback for unsupported interactions.
4. Dedicated Journal-only documents (Bible Study, Scripture Notes, Session Notes, reviews) remain in Journal. A later phase may let siFia display Journal extensions on shared records read-only; that does not enable creating or editing those extensions in siFia.
5. Journal-only extensions on a shared record do not expand the siFia schema. For example, note text syncs to siFia while a Journal photo remains a child extension.
6. Free siFia account sync and paid Journal Cloud are different capabilities. Existing siFia-supported data stays free. Journal Cloud covers automatic remote persistence for Journal-only records, extensions, and media.
7. A free encrypted manual export remains available. Data that only remains inside the app is not described as backed up.
8. Reviews and routine state orchestrate or reference canonical records. They do not replace or copy the canonical authored content they point to.
9. Either app can be used without installing the other. Journal works locally without an account. A Journal-only customer can create an account and purchase Journal Cloud directly inside Journal.
10. Installing both apps does not connect them. Signing in must not silently upload a pre-existing local journal; combining local records with an account requires a preview and explicit confirmation.
11. Compatible records created in Journal qualify for free shared sync regardless of their app of origin. For example, 80 locally created Heart Journals can be combined with a siFia account without buying Journal Cloud.
12. Existing siFia shared fields are server-readable unless a separate encryption migration is completed. Journal Cloud is designed for client-side encryption with user-controlled recovery. Neither shared-account authentication nor disk encryption alone is end-to-end encryption.
13. Journal Cloud expiry stops paid remote writes after applicable billing grace. Local writing, free shared sync, and free export remain available. Cancellation does not immediately delete content.
14. Paid recovery snapshots cover the complete Journal-owned inventory, including locally stored shared-capable base records when free shared sync is disconnected. Canonical sync routing and snapshot coverage are distinct. A snapshot preserves IDs/provenance; restoring it must reconcile existing account records rather than create a second canonical copy. Snapshot eligibility never substitutes for account adoption/backup consent or key enrollment.
15. Journal Cloud uses a dedicated server-owned entitlement. No current siFia tier, playbook/devotional counter, onboarding flag, or client-writable subscription field grants it. siFia AI-generation hardening is tracked separately unless a path becomes a direct shared-sync dependency.

The shared core is `packages/journal-contract/src` (`@sifia/journal-contract` package 0.1.2, capability contract version 3). Existing `src/compatibility` entry points delegate to the installed package. Both repositories pin the same vendored archive and lockfile integrity; only Journal owns the package source. It represents future extension read permissions, paid persistence of review/routine state, and Journal-specific check-in/weekly Moments that have no current siFia renderer. Remaining structured field mappings and runtime/server enforcement are still Phase 1/2 work; passing pure contract tests does not establish those features.

## Remaining delivery order · December 9, 2026

Complete the implementation work before beginning the final test phase. Defer automated suites, simulator and phone walkthroughs, sandbox purchases, email delivery checks, and TestFlight or Play verification to that phase. Keep prior results with the build and behavior they covered.

1. **Journal coverage and restore.** Use the local export inventory for encrypted cloud snapshots. Preserve account ownership, edits, draft relationships, and original IDs. Surface supported records, file-only items, and missing media before backup or restore. Finish handling audio and draft attachments. Preserve the restore path for older single-note backups.
2. **Cloud storage and recovery.** Support resumable transfers beyond the original 2 MiB single-request limit. Confirm the complete encrypted snapshot before reporting success. Finish automatic backup, version retention and deletion, and the replacement-phone workflow for full snapshots.
3. **Customer screens and operations.** Connect Back up now, last confirmed backup, storage usage, recovery and errors to the expanded data path. Finish recovery-reminder delivery and scheduling. The hosted sender settings are present. Inbox delivery is part of final testing. Keep the free local export accessible independently of cloud membership.
4. **Final testing and release.** Run the automated suites together, then check iPhone and Android backup and restore with mixed records, media, interrupted transfers and older archives. Verify store builds, sandbox billing isolation, reminder delivery, and a hosted restore with a verified production subscriber when one is available. Use a disposable destination for restore walkthroughs. Apply hosted SQL manually through the existing operator workflow.

### Backup and Cloud progress · December 9, 2026

Each milestone counts once within its phase. The first three percentages measure implementation in source. The last measures final-candidate validation and release. Earlier sandbox and device results remain useful historical evidence. They do not count as passes for this candidate.

| Phase | Complete | Implemented milestones | Outstanding milestones |
| --- | ---: | --- | --- |
| 1. Journal coverage and restore | 7/7 · 100% | Stable local inventory with original IDs, account-checked mixed-record upload with explicit preview and consent, add eligible missing records from a mixed snapshot, older single-note restore, Journal voice recording backup and restore, Session Note and guided reflection draft attachments, owner-verified restore by original identity | Final verification is in Phase 4 |
| 2. Cloud storage and recovery (internal candidate) | 5/5 · 100% | Encrypted device and vault enrollment, persistent upload queue with server confirmation and retry, resumable subscriber uploads and restore up to 12 MiB, opt-in automatic backup in foreground and OS-scheduled background runs, replacement-phone recovery of supported content with a destination preview and older version selection | Subscriber-selected version deletion is implemented. Launch uses manual review after ordinary expiry. Seven daily database backups confirmed. Supabase is the sole file location during development. The independent file copy and its retention are tracked as a future backend update |
| 3. Customer screens and operations | 6/6 · 100% | Subscriber and plan status, backup action and confirmed history, storage usage and recovery deadline, separate encrypted local export, reminder worker and paused schedule prepared in source, dedicated Journal mailbox with both required hosted settings confirmed | Deploy the worker, apply the schedule and confirm inbox delivery during Phase 4 |
| 4. Final testing and release | 0/6 · 0% | Deferred at the owner's request | Automated regression suite, iOS device walkthrough, Android device walkthrough, hosted subscriber recovery, reminder delivery check, release build and store verification |

The Supabase-only internal candidate covers 18 of 18 implementation milestones. The original scope covers 18 of 19. The independent file copy, retention setup and isolated recovery drill move together to a future backend update. Review this remaining recovery risk before a paid public rollout.

The subscriber screen now prepares a read-only inventory for **Back up now** and shows category counts before requesting the saved recovery code and upload confirmation. Settings may include the local name and birthday. A snapshot containing an unmatched account marker is declined. The mixed snapshot follows the encrypted queue and confirmed-history path used for Session Notes. The updated app and server source support 12 MiB per encrypted snapshot. The hosted limit remains 2 MiB until rollout. The restore screen adds eligible missing entries and keeps existing edits. Settings, Gospel records and legacy records remain archive-only. Saved Journal M4A recordings, JPEG and PNG photos are packaged with supported entries and writing drafts. Both recording and photo restores use the device-protected media store. The managed restore limit is 16 MiB per attachment. An older backup that contains only an attachment path holds the affected entry or draft during restore.

Subscribers can enable automatic backup from the whole-journal preview on each enrolled phone. The app uses the saved recovery code once to create a device-protected vault credential. While Journal is open and online, it checks on foreground entry, reconnection, opt-in and every 15 minutes. Writes through the local Journal, reflection, prayer and Bible study stores also trigger a check after eight seconds without another write. The encrypted queue records the content revision and encrypted parts together so the same automatic version can be retried. Turning the setting off removes its pending automatic upload. Manual uploads and confirmed history remain available. Consent is scoped to the signed-in session, account, vault and enrollment. On iOS the app requests background refresh. On Android it registers a periodic job requiring network connectivity. Both use an hourly scheduling request and defer actual timing to the OS. Each run checks device access, network availability, the current sign-in and the matching opt-in before using the subscriber queue. The background worker handles only the current automatic upload and waits for the local restore check before capturing a new version. Revocation, loss of connectivity and OS expiration stop further transfer work. Final testing must cover a cold launch, locked phone, disabled refresh, interruption midway through an upload, and opt-out on each platform.

Subscriber restore now checks original local and server identifiers against the backup and destination journal. For eligible synced entries, it reads the signed-in owner’s current row, compares the saved revision and supported fields, and repeats the comparison before the local write. Eligible account-owned Journal-only entries can recover under their original IDs. Existing edits, ambiguous mappings, missing server rows, and newer account versions are held. Legacy reflection bundles require a proven child mapping. Free local file import continues to hold account-linked entries.

On both mobile platforms, the subscriber queue now stages encrypted files larger than 192 KiB in parts. It commits the parts together, in order, under the existing account and vault scope. Earlier queued files still use their original format. Backups up to 2 MiB use the existing endpoint format. For larger backups the worker records the Storage upload session against the reserved snapshot, asks Storage for its accepted offset and verifies each signed part before forwarding it. On completion it reads the private object back and compares its SHA-256 and size to the signed archive before recording it in history. Both mobile restore paths accept the same 12 MiB ceiling. Before releasing the new mobile builds, manually apply [Step 71](manual-sql/journal-cloud-upload/71-resumable-subscriber-backups.sql) after Step 70 and deploy the updated subscriber upload and history workers. This migration and the interrupted-transfer walkthrough are pending. Account switching, duplicate identities, server edits, device playback and replacement-phone draft recovery belong in the final testing phase.

Replacement-phone recovery now lets the owner select verified backups in pages of ten. The next page starts after the selected account’s last snapshot, ordered by creation time and snapshot ID. The existing first-page API remains available. For rollout, manually apply [Step 72](manual-sql/journal-cloud-upload/72-page-subscriber-backup-history.sql) and deploy the updated subscriber history worker before distributing the mobile change. Both remain pending. After enrollment the recovery screen can reuse the just-entered code for the first version selected within two minutes on the same visit. Leaving the screen or backgrounding clears the handoff. Before adding records, Journal shows how many are eligible, already present, conflicting, or held. Confirmation requires the same set of record keys and repeats account and device checks. An older Session Note can be restored under its original identity if missing, or recovered as a separate copy. Settings, Gospel and legacy categories remain labeled archive-only.

Active subscribers can select one dated version in Recent cloud backups and confirm permanent removal. When the 5 GB allowance cannot fit an upload, the encrypted copy stays queued on the phone. The app records this status across restarts. A removal releases the charge once after Storage removes the file. An interrupted removal stays visible for retry. Manual rollout requires Step 73 and the matching history and upload workers, followed by the updated mobile build. At launch, ordinary expirations past their 90-day deadline go to manual review. Step 75 shows each eligible account’s verified backup count and the recorded status of each reminder for that deadline. An accepted message records SMTP acceptance. Inbox delivery is verified separately. [Version removal](manual-sql/journal-cloud-upload/73-delete-subscriber-backup-version.sql) · [Expired backup review](manual-sql/journal-cloud-upload/75-review-expired-backups.sql)

The new reminder worker uses the existing confirmed-address queue and sends through the siFia mail host. Step 74 updates eligibility for backups through 12 MiB and installs a paused five-minute dispatch schedule. Eligible owners receive an expiry notice and a final-week reminder for each recovery deadline. The first notice can catch up during the first seven days. Each claim rechecks the current production entitlement, backup availability and confirmed address. During final rollout, manually apply the SQL and deploy the worker. The sender defaults to `journal@sifia.app`. The hosted secret list confirms the presence of `JOURNAL_REMINDER_SMTP_PASSWORD` and `JOURNAL_REMINDER_QA_INBOX`. Authentication and delivery await final testing. With customer delivery disabled and the schedule paused, manually run [Step 77](manual-sql/journal-cloud-upload/77-check-hosted-recovery-email.sql). Confirm the hosted QA email arrived. After that check and approval for customer sends, set `JOURNAL_RECOVERY_REMINDERS_ENABLED=true` and activate the named cron job. A dropped acknowledgement after submission leaves the attempt for manual review. [Reminder schedule](manual-sql/journal-cloud-upload/74-prepare-recovery-reminder-schedule.sql)

The December 9 production dashboard showed seven scheduled database backups. Encrypted subscriber files require independent Storage protection. The owner confirmed there is no second file location. Final internal testing uses Supabase as the primary file store. A future backend update can add an independent copy. An isolated recovery drill for that copy belongs to the same update. The private inventory, optional file-copy tool and offline comparison are prepared in source. Confirm the independent destination and its retention configuration before publishing an operational-copy deadline. [Recovery coverage and drill](journal-cloud-encrypted-storage-and-recovery-plan.md#current-coverage-and-the-operator-file-inventory)

## Current architecture discovered in source

Execution rule: **you run all SQL manually in Supabase**, including read-only
audits, migrations, verification, and staging SQL tests. The agent prepares and
reviews files and reviews your results; it does not execute SQL through CLI,
API, a database connection, browser SQL Editor, or automated tests. The earlier
audit executions predate this rule. Non-SQL local code/tests can continue.

### siFia

siFia Moments currently queries several Supabase sources directly:

| Source | Representative content | Current behavior |
| --- | --- | --- |
| `journal_entries` | Gratitude, to-dos, wins, looking forward, today's focus, devotional markers | Cloud CRUD and Moments presentation |
| `reflection_entries` | Heart/reflection journals, guided, devotional, and playbook reflections | Cloud CRUD and Moments presentation |
| `prayers` | Journal prayers, people prayers, prayer requests, devotional and playbook prayers | Cloud CRUD and Moments presentation |
| `time_blocks` | Planner/time-block moments | Cloud CRUD and Moments presentation |
| `devotionals` | Generated/saved devotional artifact | siFia-owned artifact; full Journal display mapping still needs confirmation |
| `playbooks` and faithful actions | Generated/saved playbook artifact and actions | siFia-owned artifact; Journal has partial compatibility models |

The live catalog confirms `playbooks.action_steps` alongside related tables such as `playbook_action_steps`, `playbook_sub_tasks`, and `playbook_screens`. Generic tables named `action_steps` and `faithful_actions` do not exist in the audited project. `reflection_entries` also lacks several advanced fields declared by the Journal DTO; use the reviewed per-family projection rather than inserting that DTO directly.

Deployed schema/RLS/grant metadata was collected read-only on 2026-11-04. The [first deployed security audit](shared-journal-security-audit-2026-11-04.md) records the evidence, authorization findings, schema differences, and remaining checks. Raw definitions stay in private local evidence storage; no customer content was read. Remediate the privileged RPC and entitlement-write findings before enabling new Journal network paths.

### Journal by siFia

Journal is moving toward auth-independent local-first canonical repositories:

| Local source | Representative content | Notes |
| --- | --- | --- |
| `LocalJournalEntry` | Morning/evening moments, gratitude, focus, plans, wins | AsyncStorage, versions, tombstones, sync status, optional account link |
| `LocalReflectionEntry` | Heart Journal, guided reflections, Scripture and session notes | AsyncStorage, versions, tombstones, flexible metadata |
| `LocalPrayerEntry` | Prayer journal, people, needs, answer lifecycle | AsyncStorage, versions, tombstones |
| `BibleStudySession` | Bible Study workflow and canonical reflection/prayer references | Journal-only |
| `RoutineState` | Morning/evening progress and canonical content references | Orchestration, not authored content |
| `LocalReviewEntry` | Weekly/monthly/quarterly/year-end/begin-year answers and references | Orchestration plus review-authored answers |
| `PrayerDraft` | Incomplete prayer writing | Journal-only draft |
| Journal blocks | Text, tables, columns, Scripture, photos, voice, and other advanced blocks | Media still uses URI-based persistence and needs a durable media vault |

Journal also contains a read-only siFia compatibility boundary for reflections, prayers, devotional/playbook origins, and faithful actions. It does not yet provide a canonical two-way sync engine.

## Compatibility inventory v1

This is a source-backed starting inventory supplemented by deployed column/policy metadata. Each family still needs synthetic fixtures matching its proven persisted shapes before migration code is written; no customer-authored content is required for those fixtures.

| Family | siFia | Journal | Intended behavior | Remote persistence |
| --- | --- | --- | --- | --- |
| Daily gratitude/to-do/focus/win/looking-forward | Create/read/edit/delete | Create/read/edit/delete | Shared base record, bidirectional for validated payloads | Free siFia account |
| Morning check-in / weekly gratitude / weekly looking forward | No matching source types/renderers found | Local canonical Moments | Journal-only; never coerce into a different shared daily type | Local export or paid Journal Cloud |
| Heart Journal/reflections | Create/read/edit/delete | Read adapter plus local CRUD | Shared base record, bidirectional | Free siFia account |
| Prayers/needs/responses | Create/read/edit/delete | Read adapter plus local CRUD | Simple supported base fields mapped; rich Journal lifecycle/history requires an explicit mapping | Free siFia account for compatible base; Journal-specific extensions remain separate |
| Time blocks | Create/read/edit/delete | Local and legacy implementations | Explicit-zone one-off parent mapping implemented; recurring/virtual/exception records held for consolidation | Free siFia account for compatible base |
| Saved devotional artifact | Full siFia experience | Partial derived-record compatibility | Display-only in Journal initially | Free siFia account |
| Saved playbook artifact/actions | Full siFia experience | Partial derived-record/action compatibility | Display-only in Journal initially | Free siFia account |
| Bible Study | Unsupported | Full local feature | Journal-only | Local export or paid Journal Cloud |
| Scripture Note | Unsupported | Full local feature | Journal-only | Local export or paid Journal Cloud |
| Session Notes | Unsupported as a dedicated document family | Full local feature | Journal-only | Local export or paid Journal Cloud |
| Reviews | Unsupported | Full local feature | Journal-only orchestration | Local export or paid Journal Cloud |
| Routine state | Unsupported as a shared record | Local references | Journal-only orchestration | Own state: local export or paid Journal Cloud; referenced records follow their own persistence rules |
| Prayer drafts | Unsupported | Local draft | Journal-only | Local export or paid Journal Cloud |
| Advanced blocks | Unsupported | Partial/full editor support | Journal-only child extension | Local export or paid Journal Cloud |
| Photos and voice | Unsupported in shared note schema | URI-based blocks | Journal-only child extension | Local export or paid Journal Cloud |

## Hybrid shared-record rule

One screen may compose a free shared base and a Journal-only extension:

```text
shared record: note-123
  title, text, selected date, shared metadata, version

journal extension: extension-456
  parent_record_id: note-123
  blocks: [photo]
```

- Editing the shared title or text in Journal updates `note-123` and becomes visible in siFia.
- Adding or removing the photo only mutates `extension-456`.
- Without Journal Cloud, the extension is local and included in manual export.
- With Journal Cloud, the extension and encrypted media synchronize between Journal clients.
- Future siFia display requires the same account, an authorized device with decryption access, and remotely available extension bytes. Local-only extensions remain accessible inside Journal; same-device installation does not grant access across app sandboxes.
- siFia may edit shared fields while its extension renderer stays read-only. Read-only UI is a product capability, not cryptographic proof of which binary made a request; stronger app-specific restrictions require server-enforced authorization.
- A plain-text rendering of an advanced block is display-only unless a reversible editing contract exists. Never overwrite the structured source from a flattened preview. Text explicitly included in shared base fields is server-readable; private block text must not silently enter that projection.
- Shared edits use base-revision checks and allowlisted patches. Hidden and unknown extensions survive edits made by old clients.
- Deleting the shared record creates a tombstone and moves its extensions to recoverable trash before retention cleanup.

### First field mapping: Heart Journal and plain reflections

Implemented preparation boundary: `src/compatibility/sharedReflectionFieldContract.ts`. These mappings are verified against the two repositories' reflection types/editors, not against the deployed schema. No network write or account-screen integration is enabled.

| Persisted local field | Prepared shared base | Journal retention / editing rule |
| --- | --- | --- |
| `title`, plain `content` | Copied explicitly | May receive a validated shared text patch |
| `selected_date`, `tags` | Valid calendar date; copied tag array | May receive a validated shared patch; date moves require the future transactional writer |
| `type`, `source` | Preserve known discriminators; unknown values require review | Incoming text patches cannot reclassify the record |
| `metadata.prompt` | Historical prompt | Incoming text patches cannot replace the original question |
| Known devotional/playbook IDs, titles, day/question context in metadata | Explicit historical-context allowlist only | Incoming text patches cannot reparent records or overwrite context |
| `metadata.journalBlocks` / legacy `journal_blocks` | Excluded | Photos, voice, rich blocks, and unknown block versions stay intact in Journal |
| `metadata.journalClassification`, `questionTopic`, unknown metadata | Excluded | Retained in Journal; no flattening or bulk metadata upload |
| Structured guided JSON / guided journey metadata | Entire record held for explicit mapping review | Private nested answers/notes never enter a plain-text sharing path accidentally |
| Bible Study, Scripture Note, Session Note | Classified as Journal-only | Remain eligible for local export / optional Journal Cloud |
| IDs, owner links, timestamps, sync status, local bookkeeping | Excluded from the base DTO | Used separately for routing, ownership, and conflict checks; never spread into an insert |

The local reflection adapter now feeds metadata into the merge preview. No body, media URI, or private block payload is put into preview results. Applying an incoming text patch requires a matching account, remote identity, and local version. Because the current store has one dirty flag, any unsynced local state is conservatively held for reconciliation rather than guessing that it is extension-only. The helper prepares an immutable next record; the future executor must persist it atomically, and must not send it through the current version-incrementing AsyncStorage update helper.

### Daily journal and prayer mappings

`sharedDailyJournalFieldContract.ts` validates the actual JSON shapes emitted by both apps for gratitude, Todo, focus, win, and looking-forward entries, including proven older variants. It checks nested item fields, preserves original supported JSON bytes and known playbook context, and excludes private metadata from the shared DTO. Unknown keys inside the JSON body require mapping review rather than being silently dropped or uploaded. Contradictory Todo completion flags require reconciliation. The canonical composer routes Time Blocks to their dedicated adapter rather than the daily adapter.

Source inventory found no `morning_check_in`, `weekly_gratitude`, or `weekly_looking_forward` types in the siFia client. Contract v3 assigns these to `journal_only_moment`; the broad daily-journal contract no longer implies that a Journal morning check-in can already round-trip through siFia.

`sharedPrayerFieldContract.ts` maps simple journal/ACTS, people/request, devotional, and guided-playbook prayers using explicit fields and known scalar origin context. Text patches cannot mutate prayer lifecycle state, reparent the record, or replace private metadata. Rich `prayer_needs`, answer/update/lifecycle histories, and tracking flags are held for an explicit lifecycle mapping; the existing siFia client does not model these structures, so flattening them into one answered flag would lose meaning. These cases remain intact locally and are surfaced with a reason in preflight. This is a temporary compatibility gate, not a paid restriction on otherwise compatible base writing.

`sharedJournalCanonicalPreflight.ts` now composes the daily, reflection, and prayer adapters for a caller-supplied, validated canonical snapshot. A 300-record fixture includes 80 Heart Journals, 20 daily gratitude records, 20 simple prayers, 100 Bible Studies, and 80 Session Notes: 120 shared bases and 180 Journal-only documents. The result contains IDs/classifications/counts/reasons, never bodies or attachment URIs. Both snapshot-completeness flags are required by the composer; incomplete snapshots and account mismatches return a blocked preview. This helper neither reads the live stores nor certifies the current AsyncStorage inventory as transactionally consistent. Reviews, routines, drafts, and legacy bundles are not included in this canonical-entry count; their cloud/export inventory remains separate.

### Time Blocks and shared package distribution

The package Time Block adapter reads persisted parent envelopes, preserves aware start/end instants and their named time zone, and checks the selected calendar date in that zone. It supports one-off timed/all-day records without forcing every all-day interval to be exactly 24 hours. Unknown/missing zones, naive timestamps, inconsistent dates, and malformed completion state require review. Text-only patches preserve local metadata and calendar linkage. Schedule changes require the future transactional/series protocol.

Both app sources expand recurring series into UI occurrences that reuse the parent ID and attach `_virtualInstance`, `_originalDate`, and `_virtualDate` metadata. Those derived occurrences must never be uploaded as new parents. Custom/aliased repeat rules, series cutoffs, and exception dates remain held until their zone-aware semantics are reconciled and tested on devices.

| Time Block fields | Prepared behavior |
| --- | --- |
| Aware start/end, selected date, zone, all-day flag, title/category/location/plain description | Explicit supported base projection |
| Known `playbookId`, `stepId`, `subtaskId`, titles/source/action-step context | Retained using scalar allowlists; conflicting inner/outer parent context requires review |
| Private/unknown note metadata | Retained locally; excluded from the shared base |
| Native `calendar_event_id`, alert, alarm minutes | Device-local; never copied into a shared cloud row |
| Recurrence, exceptions, virtual occurrences | Held for dedicated mapping; no expansion or parent creation in the adapter |

The core package owns capability policy, merge preflight, common validation, and the Time Block boundary. Journal-specific daily/reflection/prayer adapters still use its core through compatibility facades; siFia imports the same installed package through `src/compatibility/journalContract.ts`. Vendored archives let independent checkouts resolve the package without a sibling repository or registry publication. `contract:check` rebuilds and compares archive bytes; it refuses a changed archive at the same version. Both lockfiles pin integrity. Package installation adds one dependency and no native modules, third-party runtime dependencies, or lifecycle install scripts.

## Inventory work still required

Before schema implementation, capture sanitized fixtures for every production discriminator and answer these questions:

1. Which `journal_entries.content_type` values exist in production, including legacy spellings?
2. Which reflection `type`, `source`, and metadata combinations exist?
3. Which prayer origins and lifecycle formats exist, including requests and answer history?
4. Is a saved devotional itself expected in Moments, or only authored prayers/reflections produced from it?
5. Which playbook fields/actions must Journal display, and which interactions must open siFia?
6. Which records use a stable UUID today and which rely on natural keys or duplicated IDs?
7. What are the live RLS policies, foreign keys, triggers, uniqueness constraints, and deletion cascades?
8. No current siFia subscription tier includes `journal_cloud`. Any future bundle requires an explicit product decision and server-issued entitlement source; it is not inferred from the siFia tier.

No record bodies should be placed in tickets, analytics, logs, or committed fixtures. Fixtures must be synthetic but structurally faithful.

## Progress accounting

Percentages below are conservative planning estimates against the deliverables and exit gates in this version, not a security certification or a shipped-feature percentage. A phase reaches 100% only when its exit gate has recorded evidence. Existing local editors, auth helpers, or IAP dependencies alone do not complete a new integration phase.

**December 9 estimate: 47.2% of the full roadmap** (previously 45.7%). The total includes local backup, Journal Cloud, shared sync between both apps, migration and launch operations. Phases 0–10 carry the original weights, totaling 100%. The calculation is `sum(weight × phase completion / 100)`. Phase 11 is future work outside that total.

Free local backup is estimated at **96%**, encrypted Journal Cloud at **75%**, and billing at **98%**. Three estimates changed in this review. Phase 4 rises from 3% to 15% to recognize earlier verified work on durable Session Note photos. Phase 6 rises from 45% to 48% for preserving the onboarding profile during account connection and recovering a vault through the replacement-phone screen in local testing. Phase 8 rises from 72% to 75% for restoring an older note and photo on a fresh simulator, preserving edited copies on repeat restore, and tracking queued uploads until confirmation. The increments are planning judgments against each phase’s remaining scope.

Apple accepted the upload of build 14. The iPhone tester reported “Photo unavailable” when reopening a Session Note. The update check remains open pending an on-device retest with the release picker fix. Android build 9 is signed and ready locally. Its internal rollout and the Pixel update are pending. Hosted subscriber restore still needs a verified production entitlement. Recovery reminder delivery awaits an SMTP inbox test.

<details>
<summary>Evidence recorded at the previous estimate</summary>

The deployed and verified profile and Seeker helper fixes each contribute a conservative five points to Phase 2. Phase 9 now includes RevenueCat client identity, both store catalogs, localized cross-platform offering reads, the non-purchasing preview, isolated signed webhooks, authoritative reconciliation, forced-RLS server entitlement projection, and guarded app-side purchase/owner-read foundations. Phase 3 now has an isolated, synthetic-only OP-SQLite/SQLCipher candidate with a device-only Keychain/Keystore key boundary, focused key tests, native Android/iOS dependency integration, and a fail-closed native dependency gate. Its development diagnostic passed activation, rollback, reopen, wrong-key, deterministic disk-full, and forced-process-interruption assertions on both platforms with SQLCipher 4.19.0. Raw-file inspection of both synthetic databases found neither the known probe text nor a readable SQLite header. The dependency review and automated gate reject the current native graph for customer data because its bundled OpenSSL 3.6 provider is end-of-life; the 3.5.9 LTS candidate has passed native file compatibility and packaged release restart checks on arm64 simulators. The candidate provider also links for physical iPhones, both simulator architectures and all four Android ABIs. An isolated full Play bundle and iPhone device archive passed binary inspection. Hardware tests and production adoption remain. Initial production dependency triage made two narrow fixes, resolving the `uuid` advisory and the invalid Expensify peer tree while reducing the audit from 21 to 18 findings; Markdown, navigation, build-tooling, and other transitive findings remain controlled release work. The local in-memory recovery contract enumerates unfinished session notes, guided reflections, routine drafts, Gospel-authored content, and a strict preference allowlist while excluding tokens, device secrets, analytics outboxes, offline queues, and caches. It now preserves exact source-key provenance and has a pure fail-closed restore planner that validates owned namespaces, reconstructs indexes, derives the latest Bible Study pointer, and excludes unmapped legacy records without writing storage. A storage-agnostic restore executor now requires the canonical ownership policy and a shared exclusive mutation lease, persists rollback evidence before mutation, verifies the final key/value set, automatically restores the exact prior state on failure, and retains recovery artifacts when rollback cannot be completed. A versioned portable-manifest preflight also bounds record/media/container sizes, nesting and string allocation, exact opaque asset paths, media allowlists, hashes, asset owners, and authenticated final-marker evidence. The archive-crypto provider work now pins and verifies the official libsodium 1.0.22 source, proves the selected Argon2id plus secretstream primitives in a synthetic native host harness, reproducibly builds/verifies four-ABI Android Prefab and iOS device/simulator XCFramework artifacts, defines a codegen-verified synthetic-only TurboModule boundary for both platforms, and integrates synthetic-only native providers that run off the JavaScript thread on Android and iOS. A canonical, digest-locked portable vector now proves that the host, Android, and iOS derive the same key, produce the same authenticated bytes, and reject the same invalid inputs. Synthetic-only native diagnostics now prove bounded encrypted file transport plus authenticated JPEG/M4A packaging. The media boundary enforces signature/MIME agreement, per-asset and aggregate limits, UUID ownership, opaque paths, unique IDs/paths, SHA-256 content binding, metadata-bound AAD, ordered chunks, and an authenticated final marker. ARM64 runtime diagnostics on both platforms passed the crypto, transport, and media assertions without writing plaintext or exposing customer-data methods. The production gate remains closed pending a reviewed production storage/coordination adapter, startup recovery integration, clean-device restore with customer-selected attachments, and a separately reviewed customer-data surface. Both stores have monthly and annual sandbox purchase and restore evidence. The customer-facing release checkout and restore remain open. The many remaining deletion, revision/change-feed, runtime, migration, recovery-drill, shared-sync, and release deliverables keep overall credit narrow. The earlier approximately 19% groundwork/readiness estimate measured a different scope. Future optional display work is excluded from the launch denominator.

</details>

| Phase | Deliverable | Weight | Completion estimate | Status / evidence |
| --- | --- | ---: | ---: | --- |
| 0 | Complete inventory and compatibility fixtures | 6% | 88% | Live schema/policies/grants, selected function bodies, deployed receipt source, and local recovery stores including authored drafts/Gospel/settings are classified; deletion-source verification, full variant fixtures, and remaining configuration review are open |
| 1 | Shared field and capability contract | 6% | 80% | Versioned core consumed by both apps; one-off Time Block/daily/reflection/simple prayer mappings tested; recurring/lifecycle/structured mappings and write-path adoption remain |
| 2 | Secure backend and legacy compatibility | 12% | 10% | Owner-bound profile and fixed-Seeker bootstraps are deployed and passed synthetic, metadata, and A/B app tests; other privileged RPCs, table entitlements, receipt/deletion authorization, and revision/change-feed enforcement remain |
| 3 | Transactional encrypted local storage | 12% | 36% | OP-SQLite 19.0.5 with SQLCipher is integrated as a synthetic-only candidate; iOS and Android passed activation, rollback, reopen, wrong-key, deterministic disk-full, forced-process-interruption, and raw-file checks. A tested fail-closed dependency gate rejects the bundled end-of-life OpenSSL 3.6 provider for customer data; an isolated OpenSSL 3.5.9 LTS build passed read/write compatibility on both platforms. Isolated arm64 Release packages passed on the iPhone simulator and Android emulator. The provider archives cover both iOS platforms and all four Play ABIs. The iPhone device archive and four-ABI Play bundle passed package inspection. The physical iPhone Duo and iPhone 15 Pro Max both passed encrypted save and reopen. Physical Android testing, production adoption and customer migration remain |
| 4 | Durable media and extension storage | 8% | 15% | Session Note photos can be copied into encrypted app storage and recovered with their note. Legacy attachment migration, voice, and preserving structured blocks during shared edits remain open. |
| 5 | Free encrypted export and safe restore | 10% | 96% | Confirmed local restore in development can add missing, unlinked journal entries, reflections and prayers with supported photos from the encrypted backup or a verified copy in the destination journal. More → Account & Data exposes free local backup in development builds. Development builds can save an encrypted device snapshot with supported JPEG and PNG photos through the system file picker. The user keeps a separate recovery code. The iPhone simulator saved and reopened the export in Files. The native reader verified another Files export on a fresh iPhone simulator using only the file and code. Native tests exchanged generated archives between Pixel and iPhone in both directions. The Pixel 8 emulator saved a device backup in Downloads and reopened it through Android Files with the recovery code. Journal verified six records and zero photos. The development preview displays the backup date, record categories, photos and any older records that restore would skip. A host integration test restored a generated device-format backup into an isolated journal and recovered both reflections and their shared photo in fresh processes. The iPhone simulator and Pixel 8 emulator confirmed the Files sample restore, reopened its reflection and date index after a process restart and displayed its photo. Practice exports verify the captured photo bytes before saving. The development check reads local entries and reports which referenced picker JPEG and PNG files can still be opened. The development Files screen can export a practice journal with 0–300 entries. The native reader and restore preview handle practice backups with variable entry and image counts. The journal photo-block resolver now handles variable entry counts and shared photos. A revised practice entry can now add or replace a photo. The restore verifies the new image before recording the copy and reuses its encrypted file on retry. The practice restore now compares a revised backup against the current device entry. Automated tests cover preserving the device version, keeping both, a device edit during preview, and retry after interruption. Reopening the same backup after Keep both now checks the practice database for a completed import before copying photos. The Keep both walkthrough passed through Files on the Pixel 8 emulator and the dedicated iPhone simulator. Both reopened the sample database and verified four entries and two photos. Android Files and iOS Files both passed the sample preview, cancellation and confirmed restore checks. The development adapter can compare a restore with an existing journal and report key counts. The development restore flow previews the verified entry count, photo count and total photo size before confirmation. Both the Pixel 8 emulator and the dedicated iPhone simulator saved an encrypted sample through Files and restored both entries and both photos using the recovery code. Development startup verifies a pending synthetic restore before loading Journal. Inventory/validation preserves exact record-key provenance; a tested pure planner rejects namespace/key mismatches and emits no writes. The portable-manifest preflight enforces version, allocation, count, path, media, hash, ownership, total, and authenticated-final-marker boundaries. The provider gate remains closed, but the host harness and audited Android/iOS artifacts verify libsodium 1.0.22 packaging/symbols, React Native 0.88 codegen accepts the synthetic-only TurboModule contract, both native providers passed ARM64 runtime assertions off the JavaScript thread, and a digest-locked portable vector proves identical key/byte and rejection behavior across host, Android, and iOS. Synthetic-only native file transport proves bounded durable publication and cleanup; authenticated media packaging proves signature/MIME validation, content/owner/path/AAD binding, ordered chunks, and final-marker enforcement. The storage-agnostic restore executor now proves pre-mutation rollback staging, exact owned-key replacement, read-back verification, automatic rollback, interrupted recovery, and fail-closed evidence retention under an exclusive mutation lease. A development adapter recovered an interrupted fixture before the first read on reopening an encrypted database on the iOS simulator and Android emulator. Both platforms also retrieved their device-held test key and rolled back an interrupted restore in a fresh app process. A generated text entry and its index also survived file transfer and database reopen in both directions between iOS and Android. A clean Android installation restored an iOS photo fixture, and a clean iOS installation restored a host-generated photo fixture. An interrupted full-size file-backed photo restore recovered on the development Mac. The iOS simulator and Android emulator both recovered the original full-size photo and retried successfully after process death with the replacement database write pending. Both platforms also recovered and retried after the app closed midway through copying the encrypted photo and immediately after publishing it. Both targets recovered two entries with a shared photo and preserved the file until the last reference was removed. A fresh iPhone simulator restored a single encrypted backup from the Pixel 8 containing both entries and both photos. Both platforms discarded a partial two-photo restore after process termination and verified the full retry after reopening the encrypted practice database. Both platforms recovered 96 practice entries and their index after a simulated disk-full interruption. Development startup now checks the local journal for an interrupted restore before opening the editors. Internal store builds verified the local export date after reopening. Broader release activation and the full clean-install restore matrix remain open. |
| 6 | Account connection and device enrollment | 8% | 48% | The local account-flow tests preserve the onboarding name and birthday. A fresh iPhone simulator recovered the original vault through the subscriber screen. Recovery now survives closing and reopening the receiving app on both QA platforms. Hosted iOS-to-Android approval and replay denial passed for previously enrolled practice devices. Saved practice codes recovered the originating iPhone’s vault key on a fresh iPhone simulator and separately on a Pixel emulator. An account-bound key created on the iPhone simulator opened on the Pixel emulator with the saved code. Hosted save, retry and recovery passed, including recovery on a third installation after approval. Revoking that installation blocked further hosted recovery while both original devices retained access. The practice code now derives a vault-specific public verifier. A replacement iPhone simulator enrolled with the saved practice code alone and recovered the original vault. The hosted first-device database checks passed, and both QA platforms signed a registration that passed the local server verifier. The first signed-in iPhone registered its vault and reopened it after an app restart. The server rejected a competing first-device request from the Pixel. Customer rollout and account merging remain open. |
| 7 | Free bidirectional sync and initial merge | 14% | 15% | Canonical preflight includes one-off Time Blocks through the shared core; consistent storage snapshots, remote adapters, confirmation UI, executor, outbox/cursor/conflict engine remain |
| 8 | Encrypted Journal Cloud and versioned recovery | 12% | 75% | A replacement simulator reopened the recovered note and photo after restart. Tests verified that repeating a restore preserves local edits and a pending upload remains visible until confirmed. An iPhone simulator uploaded one encrypted practice entry to hosted Storage. A separate Android emulator recovered and reopened it. Signed-out access and a second signed-in account both received no file. The production entitlement check and private quota reservation function are installed. Concurrent requests respected the storage limit and an identical retry used zero additional bytes. Private snapshot preparation binds each reservation to an enrolled key fingerprint and an encrypted manifest digest. The hosted database now issues and consumes single-use device challenges. The hosted preparation endpoint is active with JWT verification enabled. A signed-out request returned HTTP 401. The manual SQL rehearsal verified a reservation and removed its test rows. The manually enrolled iOS simulator received two confirmations for the same 1,646-byte practice backup. Manual verification confirmed a single 1,646-byte reservation and removed the rehearsal rows. The manually enrolled Pixel 8 emulator also received two confirmations for its 1,646-byte practice backup. Manual Android verification also found one reservation of 1,646 bytes and cleaned up the test records. The private rehearsal bucket and signed file upload function are deployed. The Pixel received two storage confirmations for the same 1,646-byte backup. Step 09 confirmed one object and one quota reservation. The iOS simulator authenticated and reopened the same Pixel record after an operator download. The enrolled iOS simulator downloaded the signed Pixel backup through Journal and reopened the exact source entry. After a second snapshot of the same synthetic record was stored, the simulator independently recovered both versions by ID. Step 12 passed in Supabase. With the ID field empty, the enrolled iOS simulator reopened the newest text backup and subsequently a newer backup containing a generated PNG. The Pixel native reader independently verified the iOS entry and original PNG digest. The enrolled iOS app listed all three hosted versions, recovered the selected older entry and resumed an interrupted upload after restart with the same three versions in history. The Pixel app recovered the latest photo backup and the selected older entry. Step 14 verified three stored files and 5,433 quota bytes after the retry. Step 15 verified download and history denial after device removal and continued access by the other device. Local binary upload and download checks passed for an encrypted 1.92 MB photo archive. The iOS simulator uploaded a 1,925,127-byte archive. Both enrolled simulators downloaded identical ciphertext and listed all four versions. Both apps restored and reopened the larger photo. Android used its previously verified download after the test access window expired. Step 17 verified four files and 1,930,560 reserved bytes. The original iOS simulator reopened its encrypted upload queue after process termination and retried the same large photo with simulated transport. After the hosted retry, Step 17 again verified four files and 1,930,560 reserved bytes. Journal listed the same four versions and downloaded an exact copy of the original encrypted archive. The iOS practice history identified the last backup successfully restored on this device after Journal relaunched. The replacement iPhone simulator and Pixel emulator each downloaded and reopened the same new vault-protected photo backup using one recovery code. The Pixel and the iPhone simulator each restored a saved Session Note and its photo from the other platform into local storage. Both recognized a duplicate and reopened the original photo after restarting Journal. The Pixel also passed with networking disabled. Step 65 verified subscriber quota reporting in hosted Supabase. Account & Data uses this total for active subscribers and offers recovery during eligible ordinary expiry. The live paid-account walkthrough, retention and release recovery drills remain open. |
| 9 | Monthly/annual billing and lifecycle UX | 6% | 98% | Apple/Google catalogs, localized preview, SDK identity, isolated signed webhooks, authoritative reconciliation, forced-RLS server projection, guarded purchase method, and owner-only server-entitlement read are implemented/tested; the Pixel monthly sandbox purchase reached Supabase and activated the sandbox source with the production fixture still closed. Step 38 verified six active renewals followed by cancellation and expiration. The sandbox source ended inactive and the QA production fixture stayed closed. The iPhone Duo monthly Apple sandbox checkout completed with an active RevenueCat entitlement for the QA account. Step 39 confirmed that Supabase reconciled the initial Apple purchase to the sandbox account while its production entitlement stayed expired. Step 39 confirmed Apple renewals, a billing issue, renewed access, cancellation with access still active and final expiration with access inactive. The expired-account restore on the Duo agreed with Supabase. After sandbox resubscription the Duo also restored active access for the same account. The Pixel also restored the same account’s active monthly subscription after a no-charge Play resubscription. The Duo restored the annual sandbox plan and Step 39 verified the active annual event with production access closed. The Pixel restored the annual sandbox plan after a second no-charge checkout. Step 38 verified the active annual initial purchase and a closed production fixture. The regular Account & Data checkout and restore controls are wired for the two verified QA accounts in opted-in store builds. Monthly checkout and restore passed on the iPhone Duo and Pixel emulator through the internal store builds. Steps 39 and 38 confirmed both new monthly purchases and closed production access for both QA accounts. Step 42 repaired one stale sandbox record. Steps 44–45 verified automatic dispatch and completion for both testers, with two matches and zero failures. Step 48 verified the production lookup with zero source accounts. Step 49 enabled the daily read-only comparison with RevenueCat. Step 50 confirmed the first daily scan completed with zero accounts and zero failures. Step 51 passed the verified grant repair rehearsal. Step 52 verified the on-demand repair lookup with zero production accounts. The deployed worker supports explicit repair after an independent RevenueCat check. Step 53 passed in hosted Supabase. The deployed first-purchase restore worker rejected a signed-out request and recognized the closed Pixel fixture. The opt-in app restore flow passed local tests. Recovery for a real paid account with both records missing remains unverified |
| 10 | Security review, disaster recovery, staged release | 6% | 0% | Launch evidence and recovery drill remain |
| 11 | Future siFia read-only extension display | Excluded | 0% | Planned after the core launch |

## Required handoff after every increment

At each completion, report the delivered changes, verification and limitations,
phase/weighted progress, Git/GitHub checkpoint state, and **what the user must do
before the next step**. If nothing is required, say so explicitly. Identify which
work can continue independently, rather than treating an operational prerequisite
as a blocker for all development. Record required actions here as they change.

Current handoff:

| Next work | User action | Dependency / owner |
| --- | --- | --- |
| Weekly local backup reminder | No action needed now. | In More → Account & Data, users can opt into a reminder on Today. The first reminder appears seven days after opt-in. Each successful local export restarts the week. On November 30 the iOS 26.3 simulator passed the Release preview walkthrough. Today stayed clear immediately after opt-in. With the test preference dated eight days earlier, relaunch showed the reminder and tapping it scrolled to the visible Save and Restore controls. Turning the switch off removed the reminder. The Android Play Release preview built successfully and its bundled reminder and preview flag were verified. On the Pixel 8 emulator the debug build also passed opt-in, overdue reminder after cold start, and navigation to both backup controls. Canceling in Android Files kept the reminder due and the last-export date empty. Turning the switch off and reopening Journal cleared the reminder from Today. Google Play listed Android 1.0.3 (8) as available to the three internal testers on November 30. The signed iPhone 1.0.0 (10) archive includes the reminder and local backup preview, built with the iOS 27.1 SDK for the Duo. The dedicated Pixel updated from version code 7 to 8 through Google Play (installer com.android.vending). Account & Data showed Save encrypted backup, Restore from backup and the weekly reminder switch. The switch started off, stayed on across a cold launch after opt-in, and returned to off after opt-out. On the physical iPhone Duo running TestFlight build 10, the tester enabled the reminder, reopened Journal, and confirmed the switch was still on. The tester saw no reminder on Today immediately after opting in, as expected. Display after seven elapsed days on a store build is still pending. |
| Local backup date (Phase 5) | Complete on both internal store builds. | Account & Data shows when this device last saved a local backup, starting with the first successful export on the updated build. Canceling preserves the previous date. The backup screen suite passed all 58 tests. On November 30, Google Play internal build 8 saved a new 3,053-byte encrypted QA backup in Android Downloads. Account & Data showed the export time as 6:37:45 PM and displayed the same timestamp after a cold launch. On the physical iPhone Duo running TestFlight build 10, the tester saved an encrypted backup to Files, reopened Journal and confirmed that “Last local export from this device” showed today’s date in Account & Data. |
| Subscriber backup history | Step 58 passed in hosted Supabase. | The deployed endpoint denied signed-out access. The iOS and Android release-mode native modules compiled, and the app tests passed. A local screen test with two simulated backups verified that selecting the older one previews and restores that version as a separate note. On November 30 the subscriber handlers also listed two equally sized encrypted revisions using simulated Auth, database and storage. The older selection reopened with its original text and all 1,921,848 PNG bytes in the native archive reader. Returning the newer file for the older selection failed the digest check. Local screen tests also verified that an open history shows a newly confirmed upload automatically and that an older preview still restores its selected version after the list refreshes. Listing a populated subscriber history on an enrolled phone against the hosted subscriber endpoints remains to be verified. |
| Subscriber first-phone setup | Step 59 passed in hosted Supabase. | The deployed registration endpoint denied a signed-out request. The mobile setup generates a recovery code and checks it before confirming enrollment. Offline retry, existing-key checks and native signature verification passed locally. A positive end-to-end registration on an eligible subscriber build remains open. |
| Pending subscriber Session Notes (Phase 8) | In-place iPhone simulator and Pixel emulator updates passed. Store-distributed update verification remains open. | Journal sends queued versions oldest first and removes each after matching the server confirmation. On December 8, both platforms ran the earlier single-item queue, saved two synthetic payloads under separate account scopes with the same snapshot ID, and installed the current queue over that installation. The migrated payloads matched byte for byte. After a cold restart, the older version was first and removing one account’s versions preserved the other account’s queued backup. Both checks exercised the native encrypted database and device key. The Android check used two locally signed ARM64 APKs with the same version code on Android 15. Automated tests cover network upload and acknowledgment. |
| Cloud backup size limit | Verified locally on November 30. | Journal checks the measured size of the encrypted Session Note before queueing it. At exactly 2 MiB the upload proceeds. Above that limit Journal offers the local export path when available, and the user can select a smaller note. |
| Subscriber cloud storage | [Step 61](manual-sql/journal-cloud-upload/61-create-subscriber-backup-bucket.sql) verified the private bucket and its 2 MiB per-file limit. [Step 62](manual-sql/journal-cloud-upload/62-reserve-subscriber-backup.sql) returned `subscriber_backup_reservation_ready: true`. [Step 63](manual-sql/journal-cloud-upload/63-confirm-subscriber-backup.sql) returned `subscriber_backup_confirmation_ready: true`. The deployed upload service rejected a signed-out request with HTTP 401. | [Step 64](manual-sql/journal-cloud-upload/64-authorize-subscriber-backup-download.sql) returned `subscriber_backup_download_ready: true`. The deployed download service rejected a signed-out request with HTTP 401. The mobile preview opens the selected encrypted snapshot using the recovery code on the enrolled phone. The subscriber upload screen now lets the owner choose one saved local Session Note and its photos. The phone retains the encrypted snapshot for retry until the server confirms its ID and byte count. The iOS Simulator Release build, Android Play Release Kotlin compilation and 66 focused app tests passed. The subscriber preview now shows the Session Note title and date and offers to restore a separate local copy with its photos. A retry recognizes the same copy. The app tests cover edited and deleted originals, an edited recovered copy, and a session change before the local note write. The subscriber handlers transferred a 1,925,127-byte encrypted test archive with simulated services. The native reader recovered the entry and all 1,921,848 PNG bytes. The iOS simulator also passed the native vault recovery and offline photo check. An enrolled subscriber phone retries a previously requested, encrypted backup on reopen, foreground return or reconnect. With simulated transport, a failed upload resumed with identical bytes and a later reconnect sent no duplicate. The outstanding device check is to upload, find, and restore a Session Note through the hosted subscriber endpoints on an enrolled phone with verified subscriber access. |
| Recovery email reminders | During final testing, send one QA reminder from the deployed worker and confirm receipt in the designated inbox before enabling customer reminders. | Steps 67–69 passed in hosted Supabase. The private queue deduplicates by recovery deadline, and the server rechecks eligibility when it claims a reminder. The sender and paused schedule are prepared locally. Both required hosted email settings are present. Worker deployment and inbox delivery remain pending. |
| Subscriber screens | No manual step for the app changes. | Account & Data and Journal Cloud refresh the signed-in account’s server-verified backup access when opened and when the user returns from another app. A local test verifies that an active screen stays visible while the request is pending and switches to recovery when the server reports expiry. Subscribers see backup management, expired subscribers within recovery see restore history, and an unavailable check offers a retry. Store test accounts keep their sandbox checkout. Step 65 passed in hosted Supabase. Account & Data and Journal Cloud show the server storage total on return and refresh it after a confirmed upload. A local screen test with simulated services backed up a Session Note, observed the total increase, previewed one entry and one photo, and restored a separate copy. Step 66 passed in hosted Supabase. The recovery screen uses the verified cutoff in the subscriber’s local time, with the 90-day explanation as its fallback. During the final seven days, Today shows the verified deadline and links to backup history. The reminder rechecks on foreground and focus. Local tests cover renewal, account switching, offline checks and the cutoff. Email delivery and a hosted walkthrough on a normal paid account remain pending. |
| First-phone verified backup history | [Step 30](manual-sql/journal-cloud-upload/30-list-verified-first-phone-backups.sql) passed. No operator action is pending for this check. | The signed-in iOS simulator selected the older of two confirmed backups from the hosted history and reopened its entry and photo. The practice screen now offers selection by date and restore using the saved recovery code. The Pixel emulator also registered its own vault, uploaded two backups and restored the older entry and photo. |
| First-phone interrupted backup | Step 32 passed. | The Pixel retried an interrupted upload and restored the entry and linked photo. History grew from two backups to three across the upload and retry. |
| Recovery after a subscription expires | Steps 33–37 passed. The operator closed the Pixel rehearsal window after the device test. | The database verified the 90-day cutoff. Step 35 verified access to existing backup history and file metadata from the trusted first phone after expiry, denied a revoked phone, and denied new upload reservations. During the simulated recovery window, the trusted Pixel listed three hosted backups and reopened an older entry with its linked photo. After cleanup, the same Pixel received HTTP 403 for both the upload and restore challenges before it could request a file. A real store expiry and recovery through the customer screens still need testing. |
| Remaining recurrence, lifecycle, and structured field contracts | None | Implementation can continue locally |
| Profile bootstrap security increment | None | Guarded deploy, metadata verification, A/B app smoke test, Auth-user deletion, and synthetic-profile cleanup all passed; this narrow increment is complete |
| Seeker subscription bootstrap guarded deployment | None | Guarded deployment, metadata verification, iOS A/B smoke test, exact-row verification, Auth-user deletion, and cleanup all passed; this narrow increment is complete |
| Journal Cloud entitlement preflight | None; the manual metadata preflight passed and is recorded in `01-preflight-reviewed.md` | Intended relation/type names are unused, Auth ownership is UUID, required roles/extensions exist, and legacy siFia billing objects remain isolated |
| Journal Cloud billing foundation | None for the current code increment; do not enable ordinary-user checkout yet | Both stores, signed production/sandbox webhooks, authoritative reconciliation, and server entitlement projection are verified. Guarded purchase code and owner-only reads are present, and internal checkout and restore passed on both stores. Public checkout still awaits the release gates, including production billing recovery |
| Encrypted local storage spike | None for monitoring and remaining audit triage; approve before any replacement native database dependency is installed. Never share a key or journal content | OP-SQLite/SQLCipher and device-only Keychain/Keystore handling remain isolated to a synthetic database. Both platforms passed activation, rollback, reopen, wrong-key, disk-full, forced-interruption, and raw-file checks. The tested dependency gate rejects the current OpenSSL graph. Exact `uuid`/Expensify patches reduced the production audit from 21 to 18 findings without an automatic audit rewrite. Expo SQLite would add Expo Modules to this bare React Native app, so the preferred next path is an eligible OP-SQLite graph; migration remains gated |
| Local recovery inventory correction | None | The read-only inventory and V1 validation contract now preserve unfinished authored drafts, Gospel data, and meaningful preferences while excluding credentials, device secrets, analytics/outbox state, offline operations, and caches; 9 focused tests pass and no export file or restore write is enabled |
| Authenticated encrypted archive transport and media | None | Synthetic native transport and JPEG/M4A packaging pass on iOS and Android with strict size limits, durable atomic publication, signature/MIME validation, hash/owner/path/AAD binding, chunk/final-marker enforcement, and no plaintext/customer-data API. Export/restore remains disabled; rollback-safe restore work can continue locally without SQL |
| Transactional restore executor | None | The storage-agnostic executor passes exact replacement, rollback, interrupted-recovery, namespace, policy, and retained-evidence tests under a required shared mutation lease. It is not connected to AsyncStorage or customer data; the text and photo fixtures passed on fresh app data, and production adapter and startup recovery review remain |
| siFia generation/onboarding hardening | None; do not prepare or apply further production changes in this track without separate approval | Read-only evidence is retained, but a generation ledger is not a Journal Cloud launch prerequisite |
| Follow-up deployed security verification | SQL checks will be handed to you for manual execution | Deletion source retrieval and Data API/configuration checks remain; do not infer them from metadata flags alone |
| Broader backend/schema changes | None yet | The guarded live exception applies only to the narrow profile helper. Entitlements, deletion, receipt binding, shared sync, storage, and billing still require isolated rehearsal/staged rollout before launch |

Existing siFia onboarding type errors and Journal peer-dependency/CI cleanup are
engineering release gates for us to address before launch, not instructions for
the user to change authentication or weaken database policies.

## Phase-by-phase execution

### Phase 0 — Inventory and representative fixtures

1. Trace every siFia Moments source and Journal creation/edit/delete surface to its persistence owner, variants, identifiers, timestamps, links, and attachment fields.
2. Inspect the deployed schema, grants, RLS, functions, triggers, storage policies, OAuth configuration, and app identifiers through authorized read-only access. Repository code cannot establish deployed security.
3. Build synthetic fixtures covering legacy variants, empty/large bodies, repeat entries, deleted records, prayer answer history, time zones, DST, recurrence, and rich blocks. Inventory settings and authored drafts separately from disposable caches.

Exit gate: every supported variant has a documented field mapping and fixture; unknown types have a safe fallback. Missing production access is recorded as a dependency, not inferred away.

### Phase 1 — Shared contracts and product boundaries

1. Publish one versioned internal contract dependency consumed by both apps: IDs, origin/provenance, supported operations, schema versions, revisions, tombstones, references, and extension ownership.
2. Define each shared field and its editing behavior. Keep Journal extensions independently identified and independently versioned. Preserve unsupported/unknown fields without interpreting them. Review answers and routine state receive their own backup coverage while canonical references stay references.
3. Encode local-only, connected/free-sync, and subscribed modes; explicit account-combine consent; read-only saved artifacts; future extension display; sign-out/deletion scopes; and retention/expiry states.

Exit gate: both apps pass round-trip fixture tests; editing a shared note in either app preserves its structured Journal blocks. Exact pricing, quotas, and retention policy values are documented before related features launch.

### Phase 2 — Backend authorization and compatibility

Immediate prerequisite from the 2026-11-04 deployed audit: secure only the
existing boundaries that Journal directly depends on—shared account ownership,
compatible-record access, receipt/deletion authorization, and revision/change
enforcement. Journal Cloud uses the dedicated server-owned boundary in
[Journal Cloud entitlement and free-sync boundary](journal-cloud-entitlement-boundary.md),
not siFia AI counters or current tiers. Other discovered siFia generation,
onboarding, queue, and FaithPoints findings remain a separate security backlog
and must not expand the Journal launch path without a direct dependency.

1. Add owner-scoped schema changes using an expand-and-contract migration. Keep current siFia shared tables authoritative initially; do not create a second canonical copy of every legacy record. Add stable mapping IDs where needed, revisions, a resumable change feed, idempotency keys, and a merge ledger.
2. Enforce ownership, field allowlists, version checks, deletion rules, free-sync fair-use limits, and the dedicated Journal Cloud entitlement on the server. Audit only the table/storage/RPC surface used by Journal and shared sync for this launch slice. Keep service-role credentials on trusted servers. Validate input sizes and rate-limit abuse.
3. Capture writes/deletes from older siFia clients using audited database triggers or a controlled compatibility path. Update siFia writers for conditional edits; gate Journal two-way launch on a safe supported version. Resolve unsafe deletion code that currently accepts a body-supplied user ID before using admin privileges; deployed exposure still needs verification.

Exit gate: account A cannot read/write account B's rows or files; clients cannot set their own entitlement; stale writes cannot silently overwrite newer text; rollback and old-client behavior pass in staging.

### Phase 3 — Reliable local persistence

Detailed design: [Journal Cloud encrypted storage and recovery plan](journal-cloud-encrypted-storage-and-recovery-plan.md).

1. Select and validate an encrypted transactional database for React Native on both platforms; migrate canonical AsyncStorage records through a restartable, count-verified process with a rollback snapshot.
2. Introduce separate guest and account namespaces, a durable outbox saved in the same transaction as each edit, cryptographically generated IDs, explicit indexes, and migration versions. Scope caches, queries, media, and background jobs to the same namespace.
3. Store secrets through iOS Keychain / Android Keystore-backed facilities. Lock keys on sign-out and ensure pending uploads cannot run under a different account. Explain local-only data before destructive cache removal. Review OS backup exclusions and reinstall behavior on real devices.

Exit gate: app termination during save/migration, disk-full failure, account switching, logout/login, and OS restart cause no cross-account disclosure or loss of acknowledged local edits.

### Phase 4 — Extensions and durable media

1. Copy chosen media bytes out of temporary picker locations into managed app storage; encrypt them, record type/size/integrity metadata, and atomically link assets to stable block and parent IDs.
2. Extract Journal blocks into extensions without dropping existing writing. Define safe text projections and shared-field edits. Use two-stage attachment commits and recoverable cleanup so failed uploads cannot create broken references or delete live files.
3. Handle permission denial, missing legacy URIs, storage limits, very large attachments, and interrupted copies. Offer recovery/reselection for already-missing media rather than claiming those bytes are protected.

Exit gate: a Heart Journal with text, note blocks, photos, and voice survives edits, restart, export, and restore; siFia base edits preserve every extension.

### Phase 5 — Free encrypted export and restore

1. Build a versioned portable archive containing canonical records, Journal-only records, review answers/references, routine state, authored drafts, relevant settings, tombstones, and actual media bytes. Take a consistent snapshot. Exclude auth tokens, private device keys, and recreatable caches.
2. Use a vetted authenticated-encryption library and a suitable password/recovery-key scheme with explicit recovery instructions. Validate schema, integrity, resource limits, and archive paths before any restore writes; checksums alone do not authenticate a backup.
3. Save through the system file picker/share flow outside the app container. Mark success only after a successful file-write/hand-off, and explain that the user must retain that file. Provide restore preview, staged import, account-remapping confirmation, conflict handling, and rollback. Never start cloud sync from restored outbox data without reconciliation.
4. Treat calendar event IDs, notification IDs, and similar installation-owned links as device state. Never reuse another device/app's OS identifiers from a restored snapshot or legacy cloud row. Calendar reconnection and alarm scheduling require current permissions and explicit user opt-in; restore must not silently enable calendar writes or duplicate events.

Exit gate: restore onto a clean iOS and Android installation succeeds with media and references intact. Wrong password, corruption, unsafe archive paths, interrupted restore, newer schema, and disk-full tests leave existing data intact. No purchase or account is required.

### Phase 6 — Identity, connection, and key enrollment

1. Offer Continue without account, Sign in/Create account, and Connect existing account inside Journal. Verify Apple/Google configurations resolve the intended existing identity; do not deduplicate accounts solely by matching email. Authentication and consent to combine guest data are separate events.
2. Give Journal distinct app links and callback schemes, app-scoped push-token registration, and secure per-app sessions. Start with normal sign-in. Add convenient cross-app SSO only through an expiring, single-use, installation-bound authorization flow with validated callback/PKCE/state; never deep-link raw access/refresh tokens.
3. For encrypted cloud access, enroll each installation using a trusted-device or user-held recovery mechanism. Password reset or a restored store purchase must not silently grant decryption access. Add recovery-key confirmation and tested recovery before users depend on cloud.

Exit gate: either app works without the other installed; the same account resolves correctly; unexpected account switching cannot claim the guest journal or another account's keys.

### Phase 7 — Initial merge and free shared sync

1. Preview the guest/account combination: local compatible records to upload, remote records to download, Journal-only records to retain locally, and uncertain duplicates/conflicts requiring review. Take a recoverable local snapshot and confirm account ownership before committing.
2. Match stable IDs and source mappings first. Similar text/date fingerprints identify candidates only; two identical-looking prayers may be distinct. Never auto-delete uncertain matches. Preserve an alias map for any changed IDs so extensions, reviews, and routines keep their references. A batch ledger makes interruption/retry safe.
3. Implement bounded paging, transactional server mutations, outbox acknowledgments, ordered cursor catch-up, retry/backoff, and deletion tombstones. Realtime is a wake-up hint rather than the only source of changes. Retain conflicting authored versions instead of using silent last-write-wins. A stale device must resnapshot safely after tombstone/cursor expiry.

Exit gate: 300 guest records including 80 Heart Journals combine correctly with an existing account, with and without attachments and with no cloud subscription. Repeating or interrupting the merge creates no additional records. Test concurrent edits, delete-versus-edit, poor network, large histories, and both app versions on both OSes.

### Phase 8 — Encrypted Journal Cloud and recovery history

The internal Journal Cloud screen now lets a tester select a saved local Session Note for an on-device vault check. The host test recovered an identical photo after removing the original test file and rejected a truncated backup. The shared practice account can now select one saved Session Note, upload its encrypted archive through the signed upload queue, and preview a specific downloaded version. The receiving screen checks the account, snapshot ID and photo integrity before showing the title, date and photo count.

On November 29 the iOS simulator and Pixel emulator exchanged synthetic encrypted note archives in both directions. Each native reader reproduced the sending side's manifest and photo bytes. The host check recovered a 1.9 MB PNG after removing its source. A separate freshly generated vault and recovery code failed to decrypt that archive, and the original test credentials subsequently recovered it intact.

Step 54 found three enrolled devices, five confirmed uploads and 164,451 quota bytes available for the shared practice account. Its access window was closed. The operator no longer has its recovery code. Preserve this vault and its five uploads. Steps 55 and 56 passed for a separate QA vault. The first iOS test device uploaded a saved Session Note with one photo and approved the Pixel. The Pixel located the exact backup in hosted history and verified its note title, date and embedded photo using the new vault’s recovery code. The Pixel then added it to local Journal storage, repeated the restore without duplicating the entry, and verified the photo byte for byte after restarting Journal with networking disabled. In the reverse direction, the Pixel uploaded a different note and photo. The iOS simulator added the note, recognized it on retry, and reopened the exact photo from local storage after restart. The single-note comparison checks conflicting IDs and storage locations without opening unrelated photos, including older unsupported attachments. This exercise covered the internal QA flow for one Session Note per snapshot.

On November 29 both practice devices retried an encrypted upload after the server accepted it and the client lost the confirmation. The Pixel resumed on a cold start. The iOS simulator resumed after switching to Settings and back. Each local queue cleared automatically, and the hosted history retained two entries with exactly one copy of the retried snapshot. This covers previously queued backups for the paired QA account. Automatic capture of new edits for subscribers is still pending.

The first automatic backup rehearsal tracked one local Session Note. Both simulators retained the queued edit after Journal closed and reopened. Tests cover a failed local save, a newer edit during upload, signing out and turning tracking off. On November 29 both simulators enabled automatic backup for one selected test note. Each reopened Journal with an edit pending, retrieved its installation-specific credential from protected storage, uploaded exactly one new version to hosted history and cleared its queue. Each receiving device then downloaded and decrypted the other device’s version and matched the note ID, title and edited text. A subsequent foreground save signal on each platform also uploaded one new version while Journal stayed open. All 51 focused tests passed, including a second edit arriving during upload and withdrawal of earlier authorization. The original recovery code is entered once to enable the feature on each sending device. Automatic backup for a subscriber’s full journal and OS background scheduling remain open.

The paired practice account now supports several selected Session Notes on one device. Each note has its own backup permission and pending edit. Both prior versions of the on-device edit queue have migration coverage. In the hosted iPhone-to-Pixel rehearsal, the iPhone saved edits to three synthetic notes and disabled automatic backup for one before the upload. The server listed exactly two new backups. The Pixel downloaded both, decrypted them, and matched each note ID and its edited text. The reverse rehearsal also passed. The Pixel uploaded two selected edits, and the iPhone verified both after the third note was removed from automatic backup on the Pixel. All 55 focused tests passed. Subscriber-wide automatic backup and operating-system background scheduling are still pending.

On November 29 the paired QA account enabled automatic backup for future Session Notes once per device. A first save through the app's storage and save-event path produced an encrypted hosted backup. The receiving simulator restored the note and verified the attached PNG byte for byte. This passed from iOS to Android and from Android to iOS. The checks exercised the running apps programmatically. In an additional run, the Pixel also requested backup history during the upload. Exactly one new backup appeared, and iOS restored the matching note and photo. All 67 focused tests passed. Queue regression tests cover incomplete local saves, repeated opt-in, revoking pending automatic uploads and preserving individually selected notes. Subscriber rollout and background scheduling are still pending.

On November 29 the Pixel emulator saved two new synthetic Session Notes with photos in separate offline rehearsals. Airplane mode was on, Wi-Fi was off, the hosted history request failed on the Pixel, and the online iOS simulator confirmed the hosted list had not changed. For the first note Journal was force-stopped offline and reopened after reconnection. For the second, Journal stayed open and retried automatically when internet connectivity returned. Each rehearsal added exactly one hosted backup, cleared the pending note on the sender, and restored the expected note, caption and exact photo bytes on iOS. These checks exercised the signed-in Android practice build.

In the reverse rehearsal on November 29, the iOS simulator saved two synthetic Session Notes with photos while its app-level test transport rejected requests to Supabase. The online Pixel confirmed the hosted list had not changed after each save. One upload resumed after terminating and reopening the iOS app. The other resumed while the app stayed open, after restoring its transport and emitting a simulated connectivity event. Each run produced one new hosted backup, cleared the sender’s queue and restored the expected note and exact photo bytes on the Pixel. This covers app behavior during a simulated service outage. A physical iPhone radio transition and uploads while the app is suspended remain unverified.

The Pixel then edited the title of the second restored note. It could still open the original version from the cloud. Trying to add that version back detected the conflict and preserved the complete newer local record and its photo. These checks used the paired practice account.

On November 29 both the Pixel emulator and the iPhone simulator restored the same hosted Session Note version as a separate note. A retry left one recovered copy on each device. Both photo files matched the archived digest and each original record retained its previous content, including the Pixel’s newer title. The QA checks called the app’s restore service. Automated storage tests also covered a deleted original and a later edit to the recovered copy. The “Restore as a separate note” action is available in the paired practice screen. Customer-facing version history and recovery for other entry types remain open.

Journal Cloud now includes a dated Session Note backup history for the paired development accounts. A tester can preview the note title, date and photo count before adding a missing note or restoring a separate copy. Leaving the selection clears the recovery code. On the Pixel emulator, a tester opened Account & Data → Journal Cloud, selected an older hosted backup, decrypted its preview and received confirmation for the recovered copy. The paired iPhone simulator listed ten dated versions through the same screen. It decrypted the selected older note, showed one linked photo in the preview, and confirmed that Restore as a separate note added the recovered copy to the journal. Focused tests cover retry, conflict handling, duplicate taps and sign-out. Subscriber access and recovery of other entry types are pending. Step 57 prepares the signed-in account’s production billing status for backup recovery. Restore purchases distinguishes an active subscription, ordinary-expiry recovery, and inactive access. The app tests passed locally. The operator verified Step 57 in Supabase. Step 58 passed in hosted Supabase. The Journal Cloud screen can request the ten newest confirmed backups with a device signature. An enrolled subscriber phone with saved backups is still needed for the end-to-end check. The new endpoint selects metadata from the private subscriber bucket `journal-cloud-backups`. The subscriber download handler is deployed. Opening a real subscriber backup in the released mobile UI remains unverified.

Detailed design: [Journal Cloud encrypted storage and recovery plan](journal-cloud-encrypted-storage-and-recovery-plan.md).

1. Create a logically separate private cloud area under the same identity system for encrypted Journal-only records, extensions, media, manifests, and wrapped device keys. Minimize readable metadata. Implement reviewed authenticated encryption and key wrapping using maintained libraries, not custom cryptography.
2. Implement resumable encrypted uploads/downloads, device authorization/revocation, quota accounting, and key recovery. Revocation blocks future access; it cannot erase plaintext already downloaded to a formerly authorized device. Shared base records continue using the free path and must be reconciled rather than duplicated by cloud restore.
3. Keep immutable recovery snapshots/versions with a declared trash and retention policy. Sync alone is not backup because it can propagate deletions. Record separately: local saved state, shared-sync state, encrypted-cloud upload state, and last verified recoverable snapshot. Schedule background work within OS limits and catch up on foreground; do not promise continuous background execution.

Exit gate: a new device recovers writing and media with the account plus a valid recovery method; the account password alone is insufficient. Version recovery survives accidental deletion. Partial uploads are never reported as a completed backup.

### Phase 9 — Subscriptions, costs, and backup UX

1. Offer one `journal_cloud` entitlement with monthly and annual products and the same feature/storage allowance. Use Apple IAP and Google Play Billing as the baseline mobile checkout. The [billing lifecycle and test matrix](journal-cloud-billing-lifecycle-and-test-matrix.md) recommends RevenueCat for the first release with a dedicated Supabase entitlement mirror. Journal is now on React Native 0.88.1 and the exact RevenueCat React Native SDK/UI packages at 11.0.2 compile on both platforms. The client remains safely disabled until each platform's public SDK key is supplied; no purchase UI or live catalog is enabled by this foundation.
2. Authenticate webhook ingestion, reject duplicate/replayed events, reconcile out-of-order changes against authoritative status, and enforce uploads server-side. Test pending purchases, renewal, grace, billing failure, refund/revocation, purchase restore, account switching, and cross-platform access. Avoid a second subscription when the account already has the entitlement. Subscription management remains with its purchase store.
3. Set price and allowance from measured storage, transfer, retained versions, processing, billing fees, and support costs. Publish upload limits and fair-use rules for free shared sync too; a text-only history is not costless. Do not promise unlimited storage.
4. Show backup coverage in Profile: free shared records versus local-only Journal items versus cloud-protected items. Offer reminders with Back up now and Get Journal Cloud as separate choices. Track export and cloud timestamps independently; never show a green global backed-up badge while attachments are unprotected. Explain uninstall risk during onboarding/settings/export; an app cannot reliably intercept its own uninstall.

Exit gate: both stores' sandbox purchase/lifecycle tests pass. Free export and local editing remain usable after expiry. Before sale, publish exact storage allowance, retained-version policy, and post-expiry retrieval/retention terms; the approved recovery window for ordinary subscription expiry is 90 days from the verified end of service. Show the exact deadline and remind users before it. Cancellation at renewal and immediate entitlement revocation are handled distinctly. No automatic immediate purge at cancellation.

### Phase 10 — Operational recovery and controlled launch

1. Back up database, encrypted object bytes, manifests, wrapped-key metadata, and infrastructure/configuration with independent/versioned copies and tightly scoped operator credentials. A database backup does not contain Supabase Storage object bytes. Keep deletion evidence so a disaster restore does not resurrect intentionally erased accounts.
2. Define and prove recovery objectives in an isolated restore: proposed launch targets are database RPO at most 15 minutes, encrypted media RPO at most 24 hours, and end-to-end service RTO at most 24 hours. These are engineering targets, not current guarantees. A stricter media target requires more frequent replication. Keep client-only edits outside server RPO claims. Run an initial complete drill and repeat at least quarterly, plus after material storage/key changes.
3. Review against applicable OWASP MASVS controls; test authorization, leaked logs, key recovery, dependency risks, signed media access, and malicious/oversized backups. Require an independent security assessment before marketing the vault as end-to-end encrypted. Operator recovery must work on ciphertext without a global user-content decryption key; legacy shared siFia content remains readable to authorized backend operators.
4. Implement distinct actions: sign out of this app; remove this device's cache; delete Journal Cloud data; delete a shared entry across connected apps; delete the ecosystem account. Each shows its actual scope. Account deletion must also explain subscription cancellation through the purchase store; deleting app/backend records does not by itself cancel store billing.
5. Roll out behind per-account/type flags: staff staging → private iOS/Android beta → small production cohort → wider rollout. Monitor redacted failure rates, sync lag, unresolved conflicts, backup integrity, restore success, storage cost, and crash rates. Stop rollout for unexplained record loss/duplication or cross-account exposure. A kill switch stops remote writes while retaining local work and outboxes.

Exit gate: recorded restore drill, published retention/recovery limitations, independent security findings resolved or explicitly accepted, full release matrix passed, and a rehearsed rollback. This evidence is what supports an industry-grade claim.

### Phase 11 — Future read-only display in siFia

1. Add renderers for supported extension versions and safe placeholders/Open in Journal for unknown ones.
2. Reuse device enrollment and authorized cloud access. Without uploaded extension bytes, siFia opens Journal instead of trying to reach into its sandbox. Expired subscriptions follow the disclosed retrieval window.
3. Permit reading only in siFia's product flow; add/edit/remove extension controls remain in Journal. Enforce any required stronger app-specific mutation restriction at the authorization boundary rather than trusting a client-supplied app label.

Exit gate: siFia can display an authorized photo/note block without changing its extension; editing supported base text preserves the extension and unknown versions.

## Release evidence matrix

| Scenario | Required result |
| --- | --- |
| Journal guest, siFia absent | Offline save and encrypted export/restore work without account or subscription |
| siFia user, Journal left disconnected | No automatic download, guest upload, or identity sharing |
| Journal-only subscriber | Account creation, billing, cloud recovery work without installing siFia |
| Combine 300 entries / 80 Heart Journals | Only compatible bases enter free shared sync; all extensions keep their parent links |
| Heart Journal with private photo and structured block | Text syncs as explicitly defined; unsupported content stays intact and clearly marked local/cloud |
| Two devices edit one body offline | Recoverable conflict; no silent loss |
| Retry, app crash, or connection loss mid-merge | Resume safely; no duplicate acknowledged mutation |
| Change from account A to B | No cached A content, keys, outbox work, or purchase state leaks into B |
| Delete versus stale offline edit | Recoverable conflict/tombstone handling; no silent resurrection |
| Cloud expires, is refunded, or payment fails | Correct entitlement policy; local work/export and free shared sync remain available |
| Reinstall / new iOS or Android device | Local-only loss disclosed; export or cloud recovery proven; same sign-in alone cannot unlock encrypted vault |
| Backend/object disaster | Measured restore meets declared objectives for rows, objects, and wrapped-key metadata together |

## Verified baseline and immediate next step

Baseline: on 2026-11-03, TypeScript checking passed and the three focused capability/backup test suites passed (14 tests).

First implementation increment, 2026-11-03:

| Implemented artifact | Evidence / limit |
| --- | --- |
| Capability contract v2 and persistence policy | Guest mode, deliberate shared-sync connection, Journal-only cloud accounts, subscription expiry, review/routine coverage, and planned read-only extension permissions tested; policy helper does not authorize server access |
| `sharedJournalMergePreview.ts` | 300 authored records / 80 Heart Journals scenario; account mismatches, incomplete snapshots, conflicts, duplicates, mapped IDs, tombstones, and unknown types covered; no storage/network writes or UI integration |
| `sifiaReflectionBundleCompatibility.ts` | Object/string legacy containers preserve row and child IDs; invalid siblings, duplicate IDs, invalid dates, and mixed ownership return review-required with no partial output; read-only, not migration |
| `scripts/audit-shared-journal-schema.sql` | Single-query metadata report for tables, columns, RLS/policies, grants, constraints, indexes, trigger wiring, RPC execution grants, storage bucket configuration, and extensions; no authored rows or media bytes queried |

Validation: **7 suites / 70 tests passed**, `npx tsc --noEmit` passed, and ESLint passed for the new/changed contract, planner, adapter, and associated tests/fixture. These are code-level checks, not a working encrypted file backup, a deployed authorization audit, or iOS/Android end-to-end sync.

Reference commit: [`8b11f096`](https://github.com/NikkiBatanes/journalbysifia/commit/8b11f096a5b847ed789f482084abd23704e53a78), pushed to GitHub `main` before starting the per-field reflection implementation. This is the requested foundation checkpoint.

Next increment: `sharedReflectionFieldContract.ts` adds explicit base projection, local reflection metadata adaptation into merge preflight, and conditional incoming text-patch preparation. Tests exercise actual synthetic `LocalReflectionEntry` records with photos, private blocks, unknown fields, structured documents, stale revisions, and pending local changes. It remains a pure boundary awaiting the transactional store/sync executor, rather than an active sync path.

Next-increment validation: **8 suites / 131 tests passed**, TypeScript checking passed, and ESLint passed for the new field contract and its tests with zero warnings. Verification includes nested JSON encoding (private structured payloads stay out of the shared text DTO), account/revision checks, protected-field rejection, and retention of unknown local extension data. These changes are included in the second reference checkpoint below.

Following increment: added the daily journal and simple prayer field boundaries, shared validation helpers, composed canonical preflight, and synthetic persisted-shape fixtures. Corrected check-in/weekly Moment classification in contract v3 using the source evidence above. Verification covers nested private JSON, coupled Todo flags, rich prayer lifecycle holds, invalid calendar dates, incomplete snapshots, and cross-account previews. These field boundaries are included in the second reference checkpoint below.

Latest validation: **11 suites / 211 tests passed**, `npx tsc --noEmit` passed, and ESLint passed for all changed/new compatibility files with `--max-warnings=0`. A broader compatibility-folder lint run also found six existing `curly` style warnings in the unchanged `sifiaReadCompatibility.ts`; those are not new failures in this increment. No native-device sync, file export/restore, encryption, or deployed RLS validation is claimed.

Backup-coverage correction: `getJournalPersistencePolicy` now reports `journalCloudBackupEligible` independently from canonical `journalCloudSync` routing. Full-journal encrypted recovery snapshots must also cover locally held Heart Journal bases for subscribed Journal-only accounts that have not enabled free shared sync. This is an eligibility contract, not a scheduler or consent grant; cloud-only live multi-device editing of shared-capable bases still needs an explicit routing decision before Phase 8 launches.

Earlier live audit attempts: `supabase db query --linked` failed before executing its metadata SELECT because the CLI had no access token. Login was completed on 2026-11-04: the CLI reported success and exited with code 0; a separate authenticated read-only project-list request succeeded and confirmed access to the linked project. Three projects are accessible. No credential or verification code is recorded in this plan. The sandboxed authentication request initially failed with a transport error; the network-enabled retry succeeded. Both repository metadata SELECT scripts and supplementary private catalog queries subsequently executed successfully on 2026-11-04. The first audit report records the reviewed bodies, confirmed gaps, and unverified deletion source. Database-query access is now established; client A/B authorization tests and remediation are still outstanding. No further user action is currently required for local fix preparation.

Remaining inventory findings: legacy `reflection_log` is a day container alongside individual `ReflectionApiEntry` rows; mapping requires table/row/child provenance. Modern Journal `metadata.journalBlocks` is separate from the main text, while structured guided content needs an explicit safe projection. Do not classify all JSON/string payloads as free shared text without inspecting their family. The earlier audit found full-entry/raw-error logging in the reflection API; the reflection failure boundary below now removes these diagnostics from both reflection APIs. Other APIs, hooks, server logs, and telemetry still require the Phase 2 privacy audit before new remote paths are enabled.

Second reference checkpoint: [`431aae90`](https://github.com/NikkiBatanes/journalbysifia/commit/431aae903744c30d71a7bfa26e1d6fd4445289f2), pushed to GitHub `main` before the shared package/Time Block work. The subsequent shared package/Time Block work was checkpointed in both repositories as recorded below; unrelated user screen/native edits are preserved.

Package verification at the third checkpoint: both consumers pinned `vendor/sifia-journal-contract-0.1.1.tgz`, SHA-256 `dad04bcc22474cef60978ba6158d2a671b4c6494b8079cc620978d84fd83f5d2`. Journal's existing React 19/masonry-list/Expo peer conflict required `--legacy-peer-deps` during offline install. siFia installed with existing peer warnings. Each lockfile adds only the contract dependency; no other library was upgraded. Whole-app CI dependency cleanup is outside this increment.

Verification of this increment (2026-11-03):

| Check | Result / scope |
| --- | --- |
| Journal focused tests | 13 suites / 250 tests passed, including installed-package delegation, archive integrity, canonical preflight, Time Block zone/DST/relationship checks, and existing backup contracts |
| siFia consumer tests | 1 suite / 4 tests passed against the same installed package |
| TypeScript | Journal full check passed; siFia contract boundary's scoped check passed; existing siFia full-project errors remain as documented below |
| Lint | Changed/new Journal/package TypeScript and siFia consumer files passed with zero warnings; pack script syntax check passed |
| Source/archive reproducibility | `npm run contract:check` passed; both vendored archives are byte-identical and lockfile integrity matches |
| Independent consumer | Clean temporary project completed offline install, offline `npm ci`, and runtime conformance loading using only its copied archive; no sibling checkout required |
| Mobile bundle resolution | Contract-entry Metro bundles succeeded for Journal iOS/Android and siFia iOS/Android. Sandboxed attempts hit a watcher limit; authorized retries outside the sandbox succeeded |

These are focused package/bundle checks, not full app release builds, device-based DST verification, CI certification, encryption validation, or live synchronization tests. No new cross-app network write path was enabled.

siFia full-project type checking reports six existing errors in unchanged `OnboardingSalesOfferScreen.tsx` (lines 493, 504, 561, 2328, 2358, 2401). A compiler run excluding the new contract boundary reproduces those same six errors. The package boundary has an independent scoped type check; this is not a claim that siFia's full build is green.

Next implementation milestone: review the dedicated entitlement/lifecycle
contract, then trace only the receipt/deletion and shared-record authorization
paths Journal directly uses. Do not continue the siFia AI generation-ledger
work as a Journal prerequisite. In parallel, finish recurrence, rich lifecycle,
and structured guided-content mappings and resolve the React Native/billing SDK
compatibility gate. Only after those designs are accepted should we prepare an
additive sync/entitlement schema and transactional account-isolated storage
behind the documented gates. The preview is not wired to storage reads or the
account screen. Build and prove local media/export/restore before enabling
first-time remote merges or charging for Journal Cloud. Remote changes remain
additive and feature-gated; live access and store setup are operational
prerequisites.

Third reference checkpoint, pushed to both GitHub `main` branches on 2026-11-03:

| Repository | Commit | Included work |
| --- | --- | --- |
| Journal by siFia | [`3744a634`](https://github.com/NikkiBatanes/journalbysifia/commit/3744a634) | Shared package 0.1.1, consumer facades, safe one-off Time Block mapping, package/build evidence |
| siFia | [`7d1e01bf`](https://github.com/NikkiBatanes/siFia/commit/7d1e01bf) | Matching immutable package archive and consumer conformance tests |

Continuation after that checkpoint: both reflection APIs use the shared
`PrivateReflectionApiError` from package 0.1.2. All returned failure branches
stop logging raw messages, details, hints, input records, or original causes.
The request wrapper also sanitizes rejected promises and synchronous SDK/query
construction failures. Only fixed action/messages and allowlisted error codes or
numeric statuses reach the logger/tracker. Successful authored data and existing
missing-record/network-search fallback behavior are preserved. Search still has
its legacy empty-results fallback; it must not be used as a complete remote
snapshot for merge/sync.

The 0.1.2 archive has SHA-256
`597a6761564dd9113248d9961ae5290ab58c8797f925eba69ead49b991709d3b`.
Both apps pin identical bytes and lockfile integrity; previous checkpoint
archives remain unchanged. No other dependency version was changed.

Verification of the privacy continuation (2026-11-03):

| Check | Result / limit |
| --- | --- |
| Journal focused tests | 15 suites / 331 tests passed |
| siFia consumer/privacy tests | 2 suites / 71 tests passed |
| Diagnostic coverage | Every reflection API method tested for returned failures, rejected promises, synchronous query-construction failures, and successful calls; private marker absent from logger buffers/tracker errors and context |
| TypeScript | Journal full check passed; siFia full check reports only the same six existing onboarding errors documented above |
| Lint | All changed/new TypeScript files passed with zero warnings in both repositories |
| Package | Standalone build/source-archive check passed; consumer archives are byte-identical and each lockfile integrity test passed |

These are synthetic client-level checks. They do not establish live database
authorization, full native release-build success, or removal of content already
stored in historical logs. No deployed infrastructure was modified.

This continuation is local/uncommitted pending the next requested checkpoint.
It hardens one existing API family and does not establish privacy across all
hooks, other APIs, server logs, or telemetry. Deployed RLS/authorization and full
app release checks remain open; no cross-app write path was enabled. At that increment,
weighted progress remained **11.8% (approximately 12%)** because privacy
groundwork did not complete the backend delivery gate. The deployed audit below
subsequently raises inventory progress only.

## First deployed audit, 2026-11-04

The [read-only security audit](shared-journal-security-audit-2026-11-04.md) and
`scripts/audit-shared-journal-security-surface.sql` are new local artifacts.
Both metadata reports and supplementary catalog queries executed successfully
against the verified shared project. No authored rows were queried and no
application RPC, deployment, or database mutation was run. Private source/metadata
evidence has a hash manifest outside Git.

Confirmed foundations include RLS on the six existing content tables and
`security_invoker=true` on all six public views. Priority gaps are unguarded
privileged RPCs, owner-writable entitlement fields, and deployed receipt identity
binding. Deletion source verification, full client-role tests, private backup
storage, and recovery validation remain open. Preserve those distinctions when
reporting progress; this is a first audit pass, not a security certification.

Verification for this increment consists of successful execution of the read-only
SQL and source/metadata review. No app code changed, so the prior focused test
results are retained rather than represented as newly run tests. Phase 0 is now
80%; weighted implementation is **12.7% (approximately 13%)**. Phase 2 stays at
0% until security/backend deliverables have implementation evidence.

At the audit handoff, no user action was required for local fix preparation and
separate staging was the recommendation. The later guarded-live risk decision
for this one helper is recorded below; it does not change the audit's broader
staging requirement. Existing local code and these audit additions remain
uncommitted; GitHub reference heads remain Journal `3744a634` and siFia `7d1e01bf`.

## Manual security fix preparation, 2026-11-04

The [profile bootstrap package](manual-sql/profile-bootstrap/README.md) prepares
the first narrow AJ-01 fix. It contains a read-only preflight, baseline-guarded
replacement with integrated synthetic assertions/savepoint cleanup, metadata
verification, app smoke checklist, containment, and last-resort rollback. All
SQL remains **draft SQL pending your manual execution**;
none was executed by the agent after your manual-only instruction. Files live
outside automatic migration discovery.

Both apps' `AuthApiService` fallback now requires a verified matching identity,
does not invent a missing email, rejects a mismatched response, and avoids raw
profile/error logging in this helper. The server function remains vulnerable
until the manual SQL is applied and runtime-verified; the client guard cannot
enforce database authorization for other callers.

Source-only AST inventory (`scripts/inventory-journal-security-callers.cjs`)
found one direct profile RPC call per app, two default-seeker calls in siFia,
and 32 direct subscription-write sites in siFia mobile source versus zero in
Journal mobile source. Each repository has 18 additional subscription writes
in Edge Function source copies. Aliases, dynamic SQL, outside workers, and
deployed bundles remain separate review items; source counts are not runtime
authorization evidence. Entitlement replacement must cover existing purchase,
trial, usage, discount, and onboarding flows before permission changes.

Local validation: Journal's three focused suites passed **38 tests**, including
the legacy-auth and Journal subscription-boundary suites; siFia's two auth
suites passed **30 tests**. Changed TypeScript passed lint with zero warnings;
the inventory script syntax check passed. Database SQL and real-session/API
tests have not been run and are not counted as passing checks.

Journal's full TypeScript check passed. siFia's full check still reports only
the same six pre-existing onboarding errors documented above; no new errors
were reported in the changed profile helper or tests.

Backend phase completion remains **0%** and overall delivery remains **12.7%
(approximately 13%)**. This work and earlier continuations remain uncommitted;
no SQL, deployment, or database permission change was made in this increment.

The user subsequently ran [01-preflight.sql](manual-sql/profile-bootstrap/01-preflight.sql)
manually in the existing siFia project and shared the result. The
[review](manual-sql/profile-bootstrap/01-preflight-reviewed.md) accepts the audited
baseline, required columns/RLS, and absence of reported dependency candidates.
Anonymous execute access remains present; the server fix has not been applied.

**Current user dependency for this helper:** review the guarded runbook, then
create two new temporary Auth test users without opening either app. Their exact
UUID/email pairs are entered only in Supabase SQL Editor when running the
guarded script. No identifier, password, or token should be saved in Git or
shared in chat. Broader backend work still requires isolated rehearsal/staged
rollout. Local entitlement preparation can continue independently. Overall
implementation remains approximately 13%.

Budget steering: the user cannot take on paid staging. A local Supabase/Studio
environment remains available for later broader schema work without an
additional Supabase hosting charge. Docker availability was verified, but no
local environment was initialized and no SQL was executed. For this one narrow
existing profile helper, the user chose a guarded live transaction with two
new synthetic Auth identities, automatic database assertions, savepoint cleanup,
post-commit verification, real-app smoke testing, containment, and a last-resort
service rollback. This is a documented risk exception, not a replacement for
staging across the rest of Phase 2.

## Guarded profile deployment preparation, 2026-11-16

The profile package was restructured after the user's decision to avoid a paid
staging project and combine application with database tests. `02-apply.sql` now
requires two new temporary Auth users and validates their exact UUID/email pairs
and absence from `user_profiles` before changing anything. It applies the
owner-bound helper inside a transaction, simulates owner/cross-owner/missing/
anonymous calls, rolls all synthetic profile writes back to a savepoint, checks
the hardened function/grants and absence of fixture rows, then commits. A
post-commit marker prevents a rolled-back execution from being reported as a
pass. Real identifiers are entered only in Supabase SQL Editor, not saved in
Git or shared in chat.

`03-verify.sql` remains the read-only deployed metadata check.
`04-app-smoke-test.md` covers real-session A/B sign-in and account switching.
`05-containment.sql` now refuses to disable an unknown/unpatched function.
`06-restore-audited-baseline.sql` is a deliberately insecure last-resort service
rollback and reopens AJ-01; containment plus a corrected forward patch is
preferred. `07-cleanup-test-profiles.sql` requires Auth-user deletion first and
removes only exact matching synthetic profile rows. The older staging-test file
was removed because its assertions are now integrated into the guarded
transaction.

Official PostgreSQL savepoint documentation confirms that commands after a
savepoint can be discarded while earlier transaction changes remain. Supabase
guidance confirms that definer functions run with owner privileges, require an
explicit owner check, and should have PUBLIC/anonymous execution narrowed. The
files received static review only: the user still owns all SQL execution, and
no database/parser/runtime validation is claimed.

Preparation alone did not complete the backend exit gate. The accepted deploy,
verification, and app evidence recorded below subsequently raise Phase 2 to 5%
and overall implementation to **13.3% (approximately 13%)**.

The user manually ran the guarded `02-apply.sql` on 2026-11-16 and supplied its
expected final JSON: `deployment_committed=true`, synthetic database assertions
passed, and no synthetic profile rows persisted. This confirms the transaction
committed past its post-commit marker. Keep the two temporary Auth users for the
pending real-session A/B smoke test. Independent `03-verify.sql` metadata and
the app smoke test are still required before crediting Phase 2 progress or
declaring this helper closed.

The user subsequently ran `03-verify.sql`. The deployed helper exists under the
expected signature, is owned by `postgres`, remains `SECURITY DEFINER`, has an
empty pinned search path, denies PUBLIC/anonymous execution, allows authenticated
execution, and carries the guarded 2026-11-16 marker. Deployed definition MD5 is
`569bb4004827e98027690d98ea33af59`. At that handoff, the remaining gate was the
real-session A/B app smoke test, so the temporary users were retained.

The user then completed all eight siFia smoke-test steps and the Journal by
siFia account/profile checks successfully. Journal showed the temporary account
name while authenticated and returned to the independent device-local name on
logout, matching the local-only/optional-account model. No authored test content
was created; platform was not reported. This closes the runtime gate for this
narrow helper and raises Phase 2 to 5%. Overall weighted progress is now 13.3%,
still reported as approximately 13%. At that handoff, temporary Auth/profile
cleanup remained and was completed as recorded below.

The user deleted both temporary Auth identities and ran
`07-cleanup-test-profiles.sql`. It reported `auth_users_present=false`, zero
profiles deleted, and cleanup passed. This confirms Auth deletion had already
removed the synthetic profiles and no matching test profile remained. No further
Supabase action is required for this narrow increment.

Fourth reference checkpoint, pushed to both GitHub `main` branches on
2026-11-16:

| Repository | Commit | Included work |
| --- | --- | --- |
| Journal by siFia | `aa47e6b4` | Contract 0.1.2 diagnostics, reflection privacy boundary, deployed audit/runbook, owner-bound profile bootstrap evidence |
| siFia | `6359c919` | Matching contract consumer, reflection privacy guard, profile-bootstrap client guard and tests |

Both branches were verified at 0 ahead / 0 behind after push. Unrelated Journal
editor/session-note work and siFia Moments/native work remained unstaged.

## Seeker subscription bootstrap preparation, 2026-11-16

The next AJ-01/AJ-02 slice consolidates siFia's default free-subscription
initializer. `NewSubscriptionService.createDefaultSeekerSubscription` now
requires a verified current Auth identity, sends only that identity to the
legacy RPC, performs one non-recursive owner-checked readback, and uses fixed
sanitized failures. If a trusted billing race has already created a trial or
paid row, the client preserves it instead of downgrading it.

`IndustryStandardAuthContext` now delegates to that single service path. Its
duplicate RPC call, raw backend-error logging, and direct client rewrite of tier,
limits, and counters were removed. Static inventory therefore moves from two to
one direct `create_default_seeker_subscription` caller and from 32 to 30 direct
mobile subscription-table writes, now across five services instead of six. The
remaining writes still cover purchase, trial, usage, expiry, discount, and
webhook behavior; do not revoke table permissions until compatible trusted
operations replace them.

Focused verification: 9 new subscription-bootstrap tests pass, covering owner,
identity failure/mismatch, server denial, sanitized diagnostics, non-recursive
readback, cross-owner response, and preservation of an existing paid row. ESLint
passes with zero warnings for the changed service, AuthContext, and test.

The [manual Seeker bootstrap package](manual-sql/seeker-subscription-bootstrap/README.md)
began with a read-only metadata preflight. It expects the audited function
definition MD5 `1375a3a42b6e82c8bee176040ddca33a` and reports function grants/
callers plus the subscription table's columns, constraints, enum labels,
policies, and authenticated table privileges.

The user manually ran that preflight in the existing siFia project. It matched
the audited definition, owner, void result, required columns, RLS, unique
Auth-linked `user_id`, and Seeker/active enum labels. No Auth trigger or textual
database-function caller was reported. It also reconfirmed PUBLIC/anonymous
function execution and authenticated CRUD plus REFERENCES/TRIGGER/TRUNCATE on
the subscription table under permissive PUBLIC-role policies. The narrow
function baseline is accepted; AJ-02 remains open.

The package now includes a baseline-guarded owner-bound apply with integrated
synthetic assertions/savepoint cleanup, independent metadata verification,
siFia A/B and optional Journal-only smoke checks, containment, last-resort
rollback, and exact test-account cleanup. The user created two temporary Auth
users and manually executed the guarded apply. No SQL was executed by the
agent; subscription-table policies and grants were not changed.

The user then manually ran the guarded `02-apply.sql` on 2026-11-16. Its final
JSON reported `deployment_committed=true`, synthetic database assertions passed,
the simulated existing paid row was preserved, and no synthetic subscription
rows persisted. This confirms the hardened function committed past its
post-commit marker. The subsequent read-only `03-verify.sql` also passed: owner
postgres, definer true, void result, empty search path, PUBLIC/anonymous execute
false, authenticated execute true, and the expected deployment marker. The
deployed definition MD5 is `066542bb60eee673b2f3298e150e95ee`. Real app/session
testing then passed all seven prescribed checks on iOS: A initialized as Seeker,
survived sign-out/restart/sign-in, B initialized independently, and switching
back to A remained isolated. The final exact-row read-only SQL result confirmed
A and B independently had active Seeker rows; the optional Journal-only boundary
was not tested. The broader subscription-table policies and grants remain
unchanged and AJ-02 remains open.

This completes the Seeker helper's deployment evidence and raises Phase 2 from
5% to 10%. Overall weighted progress is now **13.9% (approximately 14%)**.
The user then deleted temporary Auth users A/B and the exact cleanup reported no
Auth users or residual subscription/profile rows. No synthetic test data remains.

## siFia subscription-usage audit continuation, 2026-11-16

After the GitHub checkpoint, the siFia caller inventory removed an unreachable
legacy mobile cluster: the client-side Apple webhook handler, its duplicate trial
service, and an unused discount service. Two additional uncalled mutations were
removed from `NewSubscriptionService`: a duplicate trial conversion path and a
client-wide expired-trial batch update. Static regression coverage now freezes
the remaining direct `user_subscriptions_new` mobile writes at 16: 13 in
`NewSubscriptionService` and three in `AppleStoreKitService`. This is local
surface reduction, not closure of AJ-02.

Five 2024 subscription documents that still described the retired services are
now explicitly archived and point to the current entitlement write-boundary
document. The real `supabase/functions/apple-webhook` handler remains; its only
change in this continuation is a non-executable comment correcting the stale
mobile-service reference. No Edge Function was deployed.

The user manually ran the first read-only subscription-usage preflight. It
confirmed that `user_subscriptions_new` and `validated_receipts` exist with RLS,
while repository-referenced `usage_tracking`, `subscription_usage_tracking`, and
`discount_codes` tables do not exist in the deployed project. Both anonymous and
authenticated roles retain effective SELECT, INSERT, UPDATE, DELETE, TRUNCATE,
REFERENCES, and TRIGGER privileges on both existing tables. The owner-scoped
subscription `ALL` policy restricts rows but not entitlement fields. Only the
paid-to-trial special-case trigger constrains entitlement transitions.

Four legacy usage helper overloads plus trial/expiry helpers remain broadly
executable, accept supplied identities in several signatures, and lack pinned
search paths. Their names/grants disqualify them from blind reuse, but exact
behavior required the prepared read-only function-source review. The user ran
that review manually. It confirmed arbitrary dynamic-column updates, definer
functions accepting supplied UUIDs, writes to missing/legacy tables, and a
PUBLIC/anonymous global expired-trial downgrade. The paid-to-trial trigger only
blocks one transition. None of the eight functions is accepted for reuse.

Repository tracing finds only the UUID `increment_usage_tracking` overload in a
current mobile caller. That analytics path does not inspect the returned
Supabase error, so the missing-table failure can be silent; it is not
authoritative entitlement accounting. No repository caller was found for the
other seven, but external cron/old-client use is still unknown. A replacement
would need a distinct owner-derived operation without immediately revoking
legacy functions.

Subsequent product clarification separated this siFia generation-usage issue
from Journal Cloud. The evidence remains valid security backlog input, but no
replacement operation or apply package will be prepared as a Journal launch
prerequisite without separate approval. Phase 2 remains 10% and overall
weighted progress remains **13.9% (approximately 14%)**; read-only caller
inventory and this scope correction do not receive deployment credit.

## RevenueCat client foundation, 2026-11-17

Journal by siFia was upgraded to React Native 0.88.1 before adding exact
`react-native-purchases` and `react-native-purchases-ui` 11.0.2 dependencies.
The new billing coordinator selects the platform public SDK key, remains inert
when that key is absent, serializes account identity changes, requires a signed-
in account for Restore Purchases, and recognizes only the named `journal_cloud`
entitlement. App authentication now synchronizes the RevenueCat customer
identity after bootstrap. Client `CustomerInfo` is explicitly presentation
state only; it cannot authorize a Journal Cloud upload or download.

Seven focused coordinator/helper tests passed, including missing-key disable,
signed-in initialization, anonymous-to-account transition, account switching,
sign-out, restore account enforcement, and exact entitlement selection. The
existing idle-scheduling and Today opening regression suites also passed. Jest
still retained a pre-existing open handle after reporting all suites `PASS`, so
the completed test process required manual interruption and this runner issue
remains open.

Native verification passed on both platforms. CocoaPods installed RNPurchases
and RNPaywalls 11.0.2, PurchasesHybridCommon 20.7.0, and RevenueCat/RevenueCatUI
5.102.2; the unsigned iOS simulator build reported `BUILD SUCCEEDED`, and the
app launched to its normal Today screen with no RevenueCat keys. Android's full
four-architecture `assemblePlayDebug` reported `BUILD SUCCESSFUL`; the resulting
APK is 348,623,031 bytes with SHA-256
`49fa33d2f77c594b9f777b212c3e9c37a2dda2f784bffd7144961c64349d0f22`.
The shared contract archive remains byte-identical at SHA-256
`597a6761564dd9113248d9961ae5290ab58c8797f925eba69ead49b991709d3b`.

This is a client compatibility and identity foundation only. No RevenueCat
project, public SDK key, store product, offering, paywall, purchase, webhook,
server entitlement mirror, SQL, cloud access, or live backend deployment was
created. It raises Phase 9 from 0% to 20% and the weighted roadmap from 13.9% to
**15.1% (approximately 15%)**. Store/provider setup and the trusted server
boundary are the next gates.

## RevenueCat iOS catalog checkpoint, 2026-11-17

The Apple `Journal Cloud` subscription group now contains monthly and annual
auto-renewable products with identifiers
`app.journal.sifia.cloud.monthly` and `app.journal.sifia.cloud.annual`.
RevenueCat maps both to the single `journal_cloud` entitlement and exposes them
as `$rc_monthly` and `$rc_annual` in the current `default` offering. The iOS
public SDK key is present only in the ignored local `.env.mobile` file.

An iPhone simulator build succeeded and launched. A real SDK offering read then
returned `default`, USD 1.99 / `P1M`, and USD 19.99 / `P1Y`; the exact catalog
validator passed with no issues. This was read-only: no purchase, restore,
entitlement grant, webhook, SQL, or cloud access occurred. Focused billing tests
now cover safe offering projection plus exact current-offering/product/period
validation.

Launch pricing is USD 1.99 monthly / USD 19.99 annual as the United States base,
with a Philippines override of PHP 59 monthly / PHP 349 annual. Both periods
provide one account-level 5 GB total allowance for documents and compressed
photos; video and unlimited storage are excluded from v1. This checkpoint raises
Phase 9 to 40% and weighted delivery to **16.3% (approximately 16%)**. Android
catalog setup, the customer-facing paywall and purchase/restore lifecycle, and
the trusted webhook/server entitlement mirror remain.

## Journal Cloud read-only preview checkpoint, 2026-11-17

Profile now exposes an Account & Data entry for Journal Cloud. Its dedicated
screen explains the 5 GB total allowance, compressed-photo scope, restore
benefit, and the boundary that compatible siFia records continue syncing for
free. Signed-out users may inspect the plans and continue into the existing
siFia sign-in flow. Signed-in users see a disabled secure-setup state.

The screen fetches the current RevenueCat offering and displays only validated
store-localized prices. It does not substitute hardcoded prices when the
catalog is unavailable or incomplete. Annual and monthly plan presentation is
derived from the exact product identifiers and periods. Purchase, restore,
entitlement grant, webhook, SQL, upload, and download paths remain disabled.

Focused billing tests pass 12/12 and targeted lint is clean. Live simulator
verification confirmed the screen, its free-sync disclosure, USD 19.99 annual
and USD 1.99 monthly store prices, signed-out sign-in action, and disabled
restore state. This checkpoint raises Phase 9 to 50% and weighted delivery to
**16.9% (approximately 17%)**. The trusted entitlement mirror and webhook are
the next authorization gate before a sandbox purchase button can be enabled.

## RevenueCat webhook security-contract checkpoint, 2026-11-17

A new pure server contract validates the exact Authorization value configured
in RevenueCat and its HMAC-SHA256 signature over the unchanged request body,
with a five-minute timestamp tolerance. It defensively parses the documented
event envelope, resolves only one Supabase Auth UUID, allowlists the current
Apple Journal Cloud products, separates sandbox/production, and quarantines
anonymous owners, transfers, temporary grants, ambiguous aliases, and unknown
products.

The contract never converts a webhook type directly into cloud access. Initial
purchase, renewal, cancellation, billing issue, and expiry events are only
triggers for a future authoritative RevenueCat customer reconciliation. Nine
focused tests pass, including invalid authorization, body tampering, replay,
identity ambiguity, environment isolation and lifecycle ordering boundaries.
No receiving endpoint, provider lookup, secret, database write, purchase, or
cloud authorization exists yet.

A read-only catalog preflight is prepared under
`docs/manual-sql/journal-cloud-entitlement`. The user must run it manually and
share its single JSON result before additive schema/apply SQL is designed. This
checkpoint raises Phase 9 to 55% and weighted delivery to **17.2%
(approximately 17%)**; Phase 2 remains 10% because no backend enforcement has
been deployed.

## Cross-platform entitlement deployment checkpoint, 2026-11-17

Apple and Google monthly/annual products are attached to the same RevenueCat
`journal_cloud` entitlement and current offering. Store credentials validate,
Google real-time developer notifications are connected, and distinct
production and sandbox Edge Function endpoints require separate exact
authorization and HMAC secrets. Signed RevenueCat `TEST` deliveries from both
App Store and Play Store returned success, were recorded as processed, and had
the expected `ignore` disposition without granting access.

The guarded additive Supabase package was run manually. All four Journal Cloud
tables use forced RLS; authenticated clients have owner-scoped SELECT only on
the minimal entitlement projection, while private billing evidence has no
client table privileges. Reconciliation is executable only by `service_role`.
Independent metadata verification and synthetic owner/cross-owner, replay,
payload-mismatch, active/inactive, and sandbox-isolation tests passed with no
synthetic rows persisted. Legacy siFia billing objects were unchanged.

The mobile billing service now contains a guarded plan-purchase method that
requires an authenticated account and an exact complete offering. A separate
owner-derived service reads the Supabase projection and treats only a current
production `active` row as server-authorized. Neither method is allowed to
authorize private uploads from RevenueCat client state alone. Focused billing,
webhook, and entitlement tests pass 36/36; targeted lint and diff checks are
clean. The checkout UI remains disabled because a successful store receipt is
not yet a promise that encrypted upload, restore, deletion, and recovery are
ready. Phase 9 is now 97%, and weighted roadmap delivery is **19.7%
(approximately 20%)**.

## Backup restore-planning checkpoint, 2026-11-18

The V1 inventory now records exact source-key provenance for canonical Journal,
reflection, prayer, Bible Study, routine, and review records. This prevents a
singleton entry from being silently restored as an ordinary collection entry.
The backup validator requires these locations before a restore can be planned.

A new pure restore planner imports no storage API and performs no writes. It
validates every record/key pair, enforces exact namespaces for drafts, Gospel
content, and preferences, rejects duplicate output keys, reconstructs active
indexes instead of trusting backed-up indexes, derives the latest Bible Study
pointer deterministically, and warns while excluding legacy records with no
proven V1 mapping. Any fatal issue returns an empty operation list. Three
focused suites pass 13/13, the storage dependency gate tests pass 4/4, the UUID
regression suite passes 5/5, and diff validation is clean. Phase 5 moves from
15% to 20%; weighted roadmap delivery was **25.2% (approximately 25%)**.

This is not yet user-visible backup or restore. No file was created, no local
record was changed, no cloud upload occurred, and no SQL was run. Authenticated
archive encryption, media packaging, resource/path limits, rollback execution,
and clean-device iOS/Android restore tests remain.

The following portable-manifest safety increment adds a distinct versioned
archive manifest intended to live only inside a future authenticated encrypted
container. Its pure validator bounds manifest/container/object sizes, records,
assets, nesting depth, structural nodes, strings, and object-key lengths. It
requires exact opaque `objects/<UUID>` paths, allowlisted image/audio media,
SHA-256 declarations, unique IDs/paths, real owning records, and internally
consistent totals. Restore preflight additionally requires native-stream
evidence for the authenticated final marker and exact observed object lengths.
It explicitly does not authenticate or encrypt anything itself. Four focused
backup suites pass 20/20 and targeted lint/diff checks are clean. Phase 5 is now
24%; weighted delivery is **25.6% (approximately 26%)**.

## Archive encryption provider gate checkpoint, 2026-11-18

The current React Native package field was reviewed before adding a native
archive-encryption dependency. No candidate jointly proves the required
native `secretstream` final-marker semantics, Argon2id off the JavaScript
thread, current upstream libsodium, React Native 0.88/new architecture, and
clean-device iOS/Android failure behavior. No crypto package was installed.

An executable acceptance contract now requires exact package and libsodium
versions, lockfile integrity, source/license verification, all required native
capabilities, and platform evidence for round trips, known-answer vectors,
wrong keys, corruption, truncation, reordering, final tags, bounded memory,
interruption, and log hygiene. It intentionally reports blocked until real
provider evidence exists. Focused synthetic tests prove acceptance only when
every field passes and fail closed for missing, outdated, blocking, or partial
evidence. Phase 5 is now 25%; weighted delivery is **25.7% (approximately
26%)**. Native authenticated encryption remains unimplemented.

## Native archive-crypto host spike checkpoint, 2026-11-18

The official libsodium 1.0.22 source release is pinned by its exact GitHub
release URL and published SHA-256 digest. The reproducible spike rejects a
wrong digest, oversized download, unexpected redirect host, and archive paths
outside the pinned source root before extraction. It builds the minimal static
library in a newly created temporary directory and removes that directory at
the end; no generated native binary or source archive is committed.

The synthetic native C harness derives an archive key with Argon2id13, encrypts
three bounded chunks with XChaCha20-Poly1305 secretstream, requires the final
tag, and proves correct decryption. It also proves rejection of a wrong
password, modified ciphertext, a truncated chunk, reordered chunks, and a
stream stopped before its final tag. Keys, salt, native states, recovered
plaintext, and ciphertext buffers are cleared before exit. The harness writes
no plaintext file and prints only non-secret assertion metadata. Supply-chain
tests pass 4/4 and the native harness passes every assertion.

This is host evidence only, so the production provider gate intentionally
remains closed. It does not yet prove a React Native 0.88.1 new-architecture
module, off-JavaScript-thread execution, an iOS/Android build, device memory
behavior, interruption cleanup, or cross-platform vectors. Phase 5 moves from
25% to 27%; weighted delivery is **25.9% (approximately 26%)**. No app data,
Supabase row, SQL, purchase, cloud upload, or user-visible behavior changed.

## Android archive-crypto artifact checkpoint, 2026-11-18

The repository now has a clean-room Android artifact verifier that downloads
the same pinned libsodium 1.0.22 release, rechecks its SHA-256 and archive root,
and invokes the upstream AAR build with the project's Android floor and NDK.
It retains no generated AAR or extracted source after the run.

The end-to-end run passed with NDK 27.1.12297006 and `minSdk` 24. The resulting
temporary 2,654,317-byte AAR contained 1,330 entries, all four supported ABIs,
and the full, static, minimal, and minimal-static Prefab modules. `llvm-nm`
confirmed `crypto_pwhash_argon2id`,
`crypto_secretstream_xchacha20poly1305_init_push`, `randombytes_buf`, and
`sodium_memzero` in every full shared library. Four focused verifier tests and
the four existing supply-chain tests pass.

This is packaging evidence, not app integration or device approval. No native
module is registered, the AAR is not shipped, and customer journal data cannot
reach it. The provider gate remains closed until isolated React Native 0.88.1
TurboModules, off-JavaScript-thread work, and cross-platform device failure
evidence pass. Phase 5 moves from 27% to 28%; weighted delivery
is **26.0% (approximately 26%)**. No SQL or user action was required.

## iOS archive-crypto artifact checkpoint, 2026-11-18

The paired Apple verifier now rebuilds the same pinned libsodium release for an
iOS arm64 device and arm64/x86_64 simulators at the app's iOS 15.1 deployment
floor. It creates a temporary static XCFramework with the reviewed headers and
module map, validates its `Info.plist`, checks the device and simulator slices,
and deletes every generated artifact after the run.

The clean run passed with Xcode 26.4.1 (build 17E202). Both XCFramework platform
entries contained their expected architectures, and `nm` confirmed
`crypto_pwhash_argon2id`,
`crypto_secretstream_xchacha20poly1305_init_push`, `randombytes_buf`, and
`sodium_memzero` in the device and universal simulator libraries. Three focused
iOS-verifier tests pass in addition to the Android, source, and provider tests.

This remains packaging evidence only: the XCFramework is not linked, no
TurboModule exists yet, and customer journal data cannot reach this code. The
production gate remains closed pending isolated React Native 0.88.1 modules,
off-JavaScript-thread work, cross-platform vectors, and device failure tests.
Phase 5 moves from 28% to 29%; weighted delivery is **26.1% (approximately
26%)**. No SQL or user action was required.

## Archive-crypto TurboModule contract checkpoint, 2026-11-18

The app now declares one isolated React Native 0.88.1 new-architecture module,
`JournalArchiveCrypto`, with only two promise methods: provider metadata and a
synthetic self-test. The contract exposes explicit evidence for Argon2id,
secretstream, wrong-password, corruption, truncation, reordering, final-tag,
buffer-clear, plaintext-file, platform, architecture, and execution-boundary
assertions. It intentionally exposes no source path, destination path,
encrypt/decrypt method, archive bytes, key, passphrase, or customer record.

The fail-closed contract checker has three passing tests: the approved shape,
rejection of a premature customer-file surface, and rejection of Android/iOS
codegen drift. The real React Native code generator also completed for both
platforms in a disposable directory. Verification found the expected Android
Java/JNI module, iOS Objective-C++/JSI protocol, both methods, and iOS provider
registration; the generated files were deleted after inspection.

This is an interface checkpoint, not a native crypto implementation. The
module is not imported by the app, no native module is registered or shipped,
no libsodium binary is retained, and no journal data can reach it. The provider
gate remains closed pending native implementations, off-JavaScript-thread
Argon2id/streaming work, cross-platform vectors, and device failure tests. The
repository-wide TypeScript command remains red on pre-existing project/config
debt (including the missing `@react-native/typescript-config` base and existing
UI/test errors); React Native codegen itself accepted this new spec. Phase 5
moves from 29% to 30%; weighted delivery is **26.2% (approximately 26%)**. No
SQL or user action was required.

## Android archive-crypto shell checkpoint, 2026-11-18

Android now registers `JournalArchiveCrypto` through a dedicated
`BaseReactPackage` and implements the generated React Native 0.88.1
TurboModule base class. The shell exposes only the two previously approved
synthetic-evidence methods. It reports `not-linked`, keeps provider approval
and off-JavaScript-thread execution false, and returns false for every crypto
self-test assertion. It accepts no journal bytes, file paths, keys, passwords,
or passphrases.

A focused source gate has four passing tests covering the approved fail-closed
shape, rejection of premature provider approval, rejection of a customer-file
surface, and required application registration. Gradle codegen generated the
configured Java/JNI bridge, Kotlin and Java compilation succeeded, all four
Android native architectures built, and `assemblePlayDebug` completed with
866 tasks. The APK is a development verification artifact only; the shell is
not called by product UI and cannot encrypt, decrypt, export, or restore data.

The production provider gate therefore remains closed. The next work is the
isolated synthetic Android implementation using the verified libsodium
artifact, followed by background execution, negative vectors, interruption
cleanup, and device evidence before any customer-facing method can exist.
Phase 5 moves from 30% to 31%; weighted delivery is **26.3% (approximately
26%)**. No SQL or user action was required.

## Android archive-crypto native provider checkpoint, 2026-11-18

Android now links an isolated synthetic-only JNI provider to the retained,
hash-pinned libsodium 1.0.22 Prefab artifact. The module accepts no journal
bytes, file paths, passwords, passphrases, or keys, and runs its fixed native
self-test on a named single-thread executor rather than the JavaScript thread.
It derives a key with Argon2id, exercises chunked XChaCha20-Poly1305
secretstream encryption, clears sensitive buffers, and requires rejection of
wrong passwords, tampering, truncation, reordering, and a missing final tag.

Runtime testing first caught and rejected unresolved CPU-specific symbols in
the upstream Android AAR before any customer surface existed. The retained
artifact is now reproducibly rebuilt from the same verified source SHA-256
using the portable profile, a baseline compiler target, and Argon2's reference
implementation. An `llvm-nm` gate checks every supported ABI for the required
exports and rejects unresolved libsodium-internal implementation symbols. The
retained AAR SHA-256 is
`37e33fb2a93451805609d11747de04c1751454a35eee9a51fa086fa24aa25a61`.

Verification passed 13/13 focused artifact/provider tests, the independent
integrity and source-surface gate, all six Android/iOS codegen assertions,
targeted ESLint, and the full four-ABI `assemblePlayDebug` build (866 tasks).
The corrected APK launched normally on the Android ARM64 emulator. Its
development diagnostic reported libsodium 1.0.22 and passed Argon2id,
secretstream round trip, wrong-password, tamper, truncation, reordering,
missing-final, and sensitive-buffer clearing assertions. It also confirmed
that no plaintext file was written and no customer-data API was enabled.

This does not enable export or restore. Production approval remains false,
and the next provider work is the equivalent isolated iOS implementation plus
portable cross-platform vectors and interruption cleanup before any file or
customer-data method can be designed. Phase 5 moves from 31% to 33%; weighted
delivery is **26.5% (approximately 27%)**. No SQL or user action was required.

## iOS archive-crypto native provider checkpoint, 2026-11-18

iOS now links a retained, integrity-gated static XCFramework built from the
same pinned libsodium 1.0.22 source as Android. The artifact contains an arm64
device slice and an arm64/x86_64 simulator slice, uses one consistent static
library name, records its source and tree digests, and is registered through a
local CocoaPod. The Objective-C++ TurboModule accepts no journal bytes, file
paths, passwords, passphrases, or keys and runs its fixed synthetic self-test
on a dedicated serial queue rather than the JavaScript thread.

The iOS implementation derives a key with Argon2id, exercises chunked
XChaCha20-Poly1305 secretstream encryption, clears sensitive buffers, and
requires rejection of wrong passwords, tampering, truncation, reordering, and
a missing final tag. Its development diagnostic also confirms that it writes
no plaintext file and exposes no customer-data API. Production approval
remains explicitly false.

Verification passed all four artifact tests, all six iOS source/integrity
tests, the fail-closed source gate, targeted ESLint, CocoaPods installation,
and a complete iOS simulator build. The exact built app was installed and
launched on an arm64 iPhone 17 Pro Max simulator; the runtime diagnostic
reported libsodium 1.0.22 and passed every positive and negative assertion.

This still does not enable export or restore. The next provider work is a
portable vector set proving identical Android/iOS bytes and failure behavior,
followed by bounded file transport and interruption cleanup before any
customer-data surface can be designed. Phase 5 moves from 33% to 35%; weighted
delivery is **26.7% (approximately 27%)**. No SQL or user action was required.

## Portable archive-crypto vector checkpoint, 2026-11-18

A canonical synthetic vector now locks the portable backup-encryption format
before file access is introduced. It fixes the password, salt, Argon2id
parameters, secretstream key, header, chunk boundaries, tags, ciphertext, and
expected rejection cases. The canonical JSON is itself protected by SHA-256
`1c0177dbba76e3823eac4ed0e23b7cb44afcc9de8577a95e49c75e9f0ce72e14`.
The gate fails if the fixture changes, a platform drifts from the canonical
bytes, or a caller-controlled vector is added to the native boundary.

The host harness and both native implementations consume the same fixed
evidence. Android and iOS derive the exact expected key, emit the exact
authenticated bytes, and agree on wrong-password, tamper, truncation,
reordering, and missing-final rejection. React Native codegen explicitly
verifies the new fixed self-test method for both platforms; no password, key,
journal payload, or file path crosses the JavaScript interface.

Verification passed 24 focused source tests, all five fail-closed gates,
targeted ESLint, the pinned host-native run, a complete Android Play-debug
build, and a complete iOS simulator build. The exact new APK and simulator app
were installed and exercised on arm64 devices. Both runtime dialogs reported
libsodium 1.0.22, portable vector `journal-archive-portable-v1`, matching key
and byte parity, matching failure behavior, no plaintext file, and no
customer-data API.

This is format-compatibility evidence, not an export or restore feature.
Production approval remains false. The next bounded work is encrypted file
transport with strict size limits and interruption cleanup, followed by media
packaging, transactional restore, and clean-device evidence. Phase 5 moves
from 35% to 37%; weighted delivery is **26.9% (approximately 27%)**. No SQL or
user action was required.

## Bounded archive file-transport checkpoint, 2026-11-18

The synthetic-only native crypto boundary now proves that encrypted archive
bytes can be written without exposing a customer payload, password, key, or
path to JavaScript. Android and iOS write the fixed portable ciphertext in
bounded segments, reject input beyond the absolute cap, stage it in a private
temporary file, synchronize the file, publish it with a same-directory atomic
rename, synchronize the directory, and verify the exact published bytes and
private file mode. The diagnostic also simulates an interrupted stale part,
confirms that incomplete output is never visible as a finished archive, removes
the stale file on retry, and removes every synthetic artifact at completion.

The React Native contract exposes only a parameterless fixed self-test. Source
gates reject caller-controlled transport data, and codegen verifies the method
on both native platforms. This does not create a user export, accept journal
content, choose a destination, or restore data; those production surfaces stay
closed until media packaging and the rollback-safe restore path are separately
designed and verified.

Verification passed 21 focused contract/shell/vector tests, both fail-closed
source gates, React Native codegen, targeted ESLint, diff validation, a complete
four-ABI Android Play-debug build, and a complete iOS simulator build. The
transport assertions cover bounded writes, size rejection, temporary staging,
hidden incomplete output, durable atomic publication, stale cleanup, exact-byte
verification, complete artifact cleanup, and the absence of a plaintext file.

Phase 5 moves from 37% to 41%; weighted delivery is **27.3% (approximately
27%)**. Production approval remains false. The next bounded work is authenticated
media packaging, followed by the transactional rollback executor and
clean-device restore evidence. No SQL or user action is required.

## Authenticated archive media-packaging checkpoint, 2026-11-18

The synthetic-only native boundary now packages one fixed JPEG and one fixed
M4A asset through XChaCha20-Poly1305 secretstream without exposing customer
bytes, passwords, keys, or paths to JavaScript. Before encryption it validates
the allowlisted media kind, MIME type, binary signature, per-asset size,
aggregate asset count and byte limits, strict UUID owner, opaque archive path,
unique asset IDs and paths, and declared SHA-256 content hash.

Each encrypted chunk authenticates the archive version, asset ID and path,
media kind and MIME type, owner, plaintext length and digest, and chunk
position/count as associated data. Restore-side synthetic assertions reject a
signature/MIME mismatch, oversized individual and aggregate inputs, content
hash mismatch, wrong owner, unsafe path, duplicate ID/path, altered metadata,
reordered chunks, and a stream without its final marker. Keys, plaintext,
digests, associated data, ciphertext, and secretstream state are cleared; no
plaintext file is created.

The React Native surface remains a parameterless fixed self-test, and source
gates still reject caller-controlled media or any customer-data operation.
Verification passed 23 focused contract/shell/vector tests, all standalone
source and codegen gates, targeted ESLint, diff validation, a complete
four-ABI Android Play-debug build, and a complete iOS simulator build. The
exact APK and iOS app then passed the full media diagnostic on ARM64 emulators.

Phase 5 moves from 41% to 45%; weighted delivery is **27.7% (approximately
28%)**. Production approval remains false. The next bounded work is the
transactional rollback executor, followed by clean-device restore evidence and
a separately reviewed customer-data surface. No SQL or user action is required.

## Transactional restore-executor checkpoint, 2026-11-18

The pure restore plan now has a storage-agnostic executor, still disconnected
from AsyncStorage and customer records. It accepts only the canonical reviewed
Journal-owned key policy and requires a coordinator whose exclusive lease must
be shared by every future Journal mutation path. This prevents a normal app
write from racing the snapshot, removal, apply, or verification stages.

Before changing an owned key, the executor captures every existing and planned
key, persists a bounded rollback snapshot, and writes a versioned recovery
marker. It removes only exact reviewed namespaces, applies the deterministic
plan, then reads back both the complete owned key set and every value before
removing recovery evidence. Any apply or verification failure restores the
exact prior key set and values. If rollback itself cannot be verified, the
snapshot and marker remain and the result explicitly requires recovery; a
separate startup-safe recovery entry point can finish that rollback later.
Persisted rollback entries outside the canonical Journal namespace are rejected
without mutation.

Eleven focused executor tests cover success, exact rollback, rollback failure,
interrupted recovery, foreign-key preservation, canonical-policy drift,
malicious and empty snapshots, oversized recovery metadata, existing recovery
evidence, and the no-work path. All five backup suites pass 31/31, the storage
dependency gate tests pass 4/4, targeted ESLint, strict targeted TypeScript,
and diff validation pass. The
production storage dependency gate continues to fail closed as intended because
the current OpenSSL 3.6 graph is not approved.

Phase 5 moves from 45% to 49%; weighted delivery is **28.1% (approximately
28%)**. Production approval remains false. The next bounded work is the
reviewed production adapter and startup recovery boundary, then clean-device
restore evidence. No SQL or user action is required.

### Restore recovery on a new database connection (2026-11-18)

The development diagnostic opens a disposable database, writes a synthetic
interrupted restore, closes it, and opens it again. Before the first journal
read, recovery restores the original value and clears the rollback records.
The iOS simulator passed, and the user confirmed the same diagnostic passed
on the Android emulator. Each run used a temporary encryption key held in the
same process. A host file-backed test also passed. A separate test confirms that
invalid rollback evidence prevents the session from opening and preserves the
evidence for recovery.

Phase 5 is estimated at 51% and weighted delivery at 28.3%. This database
reopen check is complete on both mobile platforms. Recovering the key after process
termination, integration with customer startup, and a clean-device restore
remain separate milestones.

### Restore after terminating the app process (2026-11-18)

The development diagnostic runs the restore executor on a disposable encrypted
database. It pauses after the replacement value commits and before final
verification. In testing, the native app process was then terminated. The new
process retrieved the existing device-held key, opened the existing file,
restored the original test value before the first session read, and verified
that both rollback records had been cleared. Successful verification removes
the disposable database. A missing key or file causes verification to fail.

| Platform | Result |
| --- | --- |
| iOS 26.3, iPhone 17 Pro Max simulator | Passed after terminating and relaunching a debug build with its configured simulator Keychain entitlement. The initial build lacked that entitlement and stopped before arming. |
| Android API 35, Pixel 8 emulator | Passed after a force-stop and relaunch. The developer menu required a Metro reconnect and reload in the new process. |

For a repeat, open the developer menu and select **Test Journal restore after
relaunch**. Choose **Arm** and wait for the armed alert. Terminate the app
process, launch Journal again, open the same menu, and choose **Verify**.
The expected alert is **Journal restore after relaunch passed**.

Phase 5 is estimated at 53% and weighted delivery at 28.5%. This diagnostic
uses synthetic data and an explicit developer action after launch. Automatic
startup recovery for customer journals and restoring an exported backup to a
clean device are still pending.

### Automatic restore check at startup in development (2026-11-19)

The development build now checks for a pending synthetic restore before loading the Journal app. Arming the test saves a flag after preparing the original entry and before applying the replacement. On the next launch, Journal opens the existing test database with its saved device key, recovers the original entry, and checks that the rollback records are gone. If verification fails, the app shows a retry button and retains the evidence. An ordinary development launch skips the test database.

To repeat on a rebuilt debug app, choose **Test Journal restore after relaunch → Arm** in the developer menu. Wait for **Journal restore interruption armed**, terminate the native app process, and open Journal again. The expected alert is **Journal startup restore check passed** with the message **Journal recovered the original test entry before opening.**

Testing surfaced an iOS crash when Hermes released an OP-SQLite worker after shutdown. A focused native regression check reproduced failure when another thread reused the old worker's ID. The dependency patch identifies the currently running worker directly and preserves protection against a worker trying to join itself. Run the regression check from the repository root with:

```sh
c++ -std=c++17 -pthread -I node_modules/@op-engineering/op-sqlite/cpp \
  scripts/test-journal-sqlite-worker.cpp node_modules/@op-engineering/op-sqlite/cpp/OPWorkerThread.cpp \
  -o /tmp/journal-sqlite-worker-test && /tmp/journal-sqlite-worker-test
```

| Check | Result |
| --- | --- |
| iOS 26.3 simulator | Automatic recovery passed after process termination. Dismissing the result opened Today. |
| Android API 35 emulator | Automatic recovery passed after a force-stop and cold launch of the rebuilt app. |
| Automated verification | 43 focused JavaScript tests passed. The native worker regression check failed before the patch and passed afterward. |

Phase 5 is estimated at 55% and weighted delivery at 28.7%. The next Phase 5 check is restoring a synthetic exported backup on a clean installation. Customer-data rollout still depends on a supported storage provider.

## 2026-11-19 · Phase 5 portable text backup

A debug-only test exports one generated text entry to an encrypted file. Only the file crosses devices. The receiving app authenticates it using a fixed test recovery code, validates the manifest, and runs the restore planner and executor against a new SQLCipher database with a fresh local key. It then closes and reopens the database and checks both the entry and its index. The fixed recovery code is solely for this synthetic fixture.

| Source and destination | Observed result |
| --- | --- |
| Android emulator → newly installed iOS simulator app | The random identifier displayed after restore matched the one displayed at export. |
| iOS simulator → fresh app data in a separate Android emulator user profile | A second, independently generated identifier matched after restore and database reopen. |
| Native host test | Restored after deleting the source directory. Wrong code, modified, truncated, appended, missing and symlinked files were rejected. |
| Regression checks | Both mobile debug builds passed. All 39 focused JavaScript backup and restore tests passed. |

To repeat, open **Test portable Journal backup → Export** in the source app’s developer menu and record the generated identifier. Transfer only `journal-transfer-test.bin` from the source app’s temporary directory (iOS) or cache directory (Android) to the corresponding destination directory. Select **Test portable Journal backup → Restore** on the destination. Compare the **Transferred restore passed** identifier with the source.

Phase 5 is estimated at **58%**, with weighted overall delivery at **29.0%**. The next checkpoint is to restore an entry with a photo and verify that a missing or damaged attachment leaves the existing destination journal intact. The user-facing backup and recovery-code flow still needs implementation and customer rollout still requires a supported storage provider.

## 2026-11-19 · Phase 5 encrypted photo restore

The development backup now includes a generated PNG linked to a journal entry. The recipient authenticates the archive, checks the photo’s owner, path, length and SHA-256 digest, and restores the entry and photo together. The small image is stored inside the synthetic entry. Full-size, file-backed attachments still need a separate storage and recovery test.

| Check | Result |
| --- | --- |
| iOS → fresh Android installation | The Android app restored the encrypted iOS export and verified the entry, its index and photo after reopening SQLCipher. The identifier matched the original iOS export. |
| Host → fresh iOS installation | The iOS app restored an independently generated encrypted photo, reopened SQLCipher and displayed the matching identifier. |
| Missing photo | The native importer rejected an authenticated file whose manifest listed a photo but whose payload omitted it. All existing destination records matched after database reopen. |
| Damaged photo | The importer rejected an authenticated file with one changed image byte. All existing destination records matched after reopen. |
| Valid photo | The restored image matched an independently checked SHA-256 digest after a disk database reopen. The text and rebuilt index matched too. |
| Older backups | The importer accepted the previous text-only format. The host reader also opened an iOS export from the previous checkpoint. |

To repeat the host integration test on a development machine with libsodium and Node’s SQLite module installed, run from the repository root:

```sh
c++ -std=c++17 -Wall -Wextra -Werror scripts/test-journal-synthetic-transfer.cpp $(pkg-config --cflags --libs libsodium) -lz -o /tmp/journal-transfer-host
/tmp/journal-transfer-host
JOURNAL_TRANSFER_HOST=/tmp/journal-transfer-host ./node_modules/.bin/jest --runInBand --coverage=false --testMatch '**/journalPhotoTransfer.integration.ts'
```

Phase 5 is estimated at **60%**, with weighted overall delivery at **29.2%**. The next checkpoint is to stage a full-size image as a separate file and prove that an interrupted restore preserves the previous entry and its photo together.

### 2026-11-19 • Interrupted restore of a file-backed photo on the development Mac

The host test stores two distinct synthetic 1600 × 1200 PNGs as encrypted files. The native helper writes a new file in 64 KiB chunks, verifies its size and SHA-256, and publishes it under a fresh name before the restore executor can reference it. The old file stays available until the database has reopened and recovered. Cleanup requires an exclusive directory and the complete set of live filenames.

| Interruption or input | Verified on reopen |
| --- | --- |
| Process killed halfway through writing the replacement | The original entry, index and full photo survived. Cleanup removed the partial file. |
| Process killed after publishing the file | The original entry still referenced its original photo. Cleanup removed the unreferenced replacement. |
| Process killed after committing the replacement entry while rollback was pending | The database contained the replacement before recovery. Recovery restored the original entry and its matching file. |
| Incorrect ciphertext digest, followed by a valid retry | Staging rejected the digest and discarded the temporary file. The retry restored the replacement entry, index and matching photo, including after cleanup and a second reopen. |

Run the previous native host build command, then run both file-transfer suites with:

```sh
JOURNAL_TRANSFER_HOST=/tmp/journal-transfer-host ./node_modules/.bin/jest --runInBand --coverage=false --testMatch '**/journal*Photo*integration.ts'
```

Phase 5 is estimated at **61%**, with weighted overall delivery at **29.3%**. These tests use desktop SQLite and synthetic encryption credentials. The next checkpoint is to exercise full-size file staging and recovery in the iOS and Android development apps with their encrypted databases.

### Mobile recovery of a full-size photo · 2026-11-19

The development app generates two different 1600 × 1200 PNGs and encrypts them. The test saves the original entry, then starts restoring its replacement. It pauses after writing the new photo reference to SQLCipher, while the saved evidence for rolling back the restore still exists. An external process stop at that point exercises the same recovery code a fresh process must use.

| Development target | What was verified |
| --- | --- |
| iPhone 17 Pro Max simulator, iOS 26.3 | After a forced restart, Journal recovered the original text, index and exact decrypted image. A second restore wrote the replacement and it survived another database reopen. |
| Pixel 8 Android emulator, ARM64 | After an external force-stop and fresh launch, Journal recovered the original text, index and exact decrypted image. Retrying restored the replacement, which survived another database reopen. |

To repeat in a development build, open the developer menu and choose **Test full-size photo recovery → Arm**. Wait for **Photo restore armed**, terminate the app process externally, and relaunch. Choose **Test full-size photo recovery → Verify**. The expected alert reads **Photo restore passed**.

Android app-private storage on the API 35 emulator denied hard-link creation. The Android implementation now publishes a completed file with a no-replace rename and syncs the directory before returning its filename to the database. A name collision or unsupported filesystem operation fails the restore.

Phase 5 is estimated at **63%**. Weighted overall delivery is **29.5%**. The fixture uses its own encrypted database and its own app-private photo directory. Device interruption during the file copy and immediately after file publication are the next checks. The previous host test covers those two points. The customer-facing export and restore flow is still pending.

### Testing interruptions while restoring a photo · 2026-11-19

Use the development build on an iOS simulator or Android emulator. Each test uses a generated 1600 × 1200 photo and a dedicated encrypted test database.

1. In the developer menu, choose **Test photo copy interruption → Stop app**. Journal closes when it has copied at least half of the encrypted replacement photo and still has bytes left to copy.
2. Reopen Journal. In the same developer menu item, choose **Verify**. The check confirms that an incomplete copy exists, reads the original entry and photo, and removes the interrupted copy and its temporary encrypted source. It then retries the restore and reopens the database to verify the replacement.
3. Repeat with **Test published photo interruption → Stop app**, then reopen and choose **Verify** under that same item. Here the complete replacement file is already on disk when Journal closes, and the database still points to the original. Verification checks that both files exist before cleanup and that only the referenced photo remains afterward.
4. Each successful verification displays **Photo restore passed**.

| Interruption point | iPhone 17 Pro Max simulator | Pixel 8 emulator |
| --- | --- | --- |
| Halfway through copying the replacement | Passed | Passed |
| After publishing the replacement and before changing the entry | Passed | Passed |

All four runs confirmed a new app process on relaunch. Each recovered the original text, index and exact image bytes, cleaned up leftover files, and successfully restored the replacement on retry. The two host process-exit checks also passed. Phase 5 is estimated at **65%**, with weighted overall progress at **29.7%**. The next restore case is a backup with multiple attachments, including a photo referenced by two entries.

### Restoring two entries that share a photo · 2026-11-19

The Pixel 8 emulator and iPhone 17 Pro Max simulator each passed **Test shared photo recovery**. The development test uses two generated 1600 × 1200 PNGs. The first entry references both photos and the second references the first photo.

| Check | Result on both platforms |
| --- | --- |
| Stop the app after it writes the edited entry, then reopen it in a new process | Journal recovered the original entries, their date index, the order of each entry’s photos, and the exact bytes of both images. |
| Retry the edit and reopen the database | Removing the shared photo from the first entry preserved it for the second entry. |
| Remove the last reference to the shared photo | Cleanup removed that file and preserved the other photo. |

To repeat in a development build, choose **Test shared photo recovery → Arm**. At **Shared photo restore armed**, terminate Journal and reopen it. Choose **Test shared photo recovery → Verify**. A successful run displays **Shared photo restore passed**. A separate native test also verified that when one referenced photo fails authentication or content verification, cleanup preserves staged files. It checked that repeating successful cleanup preserves the surviving image.

Phase 5 is estimated at **67%** and weighted overall progress at **29.9%**. This check used encrypted photos already staged on each device. The next checkpoint is to export both entries and photos into one portable encrypted file and restore it on a fresh installation.

### Moving two entries and their photos to a fresh installation · 2026-11-19

The development backup contains two generated entries and two 1600 × 1200 PNGs. Both entries reference the first photo, so the archive stores that image once. On restore, Journal verifies the complete encrypted file and both image hashes before staging the photos. It rebuilds the entries and their date index in a new database, reopens it, and checks both entries, both image hashes, and the shared reference.

The host integration test copied only the backup, removed the source folder, restored, and then removed the backup before reopening the destination database. It also tried a truncated backup and a backup whose second photo had been altered and re-encrypted. Both attempts preserved the destination entries and photos. To repeat with the host binary built above, run:

```sh
JOURNAL_TRANSFER_HOST=/tmp/journal-transfer-host ./node_modules/.bin/jest --runInBand --coverage=false --testMatch '**/journalSharedPhotoTransfer.integration.ts'
```

The Pixel 8 emulator exported one 3,846,542-byte encrypted file. We copied only that file into a fresh iPhone 17 Pro Max simulator installation. Journal reopened the destination SQLCipher database and verified the entries, index, references and photo contents. Its **Transferred restore passed** alert displayed the same identifier as the Pixel export.

To repeat, choose **Transfer two photos → Export** on the source device's developer menu. Copy `journal-shared-transfer-test.bin` from the Android app cache to the iOS app's temporary directory, then choose **Transfer two photos → Restore** on iOS. Compare the identifier under **Transferred restore passed** with the identifier under **Test backup exported**.

Phase 5 is estimated at **69%** and weighted overall delivery at **30.1%**. The next development checkpoint is choosing a recovery secret and saving or selecting a backup through the device's file picker using test entries.

The developer menu uses generated entries and a fixed test recovery code. Customer backups require a user-controlled recovery secret, a supported storage provider, and export and restore controls in Account & Data.

### 2026-11-19 · Save and reopen a sample backup from Account & Data

In a development build, open **More → Account & Data → Local backup test**. Choose **Save sample backup**, keep the recovery code separately, confirm that you saved it, then choose a destination in Files. To practice recovery, choose **Restore sample backup**, enter the code and select the saved file. Success means Journal reopened a separate encrypted test database and verified both generated entries and both photos, including the photo shared by the entries.

Each export uses a fresh 128-bit recovery code. The native test covers correct, incorrect and malformed codes and confirms that a rejected code creates no staged photos. The component tests cover code acknowledgement, cancellation, retry, failure feedback and success. Both mobile debug builds, 19 bridge checks and three host photo integration tests passed.

On the Pixel 8 emulator, Journal reported “Sample backup saved” after Android Files wrote the file. The restore check entered the recovery code, selected that same file in Android Files, and verified two entries and two photos after reopening the encrypted test database. On the dedicated iPhone simulator, Journal saved a fresh sample through Files. The restore check entered its recovery code and selected the same file in Files → Recents. After reopening the encrypted test database, Journal reported “Restored and verified 2 sample entries and 2 photos.” Customer backups also need the production storage provider and a restore preview.

Phase 5 is estimated at **72%**, with weighted overall delivery at **30.4%**.

### 2026-11-19 · Confirm a sample restore before writing

Under **More → Account & Data → Local backup test**, choose **Restore sample backup**, enter the recovery code and pick the file. Journal verifies the sample and previews the two entries, two distinct photos and their combined size. **Cancel** discards the selection. **Confirm sample restore** restores that same backup into a separate, empty test journal and verifies the entries and photos after reopening it.

The preview holds one encrypted copy in memory. Each selection can be confirmed once. The native tests cover cancellation, replacement, incorrect recovery codes, selecting the same file again and removal of the original file after preview. Component tests cover leaving the screen and returning from the picker. The host integration test rejects a damaged photo before changing the test journal. The updated iOS simulator and Android Play debug builds both compiled successfully. On the dedicated iPhone simulator, selecting a generated file in Files displayed the expected preview. Confirm restored and verified both entries and photos after reopen. A second run verified that Cancel returned to the backup controls. The same native archive tests passed directly on the Pixel 8 with the Android build’s encryption library. On the Pixel 8, Android Files opened the sample backup and Journal previewed two entries and two photos (3.8 MB). Cancel returned to the backup controls. After the emulator restarted, selecting the same backup in Android Files and tapping Confirm sample restore restored both sample entries and both photos. Journal reopened its encrypted test database and verified the saved entries and photo digests.

Phase 5 is estimated at **73%**, with weighted overall delivery at **30.5%**. Customer backup still needs a production storage adapter and a preview that handles an existing journal, including duplicates and conflicts.

### 2026-11-19 · Compare a backup with existing local data

The development restore session can count which Journal-owned keys a full restore would add, match byte-for-byte, replace, or remove because they exist only on the device. The comparison takes the same exclusive lock as a restore and returns only counts. An unfinished recovery blocks comparison. Counts include settings and indexes. Showing a person which journal entries conflict and letting them keep both versions is still pending.

The focused executor, reopen and sample-screen tests passed on the development Mac (21 tests). The reopen diagnostic now checks that comparing a different value preserves the original. Phase 5 is estimated at **74%**, with weighted overall delivery at **30.6%**.

The subsequent Pixel 8 Files confirmation completes the sample preview checks on both platforms. Phase 5 is now estimated at **75%**, with weighted overall delivery at **30.7%**. The next increment is a user-facing comparison for restoring into a journal with existing entries.

### 2026-11-19 · Keep both versions of a sample entry

In **More → Account & Data → Local backup test**, open an encrypted sample file and select **Compare with an existing sample journal**. Journal shows the device and backup text for the same sample entry before asking for a decision. **Cancel** discards the preview. **Keep both and restore sample** retains the device entry at its original ID and restores the backup version at a new ID with its photos.

The exercise uses a separate database. After reopening, Journal checks both versions, an unrelated device entry, the second backup entry, the date index and both photo digests. Automated tests cover cancellation, a stale comparison and refusal to proceed if an unexpected device record would be removed. Both mobile debug builds compiled. A backup created by the previous Android fixture remained readable. Phase 5 is estimated at **76%** and weighted overall delivery at **30.8%**.

On the dedicated iPhone simulator, opening the sample in Files, comparing the two entries and choosing **Keep both** passed. After reopening the database, Journal verified all four entries and both photo digests. The comparison also checks the device's date index immediately before restore. A host regression test changes only that index after preview and verifies that **Keep both** refuses the restore and preserves every current database row. The Pixel 8 emulator also passed the Files walkthrough with a previously exported encrypted sample. After **Keep both**, Journal reopened its sample database and verified the device and backup versions, the two other entries, the date index and both photos. With both platform checks complete, Phase 5 is estimated at **77%** and weighted overall delivery at **30.9%**.

For customer restore, the planned default is to skip identical entries, add backup-only entries and preserve device-only entries. An older backup should preserve a provably newer device edit. When the versions cannot be ordered reliably, present the choice before writing. General conflict detection, repeated imports and production storage integration still need implementation.

### Reopening the same sample backup after Keep both

While the local backup test screen is open, restore the sample using **Keep both**. Then tap **Restore sample backup** and choose the same file with its recovery code. Journal recognizes it even if the file was renamed. It displays **You already restored this backup** before copying photos or writing journal entries. A different backup still opens for preview. Leaving the screen discards the practice database.

The native preview authenticates the file and hashes the manifest, which includes both photo hashes. The practice database saves the hash and the restored entries in the same SQLite transaction. The host integration test reopened that database, edited the imported copy, repeated the import and checked that every row was preserved. A simulated failure to save the receipt rolled back the first import and allowed a retry. Tests also cover the picker skipping the second photo import and opening a different backup normally. Customer journal integration, comparing different backup revisions and the production restore flow remain open.

The iPhone simulator and an isolated Pixel 8 emulator running Android 15 passed the Files walkthrough. On both, the first restore verified four entries and two photos after reopening the practice database. Selecting the same encrypted file again displayed the duplicate-backup message. The usual Pixel 8 emulator's package service failed during installation, so Android verification used a fresh test installation with onboarding marked complete.

### Reviewing a revised practice backup

After restoring the original sample with **Keep both**, select the matching revised file from Files during the same practice session. The screen displays the current device text beside the revised backup text. **Keep my device version** dismisses the review. **Keep both versions** creates one additional entry that references the two existing photos. A receipt in the same transaction prevents a repeated import. If the device entry changes during review, the screen asks the user to select the file again.

The native test helper can generate a matching pair for mobile testing. Run the compiled helper with `--write-mobile-revision-pair <new-directory>`. It creates `Original.bin` and `Revised.bin` and prints their shared practice recovery code. Both files contain generated entries and photos. The regular sample exporter still produces the original version.

The host integration test used both encrypted files and a temporary SQLite database. It verified the live device text, rejection of a different original, rollback after an interrupted write, preservation of unrelated files, and exactly five entries and two referenced photos after confirmation and reopen. Automated screen tests cover both decisions. The Android debug build and the iPhone simulator build succeeded. The dedicated iPhone simulator and an isolated Android 15 Pixel 8 emulator both passed the Files walkthrough. On each platform, the screen displayed the two versions, preserved the device version on request, added the revised copy on confirmation, and recognized the same revised file when selected again. This exercise covers one changed text entry with identical photos. The next checkpoint extends this exercise to revisions that change a photo.

### Keeping both versions when a practice photo changes

The development Files flow recognises two more encrypted samples. One adds a third photo to the first entry. The other replaces its second photo. Both refer to the original backup and preserve the photo shared with the second entry. The preview identifies the change before asking what to keep. Choosing the device version discards the selection. Choosing both creates a separate entry and verifies the new photo before committing the entry, index and import receipt together.

The Mac integration test uses actual encrypted files and a temporary SQLite database. It checks both variants after reopen, verifies that existing records retain their original bytes and references, and repeats each import. An interrupted database commit may leave one encrypted photo in practice storage. A retry verifies and reuses it. The test also corrupts that staged file and confirms that the restore rejects it without changing the records. Both mobile development builds compiled. On the dedicated iPhone simulator and an isolated Android 15 Pixel 8 emulator, Files opened each encrypted revision. Both screens accepted both choices and recognised each completed revision on repeat selection. Android used software graphics after the host graphics configuration left the app window invisible. The release app still needs its customer-data restore integration.

### Reconnecting photos across a journal backup

The Files practice import now uses the archive path in each journal photo block to find its staged image. Several blocks can reference one photo, even when their block IDs differ. The resolver checks that each image appears in its owning entry and that every staged file matches one inventory item. Unit tests cover 300 generated entries, reordered image inventories, entries without images, and invalid or missing references.

The native Files exercise still imports known samples. The native reader now returns the complete photo list for each supported practice archive. It reopens each encrypted image and verifies the bytes before returning its asset ID, local filename, size and digest. The same list drives the restore for original and revised samples. Repeated restores reuse verified images.

The host integration test restored samples containing two and three images, reversed the order of the returned list, and checked that missing, duplicate and mismatched evidence left the database untouched. The native reader now also accepts a practice format that carries its own entry manifest and image list. Preview checks the manifest against the authenticated image bytes before showing counts. Confirm uses the encrypted copy retained during preview. A host integration test previewed an empty journal and restored both a text-only journal and a 300-entry journal with three shared photos into fresh local test databases. It reopened each restored database and checked the entries and indexes. It also checked rejection of incomplete frames, trailing bytes and mismatched image hashes. The iOS simulator and Android Play debug builds compiled.

The development screen now offers **Save a custom sample**. The tester chooses 0–300 generated entries, saves the recovery code, then chooses a location in Files. An empty or one-entry sample contains no photos. Larger samples contain three photos and can share an image across entries. The native writer and reader passed round-trip tests at 0, 1, 2, 37 and 300 entries, including rejection of an incorrect recovery code. The dedicated iPhone simulator and an isolated Android 15 Pixel 8 emulator each saved a 300-entry backup through Files, selected the same file, previewed 300 entries and three photos, and confirmed the restore. Journal reopened the practice database and verified the restored records and photos on both platforms. The Android test used a fresh installation with onboarding marked complete.

The development backup screen now offers **Check local journal counts**. On request it builds the V1 backup in memory from the device’s local records. It shows counts for active journal entries, reflections and prayers, photo references in those records’ journal blocks, and validation warnings. A reference count says how many times entries mention a photo. Checking the underlying image files is a separate step.

The reader enumerates supported record keys, reads up to 128 at a time, and requires two consecutive observations with matching keys and contents plus a final key-list check. It retries a changing journal and reports an incomplete read if the observations still differ. It rejects unreadable canonical records without logging their text. Automated tests cover 300 entries, a saved edit between reads, a late insertion, an incomplete batch, damaged records, tombstones and sensitive keys. All 62 focused tests passed. The counts action also passed through the development screen on the dedicated iPhone simulator and an isolated Android 15 Pixel 8. This is a read-only preview. A production export also needs a consistent view of photo files and any journal edits that occur while preparing the archive.

Next, resolve each photo reference to a verified local image and carry the entries and images into the encrypted file writer. Test reopening that file with the recovery code on both platforms before enabling customer backup.

### Local photo availability on iOS and Android — 2026-11-19

**Check local journal counts** now opens referenced photo files from the app’s image-picker folder and reads them in bounded chunks. It checks the file signature against its JPEG or PNG extension. A shared reference counts toward each entry’s reference total, while its file is read once. The screen reports counts of readable, missing, unsupported, unreadable and oversized files. This development check reads active journal, reflection and prayer blocks. Other reference types, including photo-library identifiers and encrypted restore-object paths, still need their own readers.

The native reader passed fixture checks on the Pixel 8 emulator and the dedicated iPhone simulator, including a missing image, a symbolic link, a mismatched file signature and a file over budget. The eight backup test suites passed (63 tests). File readability is a point-in-time result. The next export increment needs to capture the exact bytes being encrypted, associate them with their entries, and reopen the resulting archive with the recovery code. Customer export remains pending.

### Capturing the photo referenced by a backup entry

The development screen can prepare an in-memory list of photos from journal, reflection, and prayer blocks. It reads each distinct picker file once and records its byte length and SHA-256 digest. Entries that share a photo use the same portable file reference. A missing or changed file prevents a successful check.

The practice writer reads generated photos from disk, compares the captured bytes with their expected digests, and uses those same bytes in the encrypted archive. Tests on the iPhone simulator and Pixel emulator reopened the practice archive, detected a same-size replacement and a missing image, and verified that a failed save preserved the previous archive. The native reader also rejected a replacement during an open read. Eight JavaScript backup suites passed with 65 tests.

### 2026-11-19 — Verify an encrypted journal saved to Files

The development backup screen now saves local journal records and supported picker photos through Files. On the iPhone simulator, the saved file reopened with its recovery code and passed the app’s manifest and photo checks. A separate fresh iPhone simulator verified another export using the native reader. On Android and iOS, the native tests opened archives from the other platform and rejected an incorrect code, truncated data, altered ciphertext and trailing bytes. The focused JavaScript checks cover cancellation, retry and verification without reading local journal records.

On 2026-11-20, the Pixel 8 development build saved an encrypted backup to Downloads through Android Files. Selecting the same document with the recovery code returned six verified records and zero photos. Photo coverage for this checkpoint comes from the separate native archive tests.

### 2026-11-20 — Preview a saved backup before restoring

Opening a saved journal with its recovery code now shows the date, record counts by category, number of distinct photos and their combined size. The preview checks restore mappings and ties each photo to an entry. Eight focused JavaScript suites passed with 68 tests. The tests include a device with no readable journal inventory, an empty backup, an older record that restore would skip and a photo reference missing from the file.

A fresh iPhone simulator opened a generated encrypted file in Files with its recovery code. The preview correctly showed one reflection and one 68-byte photo and closed successfully. Only the onboarding flag was preconfigured on this test installation.

The Pixel 8 emulator opened the same encrypted file from Downloads through Android Files. The preview showed one reflection and one 68-byte photo, matching the iPhone result. Closing the preview returned to the backup controls.

Next, stage the verified entries and photos in an isolated test journal. Verify that confirming the restore reproduces the entries and photos after a restart before enabling it for customers.

### 2026-11-20 — Restore a device-format snapshot to an isolated journal

The host integration test writes an encrypted backup with two reflections referencing one PNG. It removes the source photo, stages the authenticated photo under a new local name and restores both entries and their date index into an isolated SQLite database. After the archive is removed and the database connection is closed, fresh processes verify the saved text, both references and every byte of the recovered image. A wrong recovery code and damage to the final encrypted frame both leave the test staging directory absent. A missing staged photo or an incorrect digest fails before database writes.

The separate one-reflection file previously previewed on iPhone and Pixel also passed a host check against its expected manifest and original 68-byte PNG. The host uses generated data, SQLite and fixture encryption for staged objects. The next device test is to confirm a restore in the app, restart it and check the isolated journal on iOS and Android.

To repeat the host integration test on macOS with libsodium available through pkg-config, run these commands from the repository root.

```sh
restore_scratch=$(mktemp -d)
clang++ -std=c++17 scripts/test-journal-local-restore.cpp $(pkg-config --cflags --libs libsodium) -lz -o "$restore_scratch/restore"
JOURNAL_SNAPSHOT_HOST="$restore_scratch/restore" ./node_modules/.bin/jest --runInBand --coverage=false --testMatch='**/*.integration.ts' --runTestsByPath src/dev/__tests__/journalLocalSnapshotRestore.integration.ts
```

### 2026-11-20 — Reopen a restored Files sample after restarting Journal

The development Files screen can restore the checked-in `scripts/fixtures/journal-backup/JournalRestoreSample.bin` to an isolated SQLCipher test journal. Its public practice recovery code is `12233445566778899aabbccddeeff001`. The confirmation appears only when the authenticated manifest and photo match this fixture. One transaction writes the reflection, its date index and its photo. Repeating the restore produces the same result.

The previous preview sample preserved a PNG with an invalid checksum. The new fixture contains a valid 85-byte checkerboard PNG. After a full app restart, the device check retrieves the device-held key, reopens the test journal, verifies the reflection and its date index, compares every photo byte and waits for the image to display.

The iPhone simulator and Pixel 8 emulator each opened the fixture through the system file picker, confirmed the restore, terminated and relaunched Journal, and displayed the verified photo from the reopened database. The host integration suite passed both tests, including a missing photo and a repeat restore. Three focused Jest suites passed 31 tests. Both mobile development builds compiled.

The next step is to stage variable-size photos from authenticated backups in bounded chunks and verify a restore into an empty isolated journal. Customer restores still require production storage and recovery integration.

### 2026-11-20 — Restore a text-only backup and a backup with two photos

The development Files screen accepts two more practice backups for an isolated SQLCipher journal. Both have one reflection. `JournalRestoreText.bin` has no photos. `JournalRestorePhotos.bin` contains two PNGs totalling 110,947 bytes, including a photo larger than a single 32 KiB chunk. Both use the public practice recovery code above. Selecting either file and tapping **Restore and verify practice journal** checks its contents before committing. Selecting the same file again verifies the saved records and photo bytes.

Four host integration tests and 31 focused regression tests passed. The host tests independently hashed the saved photos after reopening the database. An interrupted read after the first photo, a missing end marker, and an incorrect photo digest each rolled back the transaction. An existing entry in a nonempty destination survived a refused restore. Both mobile development builds compiled. The iPhone simulator and a clean Android API 35 emulator each restored both fixtures through their system file pickers. After terminating and relaunching the app, both platforms also verified the two-photo journal against the original backup. The original Pixel emulator showed a system responsiveness dialog before reaching the restore screen.

Customer restore remains gated on the production storage choice and integration with the live journal. The next recovery check is an app process interruption during a multi-chunk restore, followed by reopening and retrying on the device.

### 2026-11-20 — Close Journal while restoring a practice photo

The test used a dedicated encrypted database on each development device. Before the restore, each database contained a single test value. The Mac decoded the encrypted two-photo fixture with the native archive reader and supplied its frames to the app's restore function. The test paused the next read after the app had inserted and read back the first 32 KiB of the larger photo, while the transaction was still open.

On the iPhone simulator, terminating and reopening Journal preserved the original test value. None of the restore tables survived the interruption. Retrying restored two photos (110,947 bytes in five chunks). After closing and reopening the database, replay verified the saved records and photo bytes against the fixture.

On the Pixel 8 emulator, Android force-stopped Journal after the first 32 KiB of the larger photo had been written and read back. An offline Android test runner reopened the same encrypted database through the installed Journal debug build. It found the original test value and zero restore tables. The retry restored both photos (110,947 bytes in five chunks). The runner then closed and reopened the database and verified the saved records and photo bytes against the practice backup.

Both platforms have passed this interruption check. The next implementation decision is how a customer restore will write to the live journal and recover safely on startup.

### 2026-11-20 — Compare a selected backup with this phone

In the development Files preview, **Compare with this device** reads the local journal, reflection and prayer records and compares them with the verified backup. The preview shows counts for matching records, records found only in the backup or on the device, and incoming records that need review. Backup-only deletion records have their own count. Changed entries, moved entries and two IDs occupying the same journal slot require review. Matching photo blocks are compared by their file digest, length and media type so a new archive filename alone does not count as an edit. The comparison displays counts and leaves the live journal untouched.

Eight automated backup suites passed 68 tests. Repeating the comparison after changing photo bytes moved the record from matching to review. An unreadable photo cleared the previous counts. The iPhone simulator opened the two-photo fixture through Files and displayed all four comparison counts. The first Android attempt stopped at the emulator lock screen. The completed Android check is recorded below. The restore screen still writes only to an isolated practice journal. The next step toward customer restore is a production storage adapter that can protect concurrent edits and recover an interrupted write at startup. Phase 5 remains at **95%**, with weighted overall progress at **32.7%**.

### 2026-11-20 — Verify the Android backup comparison preserves a local entry

On a clean Pixel 8 emulator running Android 15 (API 35), Journal opened the encrypted two-photo practice backup from Downloads through Android Files. The phone started with one distinct synthetic reflection. **Compare with this device** reported 0 matching entries, 1 only in the backup, 1 only on the device and 0 needing review.

After force-stopping Journal, a direct check of the emulator’s persisted reflection records found exactly the original record, with the same key and identical contents. The backup reflection had not been inserted. All eight focused backup test suites passed (68 tests). This completes the comparison preview check on both mobile platforms. Phase 5 remains at **95%**, with weighted overall progress at **32.7%**. The next milestone is to protect edits made during a customer restore and verify recovery on startup using the production storage adapter.

### 2026-11-20 — Preserve concurrent local saves while reading a backup

The canonical journal, reflection, prayer and time-block storage methods now take turns with the backup inventory read in a single app process. An edit submitted while the inventory is being read can finish once the read completes or fails. Photo hashing and archive processing happen after that read releases the queue. The encrypted practice database has a separate queue for its own records.

Regression tests reproduced three failures before the change: two reflections saved on the same day left only one visible in the date index, two saves to the same check-in created different IDs, and two updates could count one answered prayer twice. All three now pass. Tests also cover overlapping time-block edits, an edit during a successful or failed backup read, and an edit queued during rollback using the real recovery function with in-memory test storage. The rollback restored the original entry and its index before the queued edit saved its new content.

All 134 focused tests and four host restore integration tests passed. The host tests reopen practice data in fresh processes. Real journal writes still use the existing device storage. An edit waiting in memory requires the app process to stay alive until the save completes. Before enabling customer restore, cover the other backed-up writers (including drafts, reviews and settings), check the destination again at confirmation, and verify startup recovery before accepting edits on each platform. Phase 5 remains at **95%** and weighted overall progress at **32.7%**.

### 2026-11-20 — Preserve drafts, reviews and preferences during a backup read

Prayer, session-note, guided-reflection and routine draft saves and clears now share the backup reader’s queue. Review creation, updates, completion and deletion use the same queue, including changes to the list of reviews by period. Local profile and journal preferences, review settings, onboarding setup and the Scripture sequence start date also participate.

Tests paused the backup read while a draft was cleared, a weekly review completed and a reminder time changed. A successful inventory captured all three earlier values. After either a successful or failed read, the next inventory reflected all three edits. Overlapping requests for the same review returned one ID, and requests for different weeks kept both weeks in the list. Routine autosave tests covered clearing before a pending timer fired, typing while a draft was loading, and reopening a different day after clearing a draft.

Verification included 137 focused tests and four host restore tests using practice data. The repository-wide run reproduced the same 35 failing tests across 21 suites as the prior checkpoint. Phase 5 remains at **95%** and weighted overall progress at **32.7%**. Remaining work includes Bible study sessions, routine progress, Gospel content and older storage paths, followed by a destination check at confirmation and startup recovery tests on iOS and Android against the customer storage adapter. Queued edits are durable once their device save completes.

### 2026-11-20 — Keep Bible studies and linked prayers consistent during backup

The backup reader now takes turns with Bible study saves and deletions, routine progress updates, Gospel saves and writes to older journal and reflection records. If a cloud read returns after the user edits an older entry, the newer local save takes precedence. A failed cloud read also preserves the local reflection.

A regression test paused a Bible study save after its prayer had been written and before the session recorded the link. The backup waited and captured the completed study, reflection and prayer together. Repeating the save from a stale screen produced one prayer. Deleting the study preserved that prayer, and a delayed save could not recreate the deleted study. Other tests verified that Gospel contacts, routine steps and older records survive an overlapping successful or failed backup read.

Verification included 189 focused tests and four host restore tests in fresh processes. The full suite reproduced the previous 35 failing tests across 21 suites. TypeScript reported the same 734 diagnostics. This checkpoint covers concurrent operations while the app is running. The next milestone is to recheck the device journal when the user confirms a restore, then verify recovery after closing and reopening the app on both platforms with synthetic entries in the real storage path. Customer restore is still limited to the practice destination. Phase 5 remains at **95%** and weighted overall progress at **32.7%**.

### 2026-11-20 — Protect edits made after a restore preview

Confirmation now checks the exact keys and values reviewed under the same queue used to apply the restore. If a journal entry was edited, added or deleted, confirmation stops before the first write and requires another preview. A confirmation can be used once. The practice journal’s Keep both flow uses this check.

On the iPhone 17 Pro Max simulator and Pixel 8 emulator, a development exercise used isolated practice keys in the same AsyncStorage implementation as local entries. On each device, an edit invalidated the first preview. After a fresh preview, the app was terminated after the replacement entry was saved and before restore verification. On relaunch, the startup check recovered the most recent saved edit, verified its date index, and checked that the rollback records were gone before opening Journal.

The 194 focused tests and seven host restore and photo-transfer integration tests passed. The full suite passed 1,553 tests and reproduced the same 35 failures in 21 suites. TypeScript reported 734 diagnostics, matching the previous count. Phase 5 remains at **95%** and weighted overall progress at **32.7%**. Customer restore remains in development. The next checkpoint is to verify recovery for larger journals on device storage, including insufficient space, before connecting restore to customer entries. No manual Supabase or device action is needed for that work.

### 2026-11-20 — Recover a larger journal after storage writes fail

The local restore executor divides large rollback copies into small storage records, reads every part back before replacing entries, and verifies the length and checksum when reopening. Existing single-record recovery copies still work. Recovery writes only missing or changed original values. If cleanup stops after a verified restore, reopening removes the leftover parts and preserves the completed restore.

| Device check | iPhone 17 Pro Max simulator | Pixel 8 emulator |
| --- | --- | --- |
| Fail a write while preparing a rollback copy for 96 practice entries with 2.25 MiB of text | All original values and the index matched | All original values and the index matched |
| Save one replacement, fail further writes through rollback, terminate Journal, then reopen with writes available | All 96 originals and the index matched, with no recovery records left | All 96 originals and the index matched, with no recovery records left |

Both checks used isolated practice entries in native AsyncStorage. Storage exhaustion was simulated at the write boundary. The mobile checks cover a multi-megabyte text journal. Photos were covered separately in earlier practice restores. The 199 focused tests and seven host integration tests passed. The repository-wide run passed 1,558 tests and reproduced the same 35 failures in 21 suites. TypeScript reproduced the same 734 diagnostics.

Phase 5 remains at **95%**, with weighted overall progress at **32.7%**. Next, connect startup recovery to the normal Journal launch path behind a development switch and verify that editors wait for recovery, including when storage is still full after reopening. Customer-facing restore remains pending.

### 2026-11-20 — Recover before opening the journal in development builds

Opening Journal now checks device storage for an interrupted restore before loading the editors. An ordinary launch with no recovery records inspects key names only. If recovery fails, the user can free space and retry, or close Journal and reopen it later. The recovery records persist across attempts.

The iPhone simulator and Pixel 8 emulator each reopened Journal with simulated storage exhaustion. Tapping Retry kept the editors closed. After a second process restart, releasing the simulated limit recovered all 96 isolated practice entries and their index on both platforms.

An automated test recovered the original entry through the device storage adapter without a practice marker and preserved an unrelated record. Another test verified that repeated retries kept the editors closed while storage writes failed. The 201 focused tests and seven host integration tests passed. The full suite passed 1,560 tests and reproduced the same 35 failures in 21 suites. The TypeScript diagnostics matched the previous 734.

Phase 5 is estimated at **96%** and weighted overall progress at **32.8%**. The next step is to connect the existing encrypted export and recovery-code flow to Account & Data in development builds and verify that a saved file reopens with its code.

### 2026-11-20 — Local backup in Account & Data

Development builds show **Save encrypted backup** and **Restore from backup** together under More → Account & Data. Both actions work while signed out. Saving asks the user to keep the recovery code before choosing a file. Checking the file opens a read-only summary of the records and photos it contains. Practice restore actions are behind a separate development control.

The iPhone simulator saved its backup in Files, and the Pixel 8 emulator saved its backup in Downloads. Each reopened its own file through the system file picker and displayed the verification message after the recovery code was entered. On a simulator containing web-linked journal photos, export stopped before creating a partial file. The screen now explains which kind of photo prevents export. Local JPEG and PNG attachments are supported. Audio is excluded and disclosed before saving.

The 203 focused tests passed, including checks for a web-linked photo and an unreadable file. The full suite passed 1,562 tests and reproduced the previous 35 failures in 21 suites. Phase 5 remains at **96%** and weighted overall progress at **32.8%**. The next implementation step is a development-only restore review and explicit confirmation before applying a verified file to the journal. Before releasing export, resolve how users with existing web-linked photos can keep a usable backup.

### 2026-11-20 · Review individual entries in a local backup

In the development build, open **More → Account & Data → Restore from backup**, choose the encrypted file, and compare it with the device. Tap a group with entries to review five at a time. Each version shows its source, entry type, date, and available title or text excerpt. The review identifies changed photos, deletion marks, entries that moved, and another entry occupying the same journal slot. If two device records are involved, both appear. Closing the preview discards the comparison.

Both the iPhone simulator and Pixel 8 emulator opened the encrypted two-photo fixture from Files, displayed the backup-only entry group and returned to the summary. The iPhone also passed the empty comparison. The 204 focused tests passed. The full suite passed 1,563 tests and reproduced the same 35 failures as the previous checkpoint. TypeScript reproduced the same 734 diagnostics.

This checkpoint covers journal entries, prayers and reflections. The next step is explicit confirmation that adds missing entries while preserving device edits, including a fresh comparison if the journal changes after review. Phase 5 remains estimated at **96%**, with weighted overall delivery at **32.8%**.

### 2026-11-20 · Confirm missing entries on this device

In development builds, open **More → Account & Data → Restore from backup**, choose an encrypted file, then tap **Compare with this device**. The review shows which backup-only journal entries, prayers and reflections can be added. **Add missing entries** opens a confirmation with the count. Cancelling returns to the comparison. Confirming writes the missing records and appends their IDs to the corresponding device indexes. Entries with attached photos or account data are identified individually and held for later.

Confirmation rechecks the device values that produced the review under the journal's shared write queue. A newer edit requires a fresh comparison. The write uses the existing recovery snapshot and interruption markers. Device edits, occupied journal slots, deletion records, settings and unrelated journal sections are preserved.

The automated screen test covers cancellation, an edit between review and confirmation, rollback after the first record write, preserving existing index order, and reopening the same file without adding duplicates. All 205 focused tests passed. The full suite passed 1,564 tests and reproduced the previous 35 failures. TypeScript reproduced the previous 734 diagnostics. On the iPhone simulator and Pixel 8 emulator, Journal added one synthetic reflection from Files. After closing and reopening Journal on each device, selecting the same backup showed one matching entry.

Phase 5 is estimated at **96%**, with weighted overall delivery at **32.8%**. The next step is to restore a missing entry and its attached photos together, with recovery covering the files and the entry.

### 2026-11-20 · Add a missing reflection and its photos together

The development Files preview now offers **Add missing entries to practice journal** for supported practice backups. It checks the destination for existing records, copies the photos used by eligible missing entries, and appends those entries to the journal index. The encrypted database commits the entries, index and photo chunks together. Reusing an existing photo requires its stored chunks to match the backup.

On the development Mac, the restore process was terminated after its first photo write and again after writing the reflection. In both cases the original reflection and index survived, and the incomplete addition was absent. Retrying added one reflection and two photos. Both restored photos matched the backup byte for byte by SHA-256. A later edit to the reflection survived a second restore.

Both the iPhone simulator and the Pixel 8 emulator added the reflection and two photos through their Files pickers. After closing and reopening Journal on the iPhone, the same backup added zero entries and zero photos. All five restore integration tests and all 27 backup screen tests passed. The full Jest suite passed 1,564 tests and reproduced the same 35 failures in 21 suites as the previous checkpoint. The local TypeScript check reported the same 336 diagnostics against this change and a clean copy of the preceding commit using the installed dependencies.

Phase 5 remains estimated at **96%**, with weighted delivery at **32.8%**. The encrypted practice journal is separate from the journal people write in. Customer photo entries remain held in the regular restore review. The next release dependency is a supported encrypted storage provider and a way for the normal journal editor to reopen restored photos.

### 2026-11-20 · Reopen the two-photo reflection in Journal’s photo viewer

After adding the two-photo Files practice backup, **Development backup tools → Open restored photo reflection** opens the existing encrypted practice database with its saved device key. It reads the reflection and both image references in one transaction and reconstructs each image in memory. A missing chunk stops the preview. The screen uses the same expandable photo component as the saved reflection and its editor. This checkpoint covers the two known practice images. Customer attachments still require durable storage, support for larger images, and a migration for existing journals.

The iPhone simulator reopened the reflection after restarting Journal. Both photos appeared and expanded. On the Pixel, Android reported a startup timeout before the viewer opened. Verification of this new viewer on Android is pending. A host integration test opened a separate database connection, matched the displayed bytes of each photo to its original SHA-256 digest, and rejected a missing chunk. All five restore integration tests and 28 backup screen tests passed. The full Jest run passed 1,565 tests and reproduced 35 failures in 21 suites. The TypeScript diagnostics matched the preceding checkpoint.

Phase 5 remains estimated at **96%**, with weighted delivery at **32.8%**. OP-SQLite 19.0.5 was still the latest published version when checked. Its bundled OpenSSL 3.6 has reached end of support on both platforms. Next, evaluate a supported encrypted storage build and verify durable image references through a real editor save and reopen before enabling customer photo restore. [OpenSSL end-of-life announcement](https://openssl-library.org/post/2026-11-01-eol34-36/)

### 2026-11-20 · Preserve restored photos through reflection edits

The normal reflection editor now queues its lookup, merge and save together. Two overlapping edits to different fields can now retain both changes. An integration test opens the real two-photo backup in a practice database, edits the first caption through the editor’s block preparation and save mutation, and submits a title change alongside it. It retries the restore, opens a fresh database connection and verifies the title, caption, version, both original image digests and the neighbouring reflection. The test substitutes the editor’s storage transport and does not exercise its on-device editing controls.

All five restore integration tests and 49 focused tests passed. The full suite passed 1,565 tests and retained the previous 35 failures. The TypeScript output matched the preceding checkpoint. Phase 5 is estimated at **96%**, with **32.8%** weighted delivery. Remaining work includes device editor coverage, a supported encrypted storage build and migration for existing customer photos.

### 2026-11-20 · Verify that each restored photo loads

The development backup screen now reports the native image result for each of the two restored practice photos. A successful load requires positive image dimensions. Expanding a photo alone cannot mark it as loaded. Tests cover a successful load, a failed image, missing dimensions, expansion of both photos and clearing the results when the practice viewer closes.

All 75 focused backup-screen and shared journal UI tests passed. The TypeScript check produced the same diagnostics as the preceding Git revision when both ran with the same configuration. The Pixel reached Journal’s home and More screens before Android’s System UI stopped responding to gestures. Its visual check is still open. The previous iPhone visual check passed. Phase 5 remains estimated at **96%** and weighted delivery at **32.8%**.

### 2026-11-20 · Keep each restored photo’s caption independent

Editing the first photo in an older two-photo reflection could also change the second caption because both blocks lacked an ID. The reflection editor now assigns distinct IDs when opening an entry or recovering a draft. Existing unique IDs and column references are preserved. Saving the entry persists the repaired IDs.

The Pixel 8 reopened the encrypted practice reflection and reported that both images loaded after expansion. On the iPhone simulator and a separate Android test emulator, two verified copies of the fixture images were placed in each app’s local files and the original ID-less blocks were opened through Moments. After editing the first caption, saving, terminating Journal and reopening the same reflection, the first caption persisted, the second stayed blank, and both photo files matched their original SHA-256 hashes. The restore integration test also checks both captions and both image hashes after reopening the practice database.

Phase 5 remains estimated at **96%**, with weighted delivery at **32.8%**. All 81 focused and integration tests passed. The TypeScript check reproduced the 736 existing diagnostics with no additions. The next release task is validating a supported encrypted storage build on both platforms. Migration of existing customer photo references is also pending.

## 2026-11-20 — Encrypted database compatibility across provider versions

On an arm64 iPhone simulator and Pixel 8 emulator, the candidate opened a database created by the current provider, rolled back one edit and saved another. After the process closed, both providers reopened the edited file. Each emulator also read the other platform’s edited file. The tests used a public fixture key and synthetic content. See the [native test recipe and release criteria](journal-cloud-encrypted-storage-and-recovery-plan.md#native-provider-compatibility-check-on-2026-11-20).

Phase 3 is estimated at **30%**, Phase 5 at **96%**, and weighted progress at **33.0%**. The next task is to link the candidate into isolated release builds and verify which provider the packaged app actually loads. No user action or Supabase SQL is required for that test.

## 2026-11-20 — Journal Release packages reopen encrypted storage

The isolated iOS Release simulator app and Android Play Release APK for arm64 both reported SQLCipher 4.19.0 community and OpenSSL 3.5.9 through Journal’s OP-SQLite interface. Each returned `created` on a clean installation and `reopened` after process termination and relaunch, with the saved value intact. Inspection of both packaged binaries agreed with the runtime result. The test used a synthetic screen in the Journal native app. The normal entry point and shipping dependencies are unchanged. [Build and verification recipe](journal-cloud-encrypted-storage-and-recovery-plan.md#test-the-provider-inside-the-journal-release-package)

Phase 3 is estimated at **32%**, Phase 5 at **96%**, and weighted delivery at **33.2%**. Next, produce reproducible provider artifacts for the iPhone device target and the remaining Android architectures and inspect the distribution binaries. Physical-device and existing-data migration checks follow. No user action or manual SQL is required before preparing those artifacts.

## 2026-11-20 — Encrypted storage provider built for every mobile target

The candidate OpenSSL 3.5.9 archives link for arm64 iPhones, arm64 and x86_64 iOS simulators, and all four architectures listed in the Android app build. The Android link checks include 16 KB memory-page alignment. The next release checks are to package the candidate in the iPhone device build and the full Android bundle, inspect those packages, and exercise encrypted save and reopen on physical hardware. The shipping dependency gate continues to reject the current OpenSSL 3.6 configuration. [Build and verification instructions](journal-cloud-encrypted-storage-and-recovery-plan.md#build-the-mobile-openssl-provider-archives)

Phase 3 is estimated at **34%**, Phase 5 at **96%**, and weighted delivery at **33.5%**. No manual SQL or user action is needed for packaging. Hardware testing requires accessible test devices.

## 2026-11-20 — Candidate verified inside the iPhone archive and Play bundle

The iPhone Release archive linked the expected embedded device framework. Every Android ABI in the Play Release bundle contained the candidate provider in OP-SQLite. All five binaries passed inspection using the normal Journal app entry point. These local packages used test build settings. The next check is an encrypted save and reopen across process termination on physical iPhone and Android test devices. [Package inspection and build settings](journal-cloud-encrypted-storage-and-recovery-plan.md#inspect-the-iphone-archive-and-full-play-bundle)

Phase 3 is estimated at **36%**, Phase 5 at **96%**, and weighted delivery at **33.7%**. Prepare dedicated test devices for the hardware checks. No Supabase SQL is required.

### November 25, 2026 — Startup restore on a physical iPhone Duo

The tester confirmed that the Debug build fills the unfolded display and reported that the startup restore check passed after closing and reopening Journal. The check used a disposable encrypted journal and verified that startup recovery restored its original entry and cleared the rollback records. The next iPhone hardware check is to save and reopen an encrypted record with the isolated Release build and confirm that it reports OpenSSL 3.5.9.

For the hardware test, the archived iPhone Release binary passed inspection again. A disposable copy received the release test entry compiled to Hermes bytecode version 99. Its OpenSSL framework matched the archived SHA-256 before development signing. The test copy was signed as `app.journal.sifia.storageqa` and installed alongside Journal on the physical Duo. Its first launch reported `created`. After process termination and relaunch, it reported `reopened` and verified the original sample value. Both runs reported SQLCipher 4.19.0 community and OpenSSL 3.5.9. The same signed test app then passed on a physical iPhone 15 Pro Max. Its first-launch report showed `created`, and its report after process termination and relaunch showed `reopened`. Both reported the same SQLCipher and OpenSSL versions as the Duo. This completes the two-phone iOS storage check. The Android release candidate passed save and reopen on the arm64 API 35 emulator. The physical Android check is deferred until a tester has a phone available. Independent local backup and restore work can continue.

### November 25, 2026 — Locate a photo that blocks local backup

In the development build, **More → Account & Data → Save encrypted backup** identifies the first photo that prevents export by entry type, entry date and photo number. The message distinguishes a web link, a missing file, an unsupported format or location, an unreadable file and the archive limits. The save screen keeps the recovery code available for retry. The file picker opens only after every referenced photo passes preparation. Automatic migration of existing photo references remains open.

### November 25, 2026 — Replace an unavailable photo in its original block

Saved photo blocks now show **Photo unavailable** when the device cannot load the image. In the editor, **Retry photo** reloads it and **Choose replacement photo** opens the existing camera/library picker. Cancelling preserves the original reference. Choosing a replacement updates the image URI on that block and preserves its caption and position.

The native archive test reopened a completed encrypted backup and verified both image hashes after removing both source files. This covers recovery of bytes already included in a backup. New attachments still use picker storage. Copying photos into the encrypted local vault at attachment time and migrating readable older copies are pending. Phase 5 remains at its previous estimate of **96%**. This increment has automated coverage only.

### November 25, 2026 — Retain newly attached development photos

In a development build the shared journal camera/library picker saves each supported JPEG or PNG (up to 16 MiB) in a private encrypted directory before passing its reference to the editor. The entry holds a stable photo ID that survives cache clearing. The device key is stored in Keychain or Android's protected credential storage. The durable file uses authenticated encryption and is excluded from automatic OS backup. Journal verifies it when opening a photo and can regenerate a disposable display copy in its private cache. The encrypted backup and Session Notes PDF export resolve that same reference. A failed import leaves the previous photo and caption available to the editor.

The synthetic native check removes the picker file, compares the recovered bytes, and exports and verifies a complete encrypted snapshot. It also checks that a wrong key, truncated ciphertext, and a file with an invalid image signature fail. The native check passed on the arm64 Pixel 8 emulator and the iPhone 18 Pro Max simulator. All 87 focused tests passed, including the editor’s successful and failed attachment paths. The Android Play debug build and full arm64 iOS simulator debug build both passed. The repository-wide TypeScript check still reports 736 diagnostics. Existing entries that already point at temporary files still need migration. Before enabling this in the release picker, verify attachment and replacement through the installed app and implement cleanup of encrypted copies after cancelled edits or removal of the last reference. Journal Cloud photo upload and recovery remain pending. Phase 5 stays at the recorded **96%** pending those checks.

### November 25, 2026 — Photo selection through the installed editor

The iOS picker now waits for the photo source sheet to finish closing before opening Photos. Android keeps its timer for devices that omit the dismissal callback. The shared UI and managed-photo suites passed all 55 focused tests, including a check that each platform launches the picker once.

In an isolated iPhone simulator, Session Notes opened the native Photos picker with two sample images in the library. The picker stayed on **Loading…** until cancelled. The isolated Android emulator became unresponsive before reaching its picker. Attachment and replacement through the installed editors remain unverified. The next check is to attach a sample, reopen the note after removing the source image, and replace an unavailable photo while preserving its caption and position. Phase 5 remains at **96%**.

### November 25, 2026 — Recovering a photo and choosing its replacement

A read-only lookup for an unavailable photo could coincide with saving its replacement. If the device key was missing, the save inherited the lookup's failure. Attachments now share an in-progress key creation, while an earlier read-only lookup can finish independently. Both picker and storage suites passed, including the new overlap regression (56 tests total).

On the Mac, the app's native photo storage code encrypted two real sample PNGs. For each image the check removed the synthetic original and the temporary picker copy, reopened the encrypted file in a fresh process, and verified the recovered PNG against the original SHA-256. On the iPhone simulator the sample Session Notes draft reopened, but the library did not reach a selectable photo during the retry. The full installed-editor check, including the saved caption and block position after replacement, remains open on both platforms. Phase 5 remains at **96%**.

### November 25, 2026 — Android gallery-source removal and preview retry

On an isolated Android API 35 emulator, a native test program read two generated PNGs from Android MediaStore into picker files and retained them using Journal's photo storage implementation. For each photo it moved the gallery original out of Pictures, removed the picker copy, and ran a fresh process to recover the image. Both recovered files matched their original SHA-256. The test restored the gallery fixtures afterward. It used a test key and exercised the storage layer directly.

The restored-photo preview now reports a failed encrypted read to the restore screen. A successful retry reports the loaded image after decoding. All 90 tests across the shared editor UI, managed storage and local backup screen suites passed.

The installed Android debug build reached onboarding, where Android repeatedly showed an unresponsive-app dialog. The test stopped before the editor opened. Selecting, reopening and replacing a photo through the installed editor remains an open check. Phase 5 remains at **96%**.

### November 25, 2026 — Session Notes draft recovery after photo replacement

The new Session Notes screen tests exercise both platform paths. They open an existing note with text on either side of a missing photo, cancel a replacement, then select another photo and close the editor. After reopening, the editor resolves the replacement reference from the saved draft. The draft retains the same block ID, caption and neighboring text in the original order. The tests run the screen, source sheet and draft persistence code with simulated native selection, storage and image loading. All 62 focused tests passed.

The isolated iOS 26.3.1 simulator installed and launched Journal after importing two sample images. Xcode could not establish its UI automation connection. Selecting a gallery image, deleting its original and visually checking the reopened note in an installed app are still pending on iOS and Android. Phase 5 remains at **96%**.

### November 25, 2026 — Keeping same-day Session Notes separate

Opening a specific saved Session Note now loads only its own editor draft. Saving or deleting that note preserves the unfinished note for the same date and session type. When the date-based editor resumes a newer unsaved note, saving creates a separate record with its own photos. Three new screen tests cover these paths. All 65 tests across the four focused suites passed.

Phase 5 remains at **96%**. The isolated iPhone simulator showed a black screen on the installed-app retry. Gallery deletion and visual confirmation after reopening the installed editor remain pending on iOS and Android.

### November 25, 2026 — iOS decoded-photo recovery

On the isolated iPhone simulator, Journal’s native photo-storage code retained an original and a replacement PNG. After removing each synthetic source file and its picker copy, a fresh process recovered the image from encrypted local storage. Both PNGs matched their source bytes. In a second run, iOS ImageIO and Core Graphics decoded and drew each recovered image. Each 80 × 60 image matched the pixel hash of its own original, and the two fixtures had distinct pixel hashes.

This check used synthetic source files and a test key. The installed editor and system Photos picker were outside its scope. The iOS editor launch did not reach Metro during this retry. The installed-editor check for gallery deletion, reopening, caption and block order remains pending on iOS and Android. Phase 5 remains at **96%**.

### November 25, 2026 — iPhone photo attachment alert

A tester saw the JPEG/PNG size warning immediately after selecting a photo. The picker displayed the same warning for every save failure. It now checks for the installed native photo saver before opening the device keychain and distinguishes an unavailable key, an unreadable selection and an oversized file. A failed save keeps the existing draft intact. All 72 focused storage, picker, Session Note and draft tests passed. The Xcode 27.1 development build installed on the physical iPhone 15 Pro Max. The tester confirmed that the selected screenshot remained visible after saving and reopening the Session Note on that phone. The tester then moved the disposable screenshot to Recently Deleted in Apple Photos, fully closed Journal, and confirmed the photo was still visible in the same Session Note after relaunch on the iPhone 15 Pro Max. This verifies local display in the development build. The Android editor check and the replacement-photo checks for caption and block order remain open. Phase 5 remains at **96%**.

### November 25, 2026 — Android Session Note after gallery deletion

On an isolated Android API 35 emulator, the installed development build saved a Session Note with a captioned image from the system photo picker. With Journal stopped, the test removed the selected image from the gallery and moved the picker's temporary copy aside. After relaunch, opening the saved note from Moments displayed the original red-orange image and its caption. Journal recreated the temporary image with the same SHA-256 digest as the copy set aside.

The gallery-deletion check has now passed on the physical iPhone 15 Pro Max and the Android emulator. Phase 5 remains at **96%**. The next installed-editor check is replacing a missing photo and verifying that its caption and position between text blocks survive saving and reopening. Cloud restore requires separate verification.

### November 25, 2026 — Android Session Note photo replacement

On the Android API 35 emulator, a saved Session Note contained two photos. The second photo had a caption and distinct text blocks immediately above and below it. With Journal closed, the test moved aside only that photo's encrypted file and picker copy. In the installed editor, **Choose replacement photo** opened Android's picker. Replacing the missing blue image with a red-orange image and saving preserved its caption, both neighboring text blocks and the first photo. After a full app restart, the same note reopened from Moments with the replacement visible in the same position.

The reader previously continued showing the older note when returning directly from the editor. It now reloads the saved record when it regains focus. The immediate return and the full restart both displayed the saved replacement. All 75 tests in the five focused suites passed. Phase 5 remains at **96%**. The equivalent installed iOS replacement check is pending.

### November 25, 2026 — iOS Session Note photo replacement

On a dedicated iOS 26.3 simulator, an existing test note contained an unavailable photo between two text blocks. The tester chose a red-orange PNG through the iOS Photos picker. The saved reader immediately showed the replacement with its original caption. After terminating and relaunching Journal, opening the note from Moments displayed the same image, caption and surrounding text in order. The stored record retained its note ID and all three block IDs and referenced a new encrypted attachment on disk.

The first simulator build lacked an application identifier entitlement, and iOS denied Keychain access with error `-34018`. Rebuilding with normal Xcode simulator signing allowed the same picker operation to succeed. A regression test now checks that the open reader picks up a saved replacement when returning from the editor. All 106 tests in five focused suites passed.

The installed Session Note replacement check has passed on both platforms. Phase 5 remains at **96%**. The next local check is exporting the replaced photo and restoring it into an isolated destination with its caption and block order intact.

### November 25, 2026 — Session Note photo in an encrypted local backup

The Session Note editor saves blocks in serialized note content. The exporter previously visited only metadata blocks and could omit the image bytes. Export, inspection, comparison and practice restore now use both block locations. An older archive containing only a local image reference fails photo validation. A fresh export from a device that still holds the photo can include it.

An isolated test on two iOS simulators used the replacement selected in the editor. The source app resolved its encrypted local attachment and verified the export. The native snapshot writer saved one note and one photo. Only the encrypted archive was copied to the destination. A test driver read this specific synthetic archive with the native reader and supplied the verified frames to Journal’s practice SQLCipher restore. After terminating and relaunching the destination app with the archive and frames unavailable, the restored 1,119 image bytes matched the source SHA-256. The note ID, three block IDs, caption and text on either side matched.

Phase 5 remains at **96%**. The customer-facing restore still holds photo entries for a future step. The next platform check is the equivalent encrypted transfer on Android. The iOS run covered the restore components in a fresh installation using a test driver. The normal Files-to-Moments restore for photo entries and Journal Cloud recovery still require their own checks.

### November 25, 2026 — Android Session Note photo backup and reopen

On an isolated Android 35 emulator, the app saved an encrypted backup of the Session Note with the replacement photo through Android Files. A fresh installation on a second emulator opened the backup through Files. The ordinary restore preview found both photos and held the note for review. A test driver then passed the verified archive contents to the practice restore. After a full app restart with the archive moved out of Downloads and the test input unavailable, both recovered photos matched the source bytes. The note ID, all four block IDs, both captions and the surrounding text matched. Both source images contained the same red-orange pixels, so the IDs and captions distinguish the two positions in this check.

The isolated photo backup and reopen check has passed on iOS and Android. Phase 5 remains at **96%**. Next is restoring a verified photo note from Files into the user's regular Moments list, including recovery from an interrupted restore. Journal Cloud recovery requires separate verification.

### November 25, 2026 — Restore a missing Session Note using photos already on the device

The development restore now compares each attachment with encrypted photos referenced by unlinked entries on the device. A match requires the same media type, byte count and SHA-256 digest. Confirm checks the local bytes again before adding the missing entry and updating its normal journal index. If any attachment lacks a match, the entire entry stays in the preview for a later restore.

Editing an offline Session Note marks it pending and increments its version. Restore recognizes that state for an edited entry without account, user or server IDs and writes the recovered entry as local. A second comparison recognizes the same note. Entries carrying account or server IDs still require ownership verification.

On a disposable Android emulator, a test driver opened the editor-generated archive through Android Files and confirmed the regular restore using an existing encrypted copy of the matching picture. After a second comparison and a full app restart with the archive and temporary image moved aside, the normal reflection index contained one restored note and the existing entry. The two restored photo blocks retained their captions, positions and image bytes. After the test installation completed its one-time development setup, the restore was repeated and the app relaunched with its ordinary interface. Opening the note from Moments showed both photo controls, both captions and the surrounding text in order. Both blocks used the same picture in this device check. The automated regression also uses two distinct pictures and tests rollback after a partial write, retry, changed photo bytes and account restrictions.

Phase 5 remains at **96%**. Importing photos available only inside the backup into the regular journal on a fresh phone remains open, including interruption and retry on both platforms.

### Restoring photos that exist only in the backup (2026-11-25)

In the development build, confirming an eligible missing local note can now recover its JPEG or PNG pictures (up to 16 MiB each) from the selected encrypted backup. Comparison shows which entries are ready before writing. Restore checks the photo bytes against the backup and encrypts them with the destination device’s key before adding the note. If interrupted, reopening the backup and confirming again can reuse completed encrypted copies. Account-linked entries still require ownership verification.

The two-process native tests passed on an iPhone simulator and an Android emulator using two distinct pictures, including an interrupted import, a retry and a byte-for-byte check of the recovered pictures. Four focused JavaScript suites passed (53 tests). Both mobile debug builds compiled.

Installed test builds on a new iPhone simulator and a new Android emulator each opened the synthetic backup through the system Files picker. Each started with an empty journal. After restarting Journal, each found one note in regular reflection storage, checked the captions, order and image bytes, and loaded both pictures again. The installed-app fixture uses one picture in two blocks. Each test used a small test screen and the app’s regular restore code. The ordinary Account & Data → restore → Moments walkthrough and same-platform release-build backup recovery are now verified on both platforms, as listed below. The **96%** figure is retained as a historical estimate; it does not mean those walkthroughs are still pending.

#### Phase 5 progress toward release

The 96% figure is a historical implementation estimate. It has no checklist that assigns a percentage point to an individual test. Track the remaining work by what a Journal user can actually do.

| Milestone for photos found only in the backup | Verified platforms |
| --- | --- |
| Restore the missing note and reopen Journal with both pictures, captions and order intact using the installed test screen | 2 of 2 |
| Recover from an interrupted import and retry in the native restore tests | 2 of 2 |
| Start in More → Account & Data, restore through Files, then open the recovered note from Moments on a fresh installation | 2 of 2. Passed on the Android emulator and iPhone simulator. |
| Repeat that customer workflow in a release build | 2 of 2 verified (100%). Passed on the Android emulator and iPhone simulator with local backup enabled. |
| Save a new encrypted backup through the release app and recover it on a fresh installation of the same platform | 2 of 2 verified (100%). Passed on iPhone simulators and an Android emulator. |

On a fresh Android emulator, a signed-out user opened **More → Account & Data → Restore from backup**, chose the encrypted file in Downloads, compared it, and confirmed one missing entry. After a full app restart, Moments opened the recovered Session Note and displayed both photo controls, both captions and the intervening text in their original order.

On November 26, the signed-out iPhone simulator opened the same archive from Files. The preview showed one reflection and two photo attachments. After comparison and confirmation, Journal reported one entry added. After terminating and relaunching the app, the restored note opened from Moments. Its reader displayed both photo controls, the original captions and the text blocks in the expected order. Both walkthroughs used development builds.

The November 26 release candidate checks for an interrupted local restore before opening Moments or an editor. If recovery needs another attempt, the user can retry after unlocking the device or freeing storage. The internal Android build enables the Files workflow with `-PjournalLocalBackupPreview=true`. The iOS Release simulator build uses the compiler definition `JOURNAL_LOCAL_BACKUP_PREVIEW=1`. The ordinary release configuration defaults this preview off. Practice actions are available in development builds only.

Both signed-out release candidates restored the test archive through the system file picker. On iOS the preview showed one reflection and two photo attachments. Comparison found one missing entry and no conflicts. Journal confirmed one addition. After terminating and relaunching Journal on each platform, the restored note opened from Moments with both photo controls, captions and surrounding text in the expected order. This walkthrough used one test image in two blocks. The four focused restore suites passed 67 checks, and the native checks passed 19.

The iOS release app then saved a new encrypted file through **Save encrypted backup**. The 4,137-byte `Journal Backup.bin` had the same SHA-256 digest on the source and fresh destination simulators. The native archive reader opened the destination copy with the recovery code generated for that export. It verified both 184-byte photo blocks against the original fixture’s image digest. The fresh iPhone simulator opened that file through Files, displayed two attached photos (368 bytes), and confirmed one missing entry added. After terminating and relaunching Journal, the note opened from Moments with both photo controls, both captions and the surrounding text in order.

A fresh installation on a disposable Android emulator opened that same iPhone export from Downloads with its recovery code. Journal confirmed one missing entry added. After closing and reopening the release app, the note in Moments displayed the two photo controls, captions and text in their original order.

The Android release then saved its own 5,292-byte encrypted backup through the system file picker. The native reader verified both photo digests before reinstall. A fresh installation of the same release on the disposable emulator opened that Android-created backup from Downloads with its own recovery code and added one missing note. After restarting the app, Moments displayed both photo controls, both captions and the intervening text in order. All three new-file walkthroughs used the signed-out app with local backup enabled for release testing.

#### What the local backup can recover today

The release preview in More → Account & Data uses the same export and comparison paths on both platforms. The table describes the action available to the user after opening a file with its recovery code.

| Content on this device | In the encrypted file | Current restore action |
| --- | --- | --- |
| Journal entries, reflections (including Session Notes), prayers | Records and supported local JPEG/PNG attachments from their photo blocks | Compare with the device and add eligible missing local entries. Keep existing edits. Account-linked entries are held for verification. |
| Bible study sessions | Study progress, passage and references to the reflection and optional prayer | Compare sessions. Add a missing session when its linked local records match or can be recovered in the same transaction. Existing studies keep their progress. |
| Morning and evening routine progress | Completion, steps, dates and references to journal entries, reflections and prayers | Compare progress by routine and day. Add missing progress if every linked entry matches or can be restored with it. Keep existing device progress when it differs. |
| Weekly, Monthly, Quarterly, Year End and Begin Year Reviews | Draft or completed Review, answers, saved stage, bookmarks and prayer recap | Add a missing Review when its period is available and its linked local entries match or can be restored. A conflicting Review stays on the device. Verified in automated tests. |
| Standalone Open Prayer, CAST prayer, prayer request and prayer for someone drafts | Draft writing, date, saved step and tracking choices | Compare by prayer type and day. Add a missing draft and keep any existing device version. The regular prayer editor can resume the writing. |
| Unfinished response to a local prayer request | Response text and the request details saved by the editor | Add the response when its original local request matches or can be restored alongside it. Keep a response with an unverifiable request in the file. |
| Unfinished guided reflections | Reflection path, day, saved step, answers and supported note blocks | Add a missing draft and reopen it in the regular editor. Existing drafts keep their writing. Drafts with unsupported media or unrecognised content stay in the file for review. |
| Unfinished Session Notes | Writing, supported note blocks, type, day and saved step | Restore a missing standalone draft or an edit whose original local note matches or is restored with it. Preserve competing device writing. Drafts with photos, recordings or invalid blocks stay in the file. |
| Unfinished morning and evening routine steps | Four morning draft formats and four evening draft formats | Add a missing draft when its step has no saved result. Keep competing device writing. To-do edits linked to existing entries and drafts for completed steps stay in the file. |
| Prayer drafts linked to playbook activities | Open Prayer, CAST, prayer request and prayer for someone | With the user's explicit choice, recover the writing as a standalone draft when the prayer type and day have a free slot. Keep ambiguous or conflicting drafts in the archive. The copy omits the activity link and completion state. |
| Other activity-linked drafts, supported Gospel records, selected profile/preferences and review settings | Supported records and settings | Show counts. These sections stay in the file. |
| Recognised older journal records and reflection logs | Original compatibility records | Show the older-record count and retain them in the file. |
| Audio recordings | Audio file bytes are excluded | The file cannot recover a recording. |
| Account credentials, device registration, pending sync queues and time-block caches | Excluded from the backup inventory | Restoring a file does not sign a user in or replay pending sync operations. |

The save screen discloses the file-only categories before the user chooses a destination. Restore groups the actual contents by what can be compared and what stays in the file. A backup containing only settings or older records can be inspected and closed. The remaining local-backup work includes restoring file-only authored records through the regular journal, including supported writing drafts. Public release remains gated.

The automated Bible Study restore check creates a study with the regular editor storage functions, saves an observation and a prayer, and backs it up. After restore, the regular study and prayer readers reopen the original writing. The check covers studies with and without a prayer, a matching link already on the device, edited or deleted records, a missing or account-linked prayer, interrupted writes, retry, and a device change between comparison and confirmation. An unfinished study resumes through the regular Bible Study reader. A completed study appears in the Moments data source and stays completed. Restore preserves an existing latest-study pointer. All 96 focused checks across nine suites passed. On November 26 the Android Play release build with the local-backup preview enabled opened an encrypted synthetic backup from Downloads through Account & Data. Comparison offered three missing entries. After confirmation and a full process restart, Moments opened John 1:5 and displayed the original observation and prayer on their respective tabs. On the iPhone simulator release build with the preview enabled, Files opened the encrypted study archive. Journal showed one reflection, one prayer and one Bible study, then confirmed three additions. After terminating and relaunching Journal, Moments showed John 1:5 with the original observation and a separate Open Prayer card with the original prayer text. The pre-existing Session Note was still visible. The Bible Study release walkthrough is verified on 2 of 2 platforms (100%).

On November 26 the automated routine walkthrough recovered six records through the Account & Data restore logic. A completed morning routine reopened with both to-dos. An unfinished evening routine reopened with its reflection and prayer. Tests also covered partial writes and retry, edits after preview, conflicting progress, and missing, mismatched, deleted or account-linked entries. All 87 tests across the six focused suites passed. The release builds with local backup enabled passed the routine Files walkthrough on both platforms (2 of 2, 100%). Both opened the same encrypted test archive through Account & Data, reported six missing records, and confirmed six additions. After a full app restart, the Android emulator compared its journal with the archive and showed six matches. Its Today screen also displayed the recovered evening prayer. On the iPhone simulator, all six persisted records matched the archive, including both to-do references, the evening reflection and prayer references, the dates, completed steps and completion flags. This verifies local routine recovery.

On November 26 the automated Account & Data restore tests recovered all five Review types. The regular Review reader’s storage functions reopened the answers, saved stage, bookmarks and prayer recap. The tests exercised an interruption during index writing followed by rollback and retry. They also checked same-period conflicts, edits made after preview and missing or changed bookmark targets. All 80 focused checks passed across seven suites. In the Android release preview, Account & Data opened the encrypted file from Downloads and confirmed four additions. After Journal restarted, the Weekly Review reader displayed the original answer, scripture note and prayer. Reopening the same archive and choosing Compare with this device reported four matches, including the unfinished Monthly Review. The iOS release preview opened the same file and showed two Reviews, one reflection and one prayer. It reported four missing entries and zero conflicts, then confirmed four additions. After closing and reopening Journal, all four stored records matched the archive, including the Weekly Review’s answers and bookmarks and the Monthly draft’s saved stage. Both Reviews were present in their respective indexes. The saved Reviews restore walkthrough passed on both release previews (2 of 2 platforms, 100%).

On November 26 all 107 focused tests across ten suites passed, including restore coverage for four standalone prayer draft formats. The Open Prayer editor displayed restored writing and saved a further edit in a US Pacific timezone. The tests also verified rollback after a partial write, retry, repeat restore and protection of writing added after preview. Context-dependent drafts stay in the backup until their original prayer or activity can be verified. On November 27, both installed release previews restored all four standalone prayer drafts through Account & Data and confirmed four additions. After the iPhone simulator relaunched Journal, all four saved drafts matched the archive field for field. After the Android emulator relaunched Journal, comparison with the same four records showed four matches, zero records present only in the backup and zero needing review. The local prayer draft restore walkthrough passed on 2 of 2 platforms (100%).

On November 27 the local restore preview gained support for unfinished replies to a prayer request. Automated tests opened the recovered reply in the regular prayer editor from both request formats used by the app. The editor displayed the request and saved continued writing. The tests covered restoring a request and reply together, adding a reply to an existing matching request, rollback and retry, and preserving a request edited after preview. A missing, deleted, account-linked or conflicting request keeps the draft in the archive. The iPhone simulator and Android emulator release previews both restored a synthetic prayer request and its unfinished reply from an encrypted file through Account & Data. After restarting Journal on each platform, Prayers → Continue writing reopened the regular editor with the expected person, original request and unfinished reply. This local restore walkthrough passed on 2 of 2 platforms.

On November 27 automated restore tests recovered an unfinished guided reflection, reopened its saved step in the regular editor and saved a further edit. All 49 Account & Data restore tests passed, including checks for edits made after comparison, unsupported media, unknown paths and unreadable answers. The Android release preview imported the encrypted practice file through Account & Data. After Journal restarted, the regular editor resumed “Something is bothering me” on step 2 of 8 and displayed both the original answer and note. On the iPhone simulator, Files opened the same archive. Journal found one missing draft and added it after confirmation. After a full app restart, Today → Open a guided reflection → Something is bothering me reopened step 2 of 8 with the saved answer and note. The guided draft walkthrough passed on both platforms (2 of 2, 100%).

On November 27 the seven focused restore, storage and editor suites passed 98 checks. They cover independent drafts on the same day, record-linked edits, interrupted writes and retry, repeat restore, device edits after comparison, missing or changed original notes, and unsupported media. Selecting Meeting in the ordinary Session Notes picker resumed its saved writing while preserving the Sermon draft. On the Android release preview, Account & Data imported the encrypted practice archive. After a full app restart, Add → Session Notes → Meeting opened “Planning meeting” and displayed the original “Meet on Friday” block. On the iPhone simulator, Files opened the same encrypted archive. The preview showed one Session Note draft, one entry only in the backup and zero conflicts. After confirmation, Journal reported one addition. After a full app restart, Add → Session Notes → Meeting reopened “Planning meeting” at the writing step with “Meet on Friday” in its editable block. The Session Note draft release walkthrough passed on both platforms (2 of 2, 100%).

On November 27 all eight routine draft formats passed automated restore checks. Morning covers Underneath it, Carry it, Today’s focus and To-dos. Evening covers Gratitude, Today’s win, Looking forward and Wisdom. The tests cover interrupted writes, retry, repeat comparison and edits made after preview. The to-do editor preserves a restored list when its saved-entry lookup returns empty. All 93 checks passed across six focused suites. In the iPhone simulator release preview, Account & Data opened the encrypted routine draft file and confirmed two additions. After restarting Journal, both the Underneath it text and the Gratitude list matched the archive. The Android release preview restored the same two drafts. After a cold start, comparing the archive showed two matching entries and zero needing review. The encrypted-file walkthrough passed on both release previews (2 of 2 platforms).

Activity-linked prayer recovery passed 92 automated checks across five focused suites. They cover all four prayer formats, explicit opt-in and confirmation, ambiguous or occupied slots, edits after comparison, interrupted writes, retry and reopening a restored Open Prayer in its regular editor. On the iPhone simulator and Android emulator, the release previews each opened the encrypted four-draft archive through Files. On each platform, selecting standalone recovery and confirming produced four additions. This completes the release-preview import check on both platforms. The next local restore category is Gospel writing.

## November 27 — first Journal Cloud recovery test

The next milestone is a signed-in test user uploading one synthetic text entry on one installation and recovering the same entry on another. Group the remaining local file-restore categories into a later batch. This milestone uses the existing encrypted snapshot format and an isolated test database on the receiving device. It requires a test account and a separately held recovery code.

1. **Storage preflight reviewed.** The manual result showed row-level security enabled on both storage tables, four object policies scoped to avatars, zero bucket policies, and an available rehearsal bucket name.
2. **Hosted storage setup confirmed.** The user ran [02-setup.sql](manual-sql/journal-cloud-rehearsal/02-setup.sql). The result confirmed a private bucket, a 16,384-byte limit, the single allowed MIME type `application/octet-stream`, and the rehearsal policies `INSERT` and `SELECT`. The hosted test results appear below. The two-account Storage check passed.
3. On the source debug installation, sign in to the designated test account and open **More → Account & Data → local backup → Development backup tools**. Prepare a practice entry, keep its recovery code privately, and upload. The app checks the stored bytes before reporting success. Keep this screen until upload is verified so retries use the same ciphertext.
4. On a second debug installation signed in to the same account, enter the recovery code under **Development backup tools** and choose **Recover practice entry from cloud**. Compare its reopened entry identifier to the source. The test reopens the isolated database, verifies the record and index, and removes that test database.

The iOS simulator and Android Play debug builds compiled. Sixty focused app tests passed, and a separate host integration test recovered the native encrypted archive in a fresh process, restored it into an empty database, and reopened its entry and index. A wrong recovery code, corruption, truncation and trailing bytes were rejected. The storage adapter tests used a simulated service. On November 27, 2026, the app’s practice methods ran on two authenticated debug installations through the local React Native debugger. The iPhone simulator uploaded one synthetic encrypted entry to hosted Supabase Storage and verified its bytes by downloading it. A separate Android emulator downloaded the archive, decrypted it, restored and reopened the local database, verified its index, and returned the same entry identifier as iOS. Android could read the archive before local sign-out. A signed-out request for the same path returned no file, and Storage reported “Object not found.” This run covered the app methods directly. The customer-facing purchase and automatic backup flows require separate testing.

On November 27 a second synthetic account signed in through the public Supabase client. The owner downloaded the encrypted fixture before and after the other account requested that exact object. The second account received a Storage 404 and the two owner downloads matched byte for byte. The synthetic Auth account is retained temporarily for the rollback-only billing fixtures in the next manual step.

The manual [upload entitlement check](manual-sql/journal-cloud-upload/01-upload-eligibility.sql) returned `upload_eligibility_function_exists: true`. It checks the signed-in owner's production entitlement. Customer uploads still require device authorization, space reservation and snapshot verification.

The manual [quota reservation script](manual-sql/journal-cloud-upload/02-reserve-quota.sql) returned `quota_reservation_function_exists: true`. Its transaction includes checks for retries, capacity, unpaid access, and rollback of test records before commit.

The two-session quota check passed in Supabase. [Request A](manual-sql/journal-cloud-upload/03a-quota-race.sql) observed B blocked on its reservation. [Request B](manual-sql/journal-cloud-upload/03b-quota-race.sql) rejected the extra byte, accepted the original snapshot retry at full capacity, verified exactly one reservation and removed the rehearsal rows.

The manual [snapshot preparation script](manual-sql/journal-cloud-upload/04-prepare-snapshot.sql) returned `snapshot_preparation_function_exists: true`. The transaction checks an identical retry, altered manifests, changed devices, revocation and paid access before commit.

**Device proof.** The local server verifier uses Web Crypto ECDSA P-256/SHA-256. The signed UTF-8 message is a compact JSON array containing the operation and version, deployment audience, authenticated owner UUID, challenge UUID, snapshot UUID, ciphertext byte count and lowercase hexadecimal encrypted manifest digest. The key fingerprint is SHA-256 of the 65-byte uncompressed public point. The signature is a 64-byte r/s pair. An independent Node signer and Web Crypto verifier passed the valid case and rejected 11 invalid requests. The local server endpoint derives the owner from Supabase Auth and the audience from server configuration. [W3C Web Crypto specification](https://www.w3.org/TR/webcrypto/#ecdsa)

The manual [device challenge script](manual-sql/journal-cloud-upload/05-device-challenge.sql) returned `device_challenge_functions_exist: true`. The transaction checks replay, expiration, revocation, use by another device and retry quota before it commits.

The local [backup request handler](../supabase/functions/_shared/journalCloudPrepareHandler.ts) verifies the user's session and the device signature before requesting a reservation. Fifteen HTTP test scenarios with simulated Auth and database responses passed. The handler also passed strict TypeScript checking. A signed-in mobile preparation and an encrypted file upload still await verification.

The first Step 06 attempt reported SQLSTATE `42501` while setting the JWT subject. Revision 2 passes the server-verified owner through private preparation and quota functions. The existing private function signatures still derive the owner from the caller’s session. The rehearsal uses a temporary challenge and checks unpaid access, owner binding and replay without changing JWT settings. The user confirmed the revised script returned `snapshot_request_bridge_installed: true`.

The manual [Step 06 rehearsal](manual-sql/journal-cloud-upload/06-prepare-request.sql) checked role permissions, rejected unpaid access and a challenge presented for another owner, reserved ten bytes for the rehearsal account, rejected reuse of its challenge, and checked cleanup before committing the functions.

The hosted `journal-cloud-prepare` Edge Function is active at version 1 with gateway JWT verification enabled. An HTTPS POST without credentials returned HTTP 401. The SQL rehearsal and this HTTP check cover separate parts of the flow. The signed-in iOS result is recorded below.


The development builds now sign a synthetic snapshot preparation request with a device-generated P-256 key. Both platform builds compiled. Nine focused checks passed across the practice storage and signed preparation suites, including independent signature verification and stable snapshot identity on retry. The signed-in iOS QA simulator prepared a synthetic entry and displayed its public fingerprint. Manual [07a enrollment](manual-sql/journal-cloud-upload/07a-enroll-practice-device.sql) pins that fingerprint to the designated test account for a 15-minute test with 16 KiB of quota available. After enrollment, use the same entry for both reservation attempts. [07b verification and cleanup](manual-sql/journal-cloud-upload/07b-verify-cleanup-practice.sql) reports the distinct snapshot count and reserved bytes and removes the temporary records. The user confirmed enrollment and the signed-in iOS simulator submitted the same prepared entry twice. Each request finished with “Reservation confirmed for 1646 encrypted bytes.” The user ran 07b and reported one distinct snapshot, 1,646 reserved bytes and a true single-reservation check. The transaction removed the temporary entitlement, device and quota records. The Pixel 8 emulator signed in to the dedicated QA account, prepared its own synthetic entry and returned public key fingerprint `2f4bc351fb425ccf83469b295959ce1b004945140e05356c536cba6faa5d99ef` from Android Keystore. The user confirmed Pixel enrollment. The Pixel submitted its prepared entry twice through the signed reservation endpoint. Each attempt displayed “Reservation confirmed for 1646 encrypted bytes.” The user ran Pixel-specific 07b. The database reported one distinct snapshot, 1,646 reserved bytes, and a successful single-reservation check. The transaction cleaned up the Pixel fixture. The Android copies of 07a and 07b use this fingerprint in place of the iOS value; the guards are identical. Completing the signed retry rehearsal on both platforms brings the delivery estimates to 19% for Phase 8 and 35.6% overall. This checkpoint is local on main, pending commit and push.

### Store a signed practice backup

The operator ran [Step 08](manual-sql/journal-cloud-upload/08-create-private-practice-bucket.sql) and verified the private bucket `journal-cloud-signed-practice` with a 16,384-byte limit per file. The signed upload function is deployed. A hosted request without a session returned HTTP 401. The development builds compiled on both platforms and the mobile rehearsal suites passed ten tests. Eight local upload scenarios with simulated services checked the stored bytes, retry behavior and rejection paths.

After the operator renewed the Pixel’s temporary access, the emulator uploaded the prepared entry and reported “Storage verified 1646 encrypted bytes.” A second submission of the same entry returned the same byte count after the first status was cleared. The operator ran the read-only [Step 09 storage and quota check](manual-sql/journal-cloud-upload/09-verify-signed-file.sql). It reported one reservation, one stored file, 1,646 reserved bytes and a match. Using the operator Storage API, we retrieved the encrypted object and passed it to the separate iOS QA simulator. The simulator authenticated it with the practice recovery code, restored it into an empty encrypted database, reopened the entry and its index, and matched the source token from the Pixel. The operator confirmed [Step 10](manual-sql/journal-cloud-upload/10-authorize-practice-download.sql) installed download authorization. The new QA endpoint checks the device signature and the reserved file’s length and digest. The receiving app verifies the encrypted bytes and uses the recovery code locally. Both platform builds compiled. The receiving iOS simulator confirmed its QA account, public fingerprint and native signing after the build. [Step 11](manual-sql/journal-cloud-upload/11-enroll-practice-receiver.sql) enrolls that simulator and opens the existing test entitlement for 15 minutes. The operator confirmed Step 11. The receiving simulator used Journal’s signed download method and recovery code, restored the hosted snapshot into an isolated encrypted database, reopened its entry and index, and returned the exact source token from the Pixel.

### Recover two versions of the same practice record

The iOS simulator saved a second encrypted snapshot with the same synthetic record ID and recovery code and new text. Both immutable snapshots were 1,646 bytes. Journal then downloaded and reopened the newer snapshot followed by the original Pixel snapshot. Each returned its own expected content. These checks used the development app methods through the debugger on the QA simulator. The two snapshots are retained for the latest-version check.

The development restore screen now accepts a recovery code with the snapshot ID field empty. It signs a request for the newest stored backup. The server resolves the snapshot for the signed-in owner, reuses the enrolled-device authorization check, and verifies the bytes. An explicitly selected older backup uses the existing by-ID path. The mobile and server tests cover both paths. [Step 12](manual-sql/journal-cloud-upload/12-find-latest-practice-backup.sql) installs the database lookup, checks that it selects the known newer version and consumes the device challenge, and renews the synthetic account for the hosted app test. The operator confirmed Step 12, and the signed iOS app request recovered the exact newer entry with the snapshot ID omitted.

The iOS simulator then stored a third encrypted version (2,141 bytes) with a generated one-pixel PNG. A fresh signed request for the latest backup reopened the matching entry, date index, and photo in the isolated encrypted database. Host tests also checked the recovered image digest and compatibility with the earlier text-only format. The updated Android build installed on the Pixel emulator. On that emulator the native reader decrypted the exact iOS archive and matched the original entry and PNG digest. The subsequent Step 14 window covered in-app recovery over the hosted endpoint.

The development restore screen can now request up to ten prior backups and select one by date. Listing uses a signed device challenge and returns only version IDs, dates and sizes. A separate signed download restores the chosen version with the user's recovery code. Local signing, response and authorization checks passed. [Step 13](manual-sql/journal-cloud-upload/13-list-practice-backups.sql) installs the service-only history lookup and checks the three existing practice versions in the shared database. The operator confirmed Step 13. The enrolled iOS app listed three hosted backups and restored the selected middle version. Its recovered entry matched the expected older text.

### Interrupted cloud uploads · 2026-11-27

The development app saves the pending snapshot ID and encrypted bytes on the device before upload. After the server confirmed the existing 2,141-byte practice file, the test suppressed the acknowledgement seen by Journal and terminated the app. Following relaunch, Journal resumed with the stored ID and bytes, received confirmation for all 2,141 bytes and listed the same three versions. The simulator checks exercised Journal’s app methods through its debugger. Ten mobile tests passed, including retention of the pending upload after failure and removal after success.

[Step 14](manual-sql/journal-cloud-upload/14-verify-retry-and-renew-practice.sql) independently checks that the three encrypted files match their reservations and the quota reflects exactly 5,433 fixture bytes above the seeded baseline. On success it extends the marked practice account by 15 minutes for the Android in-app photo check. The Pixel is booted and unlocked. On a cold launch the practice client could initialize before the main app installed the URL polyfill. The Supabase client now imports the existing polyfill directly. After relaunch the Pixel signed in with its persisted session and reached the hosted device challenge. The operator confirmed both Step 14 results. The Pixel development app downloaded the latest iOS snapshot from the hosted endpoint, authenticated it locally and reopened the isolated encrypted database. The entry matched the source fixture, the date index pointed to it, and the stored photo matched the decrypted PNG. The Pixel also listed the three backups in descending order (2,141, 1,646 and 1,646 bytes) and restored the exact older entry from the middle version. Both checks invoked the app methods through Metro on the enrolled emulator.

The operator confirmed all three [Step 15 device-removal checks](manual-sql/journal-cloud-upload/15-verify-practice-device-removal.sql). The removed Pixel could neither download nor list backups with its outstanding challenge. The enrolled iPhone retained access to the same backup. The transaction rolled back the simulated removal.

### Cloud backup with a larger photo

The deployed practice handlers now accept a binary upload with a signed length and digest and can return verified binary downloads. The local test used the native archive writer to encrypt a generated 1600 × 1200 PNG with its journal entry. Simulated Auth, quota and Storage services transferred the 1,925,127-byte archive through both handlers. The native reader then matched the entry and all 1,921,848 PNG bytes. Separate checks rejected a wrong recovery code and truncation. The existing JSON transport still has its 16 KiB cap.

[Step 16](manual-sql/journal-cloud-upload/16-prepare-large-practice-photo.sql) raises the private rehearsal bucket’s per-file limit to 2 MiB, adjusts the marked account’s synthetic quota baseline, and permits the two service-only lookups to return backups of that size. The operator confirmed the 2 MiB limit. The enrolled iOS simulator uploaded the archive. Both the iOS simulator and the Pixel 8 emulator downloaded it using their own signed requests. Each received exactly the original bytes and listed four versions. The host reader authenticated the entry and matched the entire PNG from each download.

The iOS development app requested the latest hosted backup and restored the signed-off synthetic photo fixture into an isolated SQLCipher database. On reopen, Journal compared the entry, its index and every stored photo chunk with the authenticated archive. After the access window expired, the Pixel 8 emulator ran the same restore with the exact encrypted bytes previously downloaded by that emulator. Android also matched the entry, index and every photo chunk after closing and reopening its encrypted database. Both checks used development builds through Metro. The 2 MiB limit applies only to this practice bucket.

[Step 17](manual-sql/journal-cloud-upload/17-verify-large-practice-photo.sql) is a read-only check of the four files, their matching reservations and the quota balance for the marked practice account. The operator confirmed four practice files, 1,930,560 reserved bytes and a passing quota check. Each file matched its upload record and reservation.

The development app now commits each pending upload’s account, snapshot ID, encrypted bytes and transfer format together in a device-keyed SQLCipher database. It clears the matching row after server confirmation. It also resumes small backups queued by older builds. Nineteen focused tests passed, including a lost acknowledgement, an account switch and reopening the queue. On the original iOS simulator, Journal staged the 1,925,127-byte archive, missed a simulated acknowledgement, terminated, and relaunched. Using the saved queue alone, it retried with the original ID, length and digest. That retry left the archive queued for hosted verification.

[Step 18](manual-sql/journal-cloud-upload/18-renew-large-photo-retry.sql) reopened the marked practice account’s 15-minute window. The original iOS simulator resumed the queued upload after restart and received a hosted storage confirmation for the same snapshot ID and all 1,925,127 encrypted bytes. A separate signed read listed four distinct versions totaling 1,930,560 bytes. A download by the original snapshot ID matched the encrypted source byte for byte. The operator repeated read-only Step 17 after the hosted retry. Both runs reported four files and 1,930,560 reserved bytes. Retrying added zero files and zero quota bytes.

In the iOS simulator, Journal downloaded the latest practice photo backup, verified its encrypted bytes, restored it and reopened the local database. After a second app launch, exactly one of the four history records carried the device-local verification marker, matching the restored snapshot ID. The label is available in the development rehearsal.

### Trusted-device pairing rehearsal

Both practice phones sign the same short-lived approval, including the account, project and ordered pair of public keys. The development screen exchanges the new installation’s public key and the trusted installation’s approval. First-device setup for an empty vault and transfer of its encryption key still need implementation.

[Step 19](manual-sql/journal-cloud-upload/19-enroll-approved-practice-device.sql) passed in the hosted database. It tested admission, replay denial, a fresh approval for an existing active device, and denial for a revoked device. The test writes were rolled back. The practice-only Edge endpoint is deployed. The iOS simulator build, Android debug build, 22 focused app tests and 10 pairing-handler scenarios passed. The iOS simulator signed a fresh approval for the previously enrolled Pixel emulator. The deployed service confirmed the Pixel enrollment. Reusing that approval failed, and a fresh signed history read from the Pixel still listed four backups. First-time admission on a fresh installation remains a separate mobile test.

The native recovery rehearsal generates independent random 256-bit vault and recovery keys. A second host process used the recovery key to open the encrypted vault key and matched its fingerprint. The rehearsal rejected a different account, vault, key generation, recovery key, a truncated envelope and a one-bit change at every byte position. The macOS build passed with AddressSanitizer and UndefinedBehaviorSanitizer. The development backup tools now support creating a synthetic vault, confirming its separately saved code, and transferring its wrapped key. Two independently installed iOS simulator runtimes exercised the app’s recovery functions. The originating installation confirmed the grouped code. A fresh installation rejected a wrong code and reproduced the original vault-key fingerprint with the saved code. The 58 focused UI and backup tests passed, including the confirm-before-transfer path. Both native debug builds passed. In a second run, the Pixel 8 emulator rejected a wrong code and matched the iPhone-generated vault key using the saved code. The offline rehearsal uses a fixed synthetic owner. This first check covered key recovery. The restart check below adds device-protected persistence and an encrypted practice entry.

The iOS simulator and Pixel emulator each created a synthetic note with a unique ID. On each receiving device, Journal authenticated the encrypted entry and saved a fresh local key wrapper in OS-protected storage. Both devices rejected a modified entry, then reopened the original entry after the app process restarted without re-entering the recovery code. This rehearsal uses one local slot for the most recently imported practice entry. The check covered 26 focused automated tests, both native debug builds, the bridge and platform checks, and a host test under address and undefined-behavior sanitizers.

[Step 20](manual-sql/journal-cloud-upload/20-preflight-vault-recovery.sql) passed in the hosted database. The device table has its account and fingerprint primary key, Auth foreign key, revocation marker and challenge fields. The service role can execute enrollment, both client roles lack that permission, and the proposed recovery table and public function names were available.

[Step 21](manual-sql/journal-cloud-upload/21-practice-vault-recovery.sql) passed in the hosted siFia project. The practice account can store one immutable version-1 encrypted vault key. The manual SQL tests used a savepoint and rolled back their rows. The deployed recovery endpoint verifies the signed-in account and the device signature before saving or returning the wrapped key. Twelve handler cases passed with simulated services. Both debug apps built and the Pixel recovered the iPhone simulator’s key locally using the saved code. Changing the account prevented recovery. With the renewed access window, both native signers needed the recovery operation added to their practice allowlist. After rebuilding, the iPhone saved the encrypted vault key twice. The Pixel rejected an incorrect code and returned the matching vault ID using the saved code after verifying the recovered key fingerprint.

A third QA installation signed into the same account and initially could not read the wrapper, even with the correct code. The trusted iPhone approved its new device key. The new simulator then retrieved the hosted wrapper and recovered the same vault key. This checkpoint covers key recovery with a trusted device available. [Step 22](manual-sql/journal-cloud-upload/22-revoke-newly-paired-practice-device.sql) passed. After retirement, the third installation supplied the correct recovery code and the server denied its device challenge. Both original devices still recovered the same vault. This verifies denial of future server reads. Copies already downloaded to an installation have their own local lifecycle.

### Recovery with only the saved code

The original QA iPhone simulator used its saved code to open the existing encrypted key and confirm the vault fingerprint. It derived an Ed25519 public verifier scoped to the account, vault and key generation. The host regression checks a fixed independent reference vector and changes to the account, vault and code. The rebuilt iOS simulator and Pixel emulator also produced the expected verifier for that vector. [Step 23](manual-sql/journal-cloud-upload/23-register-practice-recovery-verifier.sql) pins the public verifier to that exact practice vault. The operator confirmed that the practice verifier was registered.

The separate replacement simulator signed in to the QA account and produced a valid recovery signature. The iOS and Android development builds include a recovery action for someone who has lost their trusted phone. The practice endpoint verifies the replacement installation’s signature and the recovery-code signature over the same request. Ten simulated HTTP cases cover both signatures and request binding. The normal enrolled-device read supports retry after a lost acknowledgment. The endpoint is deployed. [Step 24](manual-sql/journal-cloud-upload/24-practice-lost-device-enrollment.sql) checks the pinned verifier, candidate, vault, and expiry inside the enrollment transaction and consumes the one-time challenge. The manual database result passed. The new signed-in iPhone simulator rejected the wrong code, enrolled using the saved code without approval from the old phone, recovered the original vault fingerprint, and passed a subsequent signed read. It restored the existing 1,925,127-byte photo backup using its separate archive code. After process restart, the same backup still appeared as verified on that installation.

A new practice backup uses the vault key and snapshot ID to derive its archive key inside native code. The sender uploaded a 2,141-byte encrypted backup containing a PNG. The replacement iPhone simulator and Pixel emulator each downloaded this exact backup from the practice cloud, restored the entry and photo, reopened the encrypted database, and matched the restore history to its snapshot. Both used only the vault recovery code. Older practice archives and free local exports retain their archive-code format. This flow is verified in development builds.

The operator completed the first-device preflight and [Step 26](manual-sql/journal-cloud-upload/26-register-first-device.sql). The hosted database accepted an eligible synthetic account, preserved an exact retry, rejected an expired challenge and a competing device, and rolled back the test rows. The deployed endpoint admits only the designated confirmed QA account. An iPhone simulator and a Pixel emulator each produced a device signature and a recovery-code signature that the local server verifier accepted. After [Step 27](manual-sql/journal-cloud-upload/27-open-first-device-rehearsal.sql), the signed-in iPhone simulator registered the vault and confirmed the same vault ID after restarting. The Pixel received HTTP 403 when it attempted first-device setup for the same account. Two freshly signed reservations for the same 2,141-byte encrypted sample returned the same snapshot ID. The iPhone uploaded that sample twice. After [Step 28](manual-sql/journal-cloud-upload/28-first-phone-restore.sql), it downloaded the same ciphertext through the signed endpoint, decrypted it and verified the journal record and its linked PNG. The restore executor wrote both to a temporary encrypted database. Closing and reopening that database preserved the entry text, image bytes and journal index. This check used a synthetic entry in a development build. After Step 29 passed, the deployed upload handler confirmed the existing sample and a second independently encrypted 2,141-byte sample. Each retry returned its original snapshot ID. The iPhone simulator downloaded the second sample and reopened its entry and PNG from the encrypted test database. After Step 30 passed and the practice download handler was deployed, the simulator listed exactly two verified versions in newest-first order. It selected the older version from the returned list, downloaded the matching ciphertext, and restored and reopened the linked entry and PNG. This exercised the signed service from the app runtime. The first-phone practice screen now lists verified versions by date, accepts the saved recovery code and reports when the selected entry and photo have reopened. A component test covered selection, empty history and retry. The same service calls from the signed-in iPhone simulator listed two backups, restored the older entry and photo and confirmed its local verification marker. The Pixel emulator subsequently completed the same flow with its own confirmed account after [Step 31](manual-sql/journal-cloud-upload/31-open-android-first-phone.sql). Registration and upload retries succeeded. Hosted history returned two independently encrypted 2,141-byte versions, and the older entry and photo reopened with the local restore marker. These checks exercised app services in development builds. Customer rollout remains pending.

After [Step 32](manual-sql/journal-cloud-upload/32-bind-first-phone-download-to-verified-object.sql) passed, the Pixel restored the older verified file with its entry and PNG. The development practice screen now offers backup and resume for the registered first phone. A hosted Android rehearsal dropped the acknowledgment after the server stored a 2,141-byte encrypted backup. Retrying the queued upload brought history from two versions to three in total. The new entry and PNG reopened. This check exercised synthetic data on the emulator.

To repeat the native host check with libsodium installed via Homebrew, run these commands in the repository root. The pipe passes the synthetic recovery material directly between the two processes.

```sh
set -o pipefail
build_dir=$(mktemp -d)
c++ -std=c++17 -Wall -Wextra -Werror -fsanitize=address,undefined $(pkg-config --cflags libsodium) scripts/test-journal-vault-key-recovery.cpp $(pkg-config --libs libsodium) -o "$build_dir/check"
"$build_dir/check" create | "$build_dir/check" recover
```



### Subscriber recovery on a replacement phone — November 30

Step 70 prepares registration of a replacement phone for an existing vault during active service or the ordinary post-expiry recovery window. The server checks the signed-in owner and requires both the replacement device signature and a signature derived from the saved recovery code. The database compares the verifier with the original vault record before returning its encrypted key envelope. [Manual Step 70](manual-sql/journal-cloud-upload/70-recover-subscriber-device.sql)

The hosted Step 70 check passed. The deployed replacement endpoint required sign-in. Journal now offers recovery on a replacement phone for active subscribers and during the ordinary post-expiry restore window. The phone checks the original vault key using the saved recovery code before it marks setup complete. The code stays on the phone. Automated checks cover an interrupted response, a different vault, an invalid encrypted key and the restore-only screen. The two-simulator local Supabase check below has also recovered an encrypted note and photo on a fresh installation, including after restarting Journal. The separate hosted end-to-end check through the customer screens on a production-entitled subscriber remains open; the sandbox subscription does not authorize access to the production vault.

The Android and iOS simulator native components compiled. All 48 focused app checks passed. A local recovery test used separate signing keys for the original and replacement phones. The replacement selected an older backup, and the native archive reader recovered its note and verified all 1,921,848 photo bytes.

A native test on two iPhone simulators encrypted a synthetic note and PNG on the first simulator and restored the note and all 1,921,848 photo bytes on the second. Journal now loads the signed-in owner’s backup list as soon as vault recovery succeeds. The 52 focused app and service checks passed, including selecting an older backup and restoring it as a separate note.

The hosted end-to-end restore on a fresh subscriber installation is still pending. It needs a subscriber test environment with a verified entitlement, an existing backup and its recovery code. The current sandbox purchases do not open the production vault.

A separate Supabase project now runs on the test Mac. Its database, SQL Editor and API accept connections on the loopback interface. The four subscriber functions responded to local HTTP checks. A development build can use the local API for device registration, backup history, upload and download. All 43 tests in the nine subscriber suites passed. This local environment supports the two-simulator recovery check below.

The operator verified local entitlement isolation and first-phone and replacement-phone registration in Journal Recovery Studio. The registration checks rolled back their temporary accounts and devices. A dedicated local simulator account signed in successfully. The operator confirmed private backup storage and the seven-day simulated subscription for that account. On November 30 the original iPhone simulator uploaded a 2,983-byte encrypted backup of a saved Session Note and PNG. A fresh iPhone simulator signed in, recovered the vault with its recovery code, selected the exact backup, and restored a copy. The note text, local index and photo digest matched. The photo rendered both after restore and after restarting Journal. This check exercised the app services against local Supabase with a simulated subscription. Store-build recovery through the customer screens remains open.

### Subscriber backup history on first upload — December 8

The tester reports iPhone build 13 as the current TestFlight baseline. In the subsequent local source, a confirmed Session Note upload opens or refreshes Recent cloud backups for the signed-in owner. A test exercises this starting from unopened history, skips an event for another account, uploads a note, previews the confirmed version and restores a separate copy. All 65 focused subscriber screen, upload, queue, history and recovery checks passed locally. The offer describes selected Session Notes and photos, with a 2 MiB per-backup limit and 5 GB per account. These changes still need a store build. A hosted restore through the customer screens with a verified subscriber remains open.

### Replacement-phone restore through the subscriber screen — December 8

With a simulated subscription in local Supabase, a fresh iPhone simulator signed in with an empty journal and no enrolled vault. On the Journal Cloud screen it recovered the original vault, opened the November 30 backup, previewed one entry and one photo, and restored the Session Note as a separate copy. After Journal restarted, the verifier found the note in the local index, matched its text and photo digest to the original, and confirmed the photo rendered. This walkthrough started after sign-in. The store-build check against the hosted service with a verified subscriber is still open.

Repeated restores of the same Session Note version now distinguish an identical recovered copy from a conflicting local copy. Automated storage tests verified the original record, recovered note, index and photo stayed intact on retry, including after the recovered note was edited. Reopening the subscriber screen and repeating the restore now explains that Journal kept the local changes. All 119 checks across five backup and restore suites passed. This change is in local source after build 13. The available store accounts are sandbox testers. A hosted restore backed by an actual production subscription is still pending.

### Interrupted subscriber requests — December 8

Journal bounds a subscriber function request to 30 seconds and an encrypted upload or download, including the response body, to two minutes. A timeout cancels the request and releases the device for another operation. Automated checks simulated a stalled backup-history response, a late upload acknowledgment, and a stalled download. The next history request succeeded, the upload retry reused the queued version and removed it only after confirmation, and late download bytes were never staged for restore. This behavior is in local source after build 13.

### Pending Session Note backups on this phone — December 8

The subscriber screen reads the signed-in account’s pending count from the phone’s encrypted upload queue when it opens. The count updates as notes are queued and confirmed, including while an upload is waiting for a server response. If Journal cannot read the count, the screen says so. A successful automatic retry also clears the earlier retry error once the queue is empty.

All 73 focused tests passed locally, including reopening the queue, switching accounts during a read, and retrying after an interrupted confirmation. This change is in local source after TestFlight build 13. Store-distributed update verification and hosted restore for a verified subscriber remain open.

The signed iOS 1.0.0 (14) archive was built locally using the JournalBySiFia Release scheme and the Duo-capable iPhoneOS 27.1 SDK. The app and widget both report build 14 and passed signature verification. The bundled app contains the pending-backup message. The release check passed 72 tests covering onboarding identity, the subscription screen, queued uploads, history and restore previews. Crash symbols match the app and widget. Matching symbols for React, ReactNativeDependencies and hermesvm are absent from the archive. TestFlight distribution is pending. An update with a sandbox account can check that existing local notes survive. Verifying a queued subscriber backup across that store update requires an eligible account with a backup already pending before installation.

### Store update checks — December 9

Xcode recorded a successful App Store Connect upload for iOS build 14 at 11:58 p.m. Manila time on December 8. The tester subsequently reported “Photo unavailable” in a Session Note. The installed build number at the time of that observation has not been verified.

Android 1.0.3 (9) was built locally with the same sandbox billing configuration and local backup preview as Play internal build 8. The signed bundle has the expected package, version code, upload certificate and updated pending-backup message. All 147 checks in the seven selected billing, onboarding and local backup suites passed. The Google Play test Pixel still has build 8 from Google Play. Its first installation timestamp is 2026-11-28 22:57:04 in the device’s reported time. Compare that timestamp and an existing note after the internal update. The build 9 rollout and device update are pending.

### Session Note photos in release builds — December 9

The release picker previously saved the temporary file address directly in the note. The development picker retained the selected bytes first. The corrected release picker waits for the encrypted copy before handing a stable reference to the editor. For older picker references, Journal checks for an existing protected copy, then checks the picker filename in the current app container. When the JPEG or PNG survives there, Journal can retain it while opening the note. Recovery requires an available copy of the photo.

All 131 selected photo, Session Note, and local backup tests passed. The native photo test reopened the original bytes after removing the picker file, and the Android release Kotlin compilation passed. The same-note retest on the physical iPhone remains open.

Xcode Organizer subsequently recorded a successful upload of build 16 to App Store Connect. The next device check is to reopen the affected note in build 16 and verify a newly attached photo after a restart. Record those outcomes separately because an older temporary file may already be gone.

For full Journal Cloud coverage, the next implementation milestone is one backup containing multiple kinds of records. The subscriber uploader currently constructs its inventory from one selected Session Note and verifies that the recovered archive contains exactly one record. The local export already inventories journal entries, reflections, prayers, study sessions, routines, reviews and drafts. Use that inventory, check a mixed backup with a photo on a fresh installation, and handle archives that exceed the existing 2 MiB transfer limit before offering whole-journal backup.

## Primary references checked on 2026-11-03

- [Apple App Review Guidelines, payments/subscriptions](https://developer.apple.com/app-store/review/guidelines/): mobile subscription checkout baseline and subscription disclosures. Regional alternative-payment programs require separate review if later used.
- [Google Play Payments policy explanation](https://support.google.com/googleplay/android-developer/answer/10281818): digital cloud services billing baseline.
- [RevenueCat customer identity](https://www.revenuecat.com/docs/customers/identifying-customers): stable account IDs, cross-platform entitlement identity, and restore/transfer considerations.
- [RevenueCat webhook events](https://www.revenuecat.com/docs/integrations/webhooks/event-types-and-fields): lifecycle integration reference.
- [Supabase Storage access control](https://supabase.com/docs/guides/storage/security/access-control): object authorization and service-key bypass behavior.
- [Supabase database backups](https://supabase.com/docs/guides/platform/backups): database recovery scope excludes stored object bytes.
- [OWASP MASVS source](https://github.com/OWASP/masvs/blob/master/OWASP_MASVS.yaml): applicable mobile security verification controls; using this reference is not certification.
