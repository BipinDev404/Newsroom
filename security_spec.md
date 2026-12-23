# Security Specification — Newsroom

## Data Invariants
1. Only one document path is writable or readable: `/editions/latest`.
2. Arbitrary document creation under `/editions/{id}` (any ID other than `'latest'`) is forbidden.
3. Collection listing (`list`) and document deletion (`delete`) are forbidden on `/editions`.
4. Every write must pass strict schema validation (`hasAll` and `hasOnly` required keys, exact types, `stories` bounded between 1 and 18 items, valid first story map structure and URL scheme).
5. Temporal integrity: `updatedAt` must equal `request.time`.
6. Rate limiting: Once `/editions/latest` exists, updates are rejected unless more than 1 hour has elapsed since `existing().updatedAt` (or 1 minute if replacing a non-AI fallback edition).
7. Default-deny catch-all closes every other path in the database.

## Dirty Dozen Invalid Payloads
1. Create at `/editions/malicious` (wrong ID).
2. List `/editions` (scraping denied).
3. Delete `/editions/latest` (deletion denied).
4. Create with extra shadow field `{ ..., admin: true }`.
5. Create with missing `isAiGenerated` field.
6. Create with empty `stories: []`.
7. Create with `stories` exceeding 18 items.
8. Create with forged client timestamp `updatedAt: 2020-01-01T00:00:00Z`.
9. Update `/editions/latest` 5 seconds after previous AI edition write.
10. Create with `stories[0].category = "Sports"` (invalid enum).
11. Create with `stories[0].url = "javascript:alert(1)"` (invalid scheme).
12. Create with `fetchedCount = -5` or `feedCount = 999`.
