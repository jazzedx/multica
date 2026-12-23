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

## Known gap: the spec above is not the whole hook

On 2026-12-07 `xuhaibo/fea_5` was pushed with `git config user.name` = `xuhaibo`, and
the hook still rejected it:

```
remote: Current branch: xuhaibo/fea_5, does not conform to the branch naming specification, please modify the branch name again
 ! [remote rejected]     HEAD -> xuhaibo/fea_5 (pre-receive hook declined)
```

That name satisfies every clause above — lowercase, no hyphen, 13 characters, one
underscore, `fea_` prefix, identifier `5` within the budget of `10 − 7 = 3`. So the hook
enforces at least one constraint this file does not yet describe. The remote carries
only `main` and `rel_1`, so there is no accepted `user/fea_*` branch to compare against.

Until the missing constraint is recorded here, treat a passing `check-branch-name.mjs`
result as necessary but not sufficient. The leading hypothesis is that the hook wants
the pushing account's name rather than `git config user.name` — the remote namespace is
`gl.poissonsoft.com/yf26003/...` — but that is unverified and contradicts the spec as
given, so it has not been tried.

## Commit message prefix (`MULT-<number>`)

The remote `pre-receive` hook also checks commit messages when a branch is
merged into `origin/main`. Every commit on the merged branch must start with
the issue identifier as a prefix, followed by the commit summary (`MULT-<number> <type>(<scope>): <subject>`
or `MULT-<number> <type>: <subject>`). A commit without the prefix is rejected
by the hook, so fix the message before pushing.

Accepted:

```text
MULT-196 docs(branch-naming): 补充提交信息前缀规范与正反例
MULT-195 feat(pipeline): 交付 M0 控制循环 CLI、证据 Schema/GateEngine 与工作流映射
MULT-16 fix(api): 修正任务列表分页边界
MULT-196 chore(ci): 更新校验脚本
MULT-196 revert: 回退不兼容改动
```

Rejected:

```text
docs(branch-naming): 补充提交信息前缀规范
feat(pipeline): 交付 M0 控制循环 CLI
[MULT-196] docs(branch-naming): 补充提交信息前缀规范
```

- Use the bare issue key (`MULT-196`), not the branch name or a human name.
- The prefix is part of the commit message subject, not the PR/MR title only.
- The rule applies to every commit type (`feat`, `fix`, `docs`, `chore`,
  `revert`, ...) and to squash merge commits landed on `origin/main`.
- If a branch already has commits without the prefix, rewrite those commit
  messages (for example with an interactive rebase) before pushing to `origin/main`.
- Check the subjects locally before pushing:

  ```bash
  git log --format=%s origin/main..HEAD
  git log -1 --format=%s
  ```

## Check a name before pushing

```bash
node scripts/check-branch-name.mjs <branch>
node scripts/check-branch-name.mjs --suggest MULT-5
```

`--suggest` prints a conforming name for an issue, applying the degradation order
above. Both read `git config user.name`; pass `--user <name>` to override. The script
exits non-zero and prints the broken clause plus the rule when a name does not conform.

The guard has unit tests in `scripts/check-branch-name.test.mjs`, run by `pnpm test:scripts`.
