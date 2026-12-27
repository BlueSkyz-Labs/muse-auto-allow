---
name: verify
description: Prove a change in the running Muse Auto-Allow extension before committing. Loads the real extension in a throw-away browser, uses it as the customer would, tries to break it. Not the same as the merge gate (static checks and tests).
user-invocable: true
---

# Verify in the running extension

Goal: before a commit that changes what the customer sees or what the extension does on a page, you have used the changed thing in the real extension, tried to break it, and can say what you saw. Skip it for docs, tests, tooling and pure refactors with no reachable screen. The merge gate stays.

```bash
node .claude/skills/verify/open-extension.mjs extension popup.html,stats.html
```

It loads the extension in an empty profile (never your own browser), opens each page at three sizes, reloads, then presses and types at random from a seed. Exit 1 means something blocks. `--seed 2 --steps 80` replays one walk for longer. `--drive <file.mjs>` runs your own journey instead of the random walk: `export default async ({ context, worker, web, page, out }) => {}`. No website resolves, and 127.0.0.1 only does with `--drive`; serve a fixture on 127.0.0.1 yourself when the change acts on a page.

A change to `content.js`, `codex.js` or the rules is only verified on a page with approval cards: serve `test/fixture.html` on 127.0.0.1 from a copy of the extension whose manifest also matches localhost, as `test/e2e.mjs` does. The invariants of AGENTS.md §1 are what you try to break: a Deny button, a lone Allow, a hidden button and a sign-in card must never be pressed.

## What "verified" means

1. You drove the changed journey to its real end with `--drive`, and found the result again in a second place: another tab of the extension, or after closing and opening it.
2. You tried what a hurried person does: double tap, close the panel halfway, reopen, empty and very long values, the other language, the smallest width at 200% text.
3. You opened the screenshots in `test-results/verify-extension/` and looked. The next step is on the screen and nobody needs an extra tap compared with before.

## What to do with findings

- Caused by your change: fix it and run that part again.
- Already there: list it in the pull request under "Found while verifying"; do not hide it and do not widen the change. A click on Deny, on a sign-in or on a payment card is reported at once.
- Pull request line: `Verified in the extension: <journey, what you tried to break, result>`. If you could not run it, write `NOT VERIFIED` and why; paste the exact error, never a guess and never "should work".

## Limits

- An empty profile on this machine. It is not proof for the store build, a real account or a screen reader.
