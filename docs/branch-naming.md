# Branch naming

The remote `pre-receive` hook rejects a branch whose name does not conform to the
specification below. It does not print the rule when it rejects, so this file is the
authoritative copy — check a name locally before pushing rather than learning from a
failed push.

## Format

```
<user>/fea_<identifier>
```

- **All lowercase**, the user segment included. No uppercase anywhere.
- **No hyphen** anywhere, the user segment included.
- **Whole name ≤ 15 characters.** The count is the full name: the `user/` prefix, the
  `/` separator, and every underscore all count.
- **At most 6 underscores** in the whole name (`fea_` already spends one).
- **The user segment is `git config user.name` verbatim.** Do not abbreviate it:
  `user.name=xuhaibo` means `xuhaibo/`, never `xhb/`.
- **The identifier** is the issue number lowercased with hyphens removed
  (`CODE-10` → `code10`), or a manually chosen token.
- **Identifier budget:** `len(identifier) ≤ 10 − len(user.name)`. The `10` already
  accounts for `user/` and `fea_`.

Only lowercase letters, digits and underscore are allowed in either segment.

## When the identifier does not fit

Degrade in this order, stopping at the first name that fits:

1. Lowercase it and remove hyphens (`CODE-10` → `code10`).
2. Use the bare issue number (`fea_10`).
3. Truncate to the budget and append a 2-character hash, so two different long
   identifiers do not collide.
4. If the name is already taken, append `_2`, then `_3`, and so on.

## Examples

With `git config user.name` = `xuhaibo`, the identifier budget is `10 − 7 = 3`:

| Issue | Branch | Why |
|---|---|---|
| `MULT-5` | `xuhaibo/fea_5` | `mult5` is 5 characters, over budget → bare number |
| `CODE-10` | `xuhaibo/fea_10` | `code10` is 6, over budget → bare number |
| `PHP-0` | `xuhaibo/fea_0` | `php0` is 4, over budget → bare number |

A user name of `ab` has a budget of `10 − 2 = 8`, so `CODE-10` keeps its full
identifier there: `ab/fea_code10`.

Rejected:

| Branch | Clause broken |
|---|---|
| `fix/MULT-5-vitest-test-timeouts` | uppercase, hyphens, wrong prefix, far over 15 |
| `fix/mult-5-vitest-timeouts` | hyphen, wrong prefix, over 15 |
| `agent/developerbot/mult-5` | two slashes, wrong prefix, hyphen |
| `xhb/fea_5` | user segment is not `git config user.name` |

## Check a name before pushing

```bash
node scripts/check-branch-name.mjs <branch>
node scripts/check-branch-name.mjs --suggest MULT-5
```

`--suggest` prints a conforming name for an issue, applying the degradation order
above. Both read `git config user.name`; pass `--user <name>` to override. The script
exits non-zero and prints the broken clause plus the rule when a name does not conform.

The guard has unit tests in `scripts/check-branch-name.test.mjs`, run by `pnpm test:scripts`.
