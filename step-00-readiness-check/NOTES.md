# Step 00: Readiness check notes

## Tool versions

Checked on 2026-11-29 in PowerShell, in my `learn-mcp` folder.

| Tool | Version | OK? |
| --- | --- | --- |
| Node.js (`node --version`) | v26.13.1 | Yes (24 or later) |
| npm (`npm --version`) | 11.20.0 | Yes |
| Git (`git --version`) | 2.56.1.windows.1 | Yes |
| Wrangler (`npx wrangler --version`) | 4.169.0 | Yes |

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Passed: forked, cloned, committed, tagged step-00-done and pushed in GitHub Desktop | Nothing needed |
| 2. The terminal | Passed | Nothing needed |
| 3. Reading TypeScript | Passed on retake: first try Q2 (`await`) needed help; retake answered correctly why `fetch()` and `res.json()` both need `await` | Python crash course, Part 3 §14 "async / await: many things at once" (taught with Zia Tutor AI, 4/4 on the quiz) |
| 4. HTTP, JSON and APIs | Passed | Nothing needed |
| 5. SQL basics | Passed | Nothing needed |
| 6. Keeping secrets safe | Passed on second try, after an explanation | To read: 14.7 JSON and REST APIs, "Where does the key go?" |
| 7. Working with Claude (Code tab) | Passed. Claude projects could not add a local folder, so I used the Code tab with permission mode Manual. | Nothing needed |

## What I learned

- `.dev.vars` holds keys on my laptop; `.gitignore` stops it being uploaded; online keys are set with `wrangler secret put`.
- If a key leaks, make a new key and cancel the old one first.
- `await` pauses only that task while other work keeps running; it does not make a single slow call faster.

## Problems I solved

- **npm was blocked by "running scripts is disabled".** I fixed it with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, which changes the policy for my Windows user only.
- **Claude projects could not open my local folder**, so I used the Code tab, the bootcamp's backup option.
