# Indoor coverage

Venues and Map data request the public [v1 index](https://tiles.kovamaps.com/indoor/v1/index.json) through the authenticated tower-tiles GET route with dataset=indoor. R2 does not grant Tower browser CORS access. Deploy the updated function only after approval, with JWT verification enabled. Existing admin, approved MFA and 60 checks/hour controls apply. No migration. Health still tracks the separate nightly Pages job.

The v1 index has global cell keys, no venue identities or history. Both true and false are published records. False means empty. US totals include Puerto Rico and require every expected key. Missing keys mean staged in this catalog, not proof of a scheduled release. A blocked repair takes precedence over live status without removing the record from totals (OAK). Shared cells cannot establish floor quality. An unavailable index leaves live counts unknown.

## Refresh after a batch

1. Use the reviewed kova-maps-ios checkout (initially f0f709f1 on feat/ios-indoor-nationwide). Run `python3 -B scripts/indoor-catalog.py /path/to/kova-maps-ios > js/indoor-catalog.js`. Review the diff against Scripts/indoor_inventory.py, Scripts/fetch_indoor_venues.py and the batch tests. Review border exclusions and noncontiguous US additions in the exporter. The catalog uses area keys only, with no map geometry or Apple content.
2. Update js/indoor-records.js from [iOS #182](https://github.com/kovamaps/kova-maps-ios/issues/182), publisher reports and verified CDN revisions. The initial blocked list and CVG revision came from the expansion lead. The batch 1 Apple comparison is historical. Malls have no per-site Apple list. Remove resolved blocks explicitly. Append newly observed revisions newest first. Unrecorded current revisions appear automatically, but the CDN cannot recover intervening revisions.
3. Run `node tests/indoor.test.mjs` and compare US counts with the batch audit. New global revisions and cells need no Tower edit. Newly named venues require a catalog refresh.
