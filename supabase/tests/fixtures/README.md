# Test fixtures

Throwaway accounts for checks against the real project. They all use the reserved `@washwiz.test` domain and are removed by `test_owner_cleanup.sql` (it deletes every `%@washwiz.test` user).

| Fixture | Accounts | Test password |
|---|---|---|
| `test_owner_setup.sql` (function checks) | `owner.check@`, `other.check@`, `admin.check@washwiz.test` | `CheckOwner#2026` |
| Part 2 end-to-end run (Task 6) | `e2e.owner@`, `e2e.admin@washwiz.test` | `E2eWashWiz#1208` |

These are test values only. Never reuse them for a real account.
