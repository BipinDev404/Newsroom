# Security Specification — Newsroom (Sharded Daily Edition)

## Data Invariants
1. Only allowlisted document IDs under `/editions/{editionId}` are readable or writable: `meta`, `cat_World`, `cat_India`, `cat_Tech`, `cat_Business`, `cat_Science`, `cat_Sports`, `cat_Entertainment`, `cat_Health` (plus legacy read-only `latest`).
2. Arbitrary document IDs under `/editions` are forbidden.
3. Collection listing (`list`) and document deletion (`delete`) are forbidden.
4. `meta` enforces strict `hasAll`/`hasOnly` keys, exact integer bounds (`feedCount <= 100`, `fetchedCount <= 2000`, `totalCount <= 1000`), and exact 8-key `categoryCounts` map.
5. Each `cat_<Category>` shard enforces strict `hasAll`/`hasOnly` keys, matching `category`, `stories` bounded to `<= 120` items, and strict first-item schema/URL validation (`^https?://.+`).
6. Temporal integrity: `updatedAt == request.time` on every create and update.
7. Rate limiting: Updates are rejected unless > 1 hour has elapsed since `existing().updatedAt` (or > 1 minute when replacing a non-AI fallback shard).
8. Default-deny catch-all denies all other paths.

## Dirty Dozen Invalid Payloads
1. Create `/editions/cat_Malicious`.
2. List `/editions`.
3. Delete `/editions/meta`.
4. Shadow field `{ ..., admin: true }` on `/editions/meta` or `/editions/cat_World`.
5. Mismatched `category: "Tech"` written to `/editions/cat_World`.
6. Empty `stories: []` or `stories.size() > 120` in a category shard.
7. Forged `updatedAt: 2020-01-01T00:00:00Z`.
8. Update `/editions/meta` 5 seconds after an AI-generated write.
9. Invalid `stories[0].url = "javascript:alert(1)"`.
10. Invalid `stories[0].category = "Gossip"`.
11. Negative `totalCount` or `feedCount > 100`.
12. Missing key in `categoryCounts`.
