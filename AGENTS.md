# CoLateral Marketing - how work reaches the app

CoLateral Marketing is not a launched product. It is one person's private,
local command centre for running their own social media, and the copy in
`C:\Users\nic21\Repos\capital-command` is that live system: the Windows
scheduled tasks, the `.env`, the tokens and the whole `data\` folder (publish
queue, Threads queue, clips, pipeline runs) live in that folder and nowhere
else. It used to sit under `OneDrive\Documents\GitHub`, which is what the
OneDrive warnings further down are about; production is no longer in a synced
folder, and an older launcher in OneDrive still points at the old
path.

That is why the rules below exist. A change made directly in that folder
doesn't wait to be reviewed — it lands in the middle of a posting day.

Subsystem conventions (pipeline, threads, clips, carousels, Remotion, …) are
in `CLAUDE.md`. This file covers how a change gets from an idea into the
running app.

## Two lanes

| | Production | Sandbox |
|---|---|---|
| Folder | `%USERPROFILE%\Repos\capital-command` | `%USERPROFILE%\capital-command-<name>` |
| Branch | `main`, always | `claude/<name>`, cut from `main` |
| Port | 3000 | 3100 (`npm run dev:sandbox`) |
| Data | the real queues, tokens and clips | its own empty `data\` + a snapshot of app data |
| Scheduled tasks | publish runner, Threads autopilot, channel scan, TikTok audit watch, state backup | none |
| Who edits it | nobody | every change |

The sandbox is a git worktree, so it shares the same repository and branches
without being the same working directory. Every data path in the app is
resolved from the working directory (`process.cwd()`), which is what makes
the isolation real: nothing run in the sandbox can post as Nic or touch the
live queues.

Create or refresh it with `npm run dev:worktree`.

## The loop

1. Work in your own sandbox worktree, on a branch cut from `main`.
2. Verify what you changed, not the whole repo: `npm run typecheck`, then the
   specs that cover the change (`npm test <path-or-name>`, or `npm run test:changed`
   for every spec related to what the branch changed since `origin/main`). The full
   `npm test` is 511 spec files, run in parallel; save it for a release, a dependency bump, or a change whose blast
   radius you cannot name. A whole suite run on a one-line edit is waste, not care.
3. Add a line to **`CHANGELOG.md`** under _Unreleased_ saying what changed in
   the terms Nic cares about — what he can now do, or what stopped being
   broken. That line is what the app shows him when it offers the update, so
   write it for him and not for a commit log.
4. Land it on `main` — a pull request you open and merge yourself. Landing on
   `main` does not change the running app; a release does, and that is his.
5. The running app notices. A banner appears at the top of every screen saying
   an update is ready, listing those changelog lines, and its **Install and
   restart** button runs the release. **Check for updates** in the sidebar,
   above Settings, asks the same question on demand and installs from the same
   button — and `update-capital-command.bat` does exactly the same thing.

`update-app.ps1` dates the Unreleased block as part of releasing, so don't
hand-move it; it will be moved for you.

**`main` is where finished work waits, not what is running.** The two are
different things and the app is careful about which it means: `next start`
serves `.next`, so the check compares the RUNNING BUILD (`.next/BUILD_COMMIT`)
against `main`. A merge that never rebuilt is still an update waiting.

**The release is his to run, never yours.** Landing work on `main` is yours;
deciding when the running app changes is his. Never run `update-app.ps1`,
`update-capital-command.bat` or `POST /api/update`.

`update-app.ps1` refuses if the production checkout has commits nothing else
does or has uncommitted edits, and backs the merge out untouched if it does not
merge cleanly — a release either happens completely or leaves the app exactly
as it was.

## GitHub is a copy, not the source

Every sandbox worktree shares the production repository. Work merged in one is
in that `.git` before anything is uploaded, and the release builds from what is
there — so **a broken or unreachable GitHub cannot stop a release**, and does
not stop the app from noticing one either. Fetching and pushing are best effort
throughout: `update-app.ps1` and `dev-worktree.ps1` carry on without them, and
the app's update check falls back from `origin/main` to the local `main`.

The copy can also be AHEAD. Merged pull requests land on GitHub's `main`, and
nothing pulls them back until someone fetches — so a worktree cut from the local
`main` can already be several commits behind, and its PR then refuses to merge
("the merge commit cannot be cleanly created"), usually on `CHANGELOG.md`.
Rebasing fixes it locally but needs a force-push, which the guardrail denies.
Merge `github/main` INTO the branch instead and push normally, then bring the
local `origin` back in line:

```
git push origin refs/remotes/github/main:main
```

When GitHub is refusing uploads and work is stuck on a branch that only exists
here, it can still be released directly:

```
.\scripts\update-app.ps1 -Branch claude/<name>
```

That merges the local branch into `main`, rebuilds and restarts, exactly as a
normal release does, and pushes later if it can.

## Rules for agents

- **Never edit, commit, checkout or rebuild inside the production folder.**
  Its only job is to sit on `main` and run. If a session starts there, move
  to your own worktree before touching a file.
- **One session per checkout.** Two sessions sharing a working tree is how one
  session's `git add -A` sweeps up the other's half-finished files and commits
  them — it happened on 2026-08-02, when a pipeline merge and an unrelated
  agents feature landed on `dev` minutes apart from the same folder. Take your
  own with `npm run dev:worktree -- -Name <short-name>`, which creates
  `%USERPROFILE%\capital-command-<name>` on `claude/<name>` off `main`. The
  script refuses to hand you a checkout that already has uncommitted changes,
  and a SessionStart hook warns when you land in one.
- **Never commit or push DIRECTLY to `main`.** Work reaches it through a
  pull request you open and merge, never a push to the branch itself — and
  never from inside the production checkout.
- **Don't register scheduled tasks from the sandbox.** `npm run
  publish:register`, `threads:register`, `tiktok:watch:register` and
  `backup:register` point
  Task Scheduler at whatever folder they run in; run them in production
  only, and only when the task itself changed.
- Don't run publishing CLIs (`publish:run`, `threads:tick`, `ingest:scan`)
  in the sandbox against real tokens. The sandbox has no queues by design —
  keep it that way.
- **No agent that isn't Claude Code runs anything in the production folder.**
  Not a publish CLI, not `publish:shuffle`, not a one-off script that touches
  `data\` — nothing that can mutate a queue. On 2026-08-12 a non-Claude agent
  (Grok) ran publish CLIs straight at the live folder and rewrote about 306
  publish times on the queue Nic had already read, then committed the result
  under his name, so neither the git history nor the queue said an agent had
  been there. The rules above are the whole reason this repository has a
  sandbox, and an agent that has not read them cannot be trusted with the one
  folder that posts. Give it a worktree or give it nothing.
- Every write to the publish queue is now logged to `data\publish-queue.log`
  (JSON lines: time, pid, working directory, item, file, and which entry point
  wrote it — see `src/lib/publisher/audit.ts`). If the schedule changed and
  nobody knows why, read that file FIRST; the `cwd` on each line says which
  checkout did it. It is append-only and rotates at 2 MB, and a failed write
  is only ever a warning — auditing must never be able to stop a post.

## State backups

`npm run backup:state` zips every `.json`, `.jsonl` and small `.log` file under
`data\` (the publish and Threads queues, clip jobs, long-form projects,
automations, agent runs, pipeline and podcast state) into
`capital-command-state-YYYYMMDD-HHMM.zip`, keeps the newest 14 and records the
outcome in `data\backup-status.json` (`at`, `ok`, `path`, `bytes`, `error`,
`lastSuccessAt`). Day Summary reads that file through `/api/backup/status` and
shows "Last backup: ..." with a warning when the last good backup is older than
48 hours or there never was one.

- **Where it writes.** `--dest <dir>` exactly as given; else
  `<BACKUP_DRIVE_DIR>\CoLateral Marketing Backups`; else the same under
  `CLIPS_DRIVE_DIR`; else the first folder it finds, Google Drive for desktop
  first (`G:\My Drive`, `%USERPROFILE%\Google Drive`, `%USERPROFILE%\My Drive`,
  then other drive letters), then OneDrive (`%OneDrive%`, `%OneDriveConsumer%`,
  `%USERPROFILE%\OneDrive`). Nothing found, or a configured folder that does not
  exist, exits 1 and records the reason in the status file. Production's `.env`
  sets neither variable and this machine has no Google Drive for desktop, so
  production lands in `%OneDrive%\CoLateral Marketing Backups` unless
  `BACKUP_DRIVE_DIR` is set.
- **What stays out.** Media, `*.tmp`, logs over 5 MB, anything over 50 MB,
  `clips\bin\` (downloaded speech models and yt-dlp), `snapshots\` (the app's own
  copies of `capital-command.json`, which the zip holds live), every file under
  `clips\sources\<id>\` except `meta.json` (transcripts, waveforms and footage
  analysis are rebuilt from the source video, which is not backed up), and
  `automations\history\*.jsonl` older than 2 days (by the date in the file name,
  else by modified time; the manifest counts them under `skippedCounts.history`).
  Set `BACKUP_HISTORY_DAYS` in `.env` to change the 2, for example `1`. Secrets are never put in
  the zip: `.env`, `.env.*`, `publisher-tokens.json`, `credentials.json`,
  `voice\xai-oauth.json` and any other data file named like a token, secret,
  credential or oauth store. They are listed in the zip's `manifest.json` under
  `excludedSecrets` with what to reconnect. A new token store needs no code
  change if its filename says what it is; one that does not must be added to
  `KNOWN_SECRETS` in `src/lib/backup/state-backup.ts`.
- **The 50 MB cap has one exception.** The core stores (`capital-command.json`,
  both queues, `clips\jobs.json`, `longform\projects.json`, `agents\runs.json`
  and a few more, `CORE_STATE` in `state-backup.ts`) are kept at any size.
  `clips\jobs.json` is over 50 MB, and dropping it silently is the failure this
  command exists to prevent.
- **Restore.** `npm run backup:restore -- <zip>` extracts to
  `backups\restore-staging\<name>` and prints which files would change; it
  touches nothing in `data\`. `--live` overwrites `data\` and is refused while
  port 3000 answers, so stop the app first (`scripts\stop-server.ps1`). Before
  overwriting it saves the current copy of every file it replaces to
  `backups\pre-restore-<time>.zip`. Files in `data\` that the backup does not
  hold, and `backup-status.json`, are left alone. Either mode prints the secrets
  to reconnect.
- **Schedule.** `npm run backup:register` registers "Capital Command state
  backup" for 03:30 daily, pointing at the checkout it runs from, so run it from
  production only (like the other register scripts). Run output goes to
  `backup-state.log` in the checkout. `backup-to-drive.bat` runs the same
  `npm run backup:state`.
- **Size.** Measured read-only against production on 2026-10-13: 245 files,
  28.2 MB zipped with 2 days of journals, 21.4 MB with `BACKUP_HISTORY_DAYS=1`.
  Most of it is `clips\jobs.json` (9.7 MB) and the two `publisher-*.jsonl`
  journals (about 13 MB, roughly 95,000 events a day). Cutting that journal
  volume is what shrinks the backup; the retention of 14 keeps the
  total on OneDrive under about 400 MB.
- The zip format is written by `src/lib/backup/zip.ts` on `node:zlib`, because
  the repo has no zip dependency. PowerShell's `Expand-Archive` opens the files.
  It does not do zip64, so it stops at 65,535 files or 4 GB.

## Which model does the work

The weekly Claude rate limit is shared with every other repo on this machine,
and it hit 90% on 2026-08-22. Most work here is mechanical — queue plumbing,
schedule math, ingest and CSV/JSON churn, upload bookkeeping — and none of it
needs Opus.

- Run mechanical stages in subagents on `haiku` or `sonnet` (the Agent tool
  takes a `model` override). Reserve Opus for debugging that is actually hard.
- For a long, boring, bulk session, suggest Nic relaunch on DeepSeek with
  `dsnow` (same conversation, cheaper backend; `ccnow` returns to Claude).
- One-shot questions with no session context go to `/ds`.
- Never spawn batches of headless `claude` sessions (eval or benchmark
  batteries) — one such overnight run is what drained the limit.

## Opening production as a desktop app

`CoLateral Marketing.bat` in the production folder starts the server if it isn't
up and opens the app in a windowed browser — no tabs, no address bar, its own
taskbar entry. `npm run app:shortcut` puts it on the Desktop and Start Menu
with the icon; Chrome will also offer "Install CoLateral Marketing" because
`src/app/manifest.ts` declares it installable.

Closing the window does NOT stop the server, and must not: the publish runner
and the Threads autopilot post through it all day whether or not anything is
on screen.

Run `app:shortcut` from the PRODUCTION folder only. Like the scheduled-task
registrations, it points at whatever checkout it runs in — from the sandbox it
would put a shortcut to port 3000 on your desktop that starts the wrong copy.

## The app you use is always a production build, never `next dev`

Every launcher — `CoLateral Marketing.bat`, the Desktop shortcut,
`start-capital-command.bat`, `update-app.ps1` — goes through
`scripts\start-server.ps1`, which runs `next build` and then `next start`.
Keep it that way. A dev server serving port 3000 looks identical but compiles
each screen the first time it is opened: measured on this app, a sidebar link
takes **1–4 seconds** under `next dev` against **8–32 ms** under `next start`.
"The app got slow" almost always means something started it in dev mode, or
production is down and you are looking at a sandbox on another port.

Check which is which before optimizing anything:

```
netstat -ano | findstr ":3000 .*LISTENING"    # nothing here means production is DOWN
```

`start-server.ps1` builds in the FOREGROUND and only reports success once
port 3000 answers. It has to: it used to launch a detached
`build && next start` chain whose `1>` redirect bound only to `next start`, so
build output went nowhere, the pid file recorded the `cmd.exe` wrapper, and a
failed build left `.next` with no `BUILD_ID` and the app simply down — while
`update-app.ps1` waited five minutes and pointed at a `server.err.log` that was
never written. If you touch that script, keep all three guards: the build's
output is teed to `build.log`, `BUILD_ID` is checked before the server is
launched, and the port is polled before it claims to be up.

`start-server.ps1 -NoBuild` starts whatever `.next` already holds and never
builds or restamps it. Only the scheduled runners use it, because they need the
app answering inside one tick and a build would hold the tick for minutes.

The build runs with `$ErrorActionPreference = "Continue"`. `next build` writes
warnings to stderr, and under `Stop` PowerShell promotes each of those lines to
a terminating error — a green build would abort the script.

## Two servers can hold port 3000 at once, and the wrong one wins

This cost a day. `start-server.ps1` runs `next start --hostname 127.0.0.1`,
which binds ONLY `127.0.0.1:3000`. A second `next start` without a hostname
binds the wildcard — `0.0.0.0:3000` AND `[::]:3000` — and Windows lets both
listen, because one bind is specific and the other is not.

Windows resolves `localhost` to `::1` first, and only the wildcard server is
there. So the app window, which opens `http://localhost:3000`, talks to the
STRAY server while the tracked one sits unused on `127.0.0.1`. Measured while
this was happening: `localhost:3000` took 3.6–6.8 s a request, `127.0.0.1:3000`
took 0.06 s. It reads as "the app got slow" with nothing in the logs.

`server.pid` only ever knows about the server `start-server.ps1` launched, so
`stop-server.ps1` cannot stop the stray and `update-app.ps1` restarts around it.
Both processes also write `data\capital-command.json`, and the write queue in
`src/lib/storage/store.ts` is per-process — two of them interleave, which is a
corrupted publish queue waiting to happen, not just a slow app.

`npm start` used to create exactly this (it had no `--hostname`); it now matches
the launcher. Never start a second server in the production folder by hand.
When production feels slow, check for a duplicate FIRST:

```
netstat -ano | findstr ":3000 .*LISTENING"
```

One line is healthy. Two — a `127.0.0.1` and a `0.0.0.0`/`[::]` — is this bug;
kill the wildcard one. `start-server.ps1` now refuses to start when the port
already answers, so it will not add a second itself.

## The scheduled tasks start the app through start-server.ps1

`scriptspublish-runner.ps1` and `scripts	hreads-autopilot.ps1` both check
port 3000 at the top of every tick and, if nothing answers, run
`start-server.ps1 -Quiet -NoBuild`. The fallback is deliberate — the runner has
to be able to post when the app happens to be down — and it goes through the
launcher so the server gets what every other launch gets: `server.pid`, and
`server.out.log` / `server.err.log` for its output. `stop-server.ps1` stops it,
and `update-app.ps1` restarts it, like any other.

It used to run `Start-Process npm.cmd run start`, which wrote no pid file and
redirected nothing: `stop-server.ps1` could not find it, `update-app.ps1`
restarted around it, and it survived a release as a `next start` from before
the merge, holding port 3000 and serving `.next` while the release rebuilt that
same folder underneath it — the half-rebuilt tree. Its output went nowhere, so
`server.out.log` and `server.err.log` stopped at the last launcher start. Do not
put `npm.cmd run start` or `next start` back in a script;
`src/lib/release/runner-logs.test.ts` fails if it returns.

`-NoBuild` is what makes blocking on it fine. The runner waits for
`start-server.ps1` to return, which is a node start plus the port poll (seconds,
at most 150), and the tick already waited up to three minutes for the app. A
missing `.nextBUILD_ID` or a running build still ends the tick without
starting anything, as before.

If production is behaving strangely after a release, or `stop-server.ps1`
reports success while the port still answers, check for a server that was
started by hand:

```
netstat -ano | findstr ":3000 .*LISTENING"    # compare the PID against server.pid
```

Kill THAT pid, never the image name (`node.exe` is also Nic's editors and every
other agent's dev server), then start the app the normal way.

## Logs keep 14 days and say what changed

`publish-runner.log` and `threads-autopilot.log` get one summary per tick: counts
per status, then a line only for a clip (or Threads slot) whose state changed
since the last tick. A group of more than three identical changes is one line
with the first three ids. The comparison is kept in `publish-runner.seen` and
`threads-autopilot.seen` beside the log (gitignored); digits in the message are
ignored, so "42 clips" becoming "41 clips" is not a change. The first tick of
each day states every standing condition again, so each day's log says what was
wrong without reading the day before.

The helpers are in `scriptslog-files.ps1`, dot-sourced by both runners and by
`start-server.ps1`:

- Every log is written with `[System.IO.File]::AppendAllText` and a
  `UTF8Encoding($false)`. `Add-Content -Encoding utf8` writes a BOM on
  Windows PowerShell 5.1 and `Tee-Object` writes UTF-16, which is how
  `build.log` ended up UTF-16. The file also sets `[Console]::OutputEncoding` to
  UTF-8; without it PowerShell decodes curl's and node's UTF-8 output as code
  page 437 and writes three garbled characters where an em dash was.
- The publish response is saved by `curl --output` and read back as UTF-8, not
  piped through the console.
- `Invoke-LogRotation` moves a log to `name.yyyy-MM-dd.log` (the day it was last
  written) once that day is over, appends to the archive if one already exists,
  and deletes archives older than 14 days and a leftover `.log.old`. A log that
  is locked or missing is skipped, never fatal. `start-server.ps1` archives
  `server.out.log`, `server.err.log` and (when it builds) `build.log` with
  `-Always` at every start, because `Start-Process` overwrites its redirect target.
- `threads-autopilot.ps1 -ReplayFile <path>` summarises a saved CLI output
  instead of running the CLI; that is how the spec drives it.

The server's own stdout still carries one line per deferred clip per tick
(about 14 MB a day while TikTok's inbox is full). It is archived at each start
but not capped between starts.

The automation history journal (`data/automations/history`) writes an event only
when it differs from the last one written for the same item and destination
(or the same worker): same kind and message, and for keyed delivery events the
same key. A retry carries its attempt in its key, so every attempt is still
written. The last-written event per stream is held in memory per day-file and
re-read from the journal after a restart or when the file is missing. Days older
than seven are deleted by `pruneAutomationHistory`, which also runs when the
event it was called for was a repeat.

## The build is Turbopack, and it does not lint or type-check

`npm run build` is `next build --turbopack`, with `eslint.ignoreDuringBuilds`
and `typescript.ignoreBuildErrors` set in `next.config.ts`. That is what took a
release from about fifteen minutes to about two: the webpack build on this
machine peaked at **21 GB** of working set and spent most of its time paging,
and the lint and type passes ran on top of that. Nic killed a launch partway
through a 24-minute build, which left `.next` with no `BUILD_ID` and the app
dead — the failure this replaces.

The consequence is that **a release will no longer refuse to build over a type
or lint error**. `npm run typecheck` and the specs covering your change are the
gate now, and they are not optional before landing anything. That gate is scoped,
not exhaustive: run the whole suite before a release, not before a button move. `next build` used to treat some
`react-hooks` rules as errors that a standalone lint run only warns about
(`react-hooks/set-state-in-effect`, #290); it no longer does, so read
`npm run lint` warnings rather than waiting for a build to stop you.

If Turbopack ever mis-handles the native packages in `serverExternalPackages`
(`@napi-rs/canvas`, `@remotion/renderer`, `ffmpeg-static`,
`@huggingface/transformers`), drop `--turbopack` from the `build` script — the
webpack build still works, it is only slow. Verified on 2026-08-22 that a
Turbopack build serves every screen and the routes that load those packages.

The QA review in `docs/qa/marketing-ui-2026-10-01/review.md` recorded the default
`npm run build` failing on an unchanged baseline, parsing
`node_modules/@esbuild/linux-x64/bin/esbuild` as source. That is a Linux
sandbox, where the binary is an extensionless ELF file; this machine installs
`@esbuild/win32-x64` instead. On Windows `npm run build` passes (64 s from a
cold worktree on 2026-10-13, main at `13e1538`). The Linux failure was not
reproduced, so it is still open if the build is ever moved off this machine.

## A launch only rebuilds when the code changed

`start-server.ps1` compares `.next/BUILD_COMMIT` against `git rev-parse HEAD`
and the working tree, and starts the existing build untouched when they agree.
Opening the app used to rebuild it every single time, so a cold start cost a
full build even when nothing had changed since the last one.

`start-server.ps1 -Rebuild` forces a build. A release always rebuilds anyway:
`update-app.ps1` merges first, so HEAD has moved by the time it starts the
server.

## Never relocate the build cache outside a synced folder

`scripts/prepare-dev-cache.mjs` moves `.next` out of OneDrive, because
OneDrive locks build output mid-write. It does that ONLY for checkouts inside
OneDrive, and that restriction is load-bearing: code emitted under the temp
cache resolves its dependencies from that folder's parents, so a shared
`node_modules` link there puts two copies of React in one bundle. That
prerenders as `Cannot read properties of null (reading 'useContext')` on
`/404`, and a build that survives it serves a page whose client never
hydrates — the app renders and no button works.

If you touch that script: the dependency link must stay per-checkout, and a
sibling of the relocated `.next` rather than a child, because `next build`
empties `.next` before it starts.

## "The model was unavailable or declined" means a model went away

Every AI feature routes through `runAi` (`src/lib/ai/provider.ts`). It defaults
to the **free, keyless** models on `https://opencode.ai/zen/v1`, which is why
`aiConfigured()` is true out of the box and why content creation costs nothing.

**There is no single free model, and pinning one is what breaks this.** The
provider hardcoded `deepseek-v4-flash-free` until opencode retired it upstream
on 2026-08-21. The id stayed in the catalog, so nothing looked wrong; every call
answered HTTP 400 "Model is unavailable", the non-OK response became `null`, and
every caller dropped to its offline heuristic. The same thing happens at
**HTTP 429 `FreeUsageLimitError`** when a free allowance is spent.

From the outside neither looks like an outage. It is carousels that skip with
"The model was unavailable or declined. Tried 3 times", posts that come back as
"simple announcement posts", ideas served from the template library — all at
once, across features. On 2026-08-19 eleven runs sat on that message for a week;
the cause was the quota, not the prompts.

So the free tier is a **ladder**, not a name. `FREE_MODELS` in `provider.ts`
lists the free zen models best-first; a model that answers 400/404/429 is struck
off for the life of the process and the next one takes the call. Every non-OK
response is now logged with its status and body, so the silent version of this
cannot happen again.

Check the whole ladder before touching any prompt code:

```
npm run ai:check
```

It prints the catalog, probes each free model with a real JSON request, probes
the paid fallback if one is configured, and exits non-zero only when nothing
free answers. If the catalog has moved and the app has not caught up,
`AI_FREE_MODELS` in `.env` overrides the list without a release:

```
AI_FREE_MODELS=some-new-free,another-free
```

Then fix `FREE_MODELS` in the sandbox so the next release carries it.

### The paid key is a safety net, not the default

`AI_TIER` decides how far the ladder goes:

| `AI_TIER` | what runs |
|---|---|
| `auto` (default) | every free model, then the paid endpoint if a key is set |
| `free` | free models only — never spends money |
| `paid` | the paid endpoint only (needs `DEEPSEEK_API_KEY`) |

Nic's DeepSeek key lives in `%USERPROFILE%\.codewhale\secrets\secrets.json`
under `entries.deepseek`. Production's `.env` carries it:

```
DEEPSEEK_API_KEY=<the key>
DEEPSEEK_BASE_URL=https://api.deepseek.com/v1
DEEPSEEK_MODEL=deepseek-chat
```

Under `auto` those three no longer make the app paid — they describe where to go
when free has nothing left. `deepseek-chat` is not a reasoning model, so it
answers in `content` and the `outOfRoom` escalation never fires.

`.env` is read when the server starts, so a change there needs a restart to take
effect; that restart is not a release, but confirm `.next/BUILD_COMMIT` already
equals `main` before running the launcher, or the rebuild ships whatever is
sitting merged on `main` and the release stops being Nic's to run.


## The carousel house style is settled — don't redesign it

Nic picked this layout and asked for it to be the standard, so treat it as a
constraint rather than a starting point:

- The picture is the WHOLE frame, never cropped — `fit: "frame"` lays the full
  widescreen still over a blurred bed of itself, high in the slide.
- The copy sits in the band underneath, **centred**: heading, body and the blue
  accent rule all on the slide's centre axis.
- Every slide is signed at the foot — the YouTube mark and the brand kit's
  carousel signature (*Nic Vandewetering* by default), quiet, low contrast. It
  is drawn in `render.ts`, not fetched: an external logo taints the canvas and
  `toBlob` then returns null for the whole slide. The words come from
  `brandKit().carousel.signature` and are edited in Settings > Brand kit; the
  layout is not.

The two things he does not want back are ragged-left copy under a centred
picture, and a deck illustrated with footage of him talking in the car. The
second is handled by `src/lib/carousels/footage.ts` — see the calibration note
in that file before touching the threshold.

## Booking a deck has to run from the production folder

`enqueueImagePost` stores each picture as a path RELATIVE to `process.cwd()`
(`enqueue.ts`, `relativePaths`). Book a deck from a sandbox worktree and the
queue item points at `..\..\OneDrive\...` — which resolves to nothing when the
publish runner reads it from production hours later, and the post fails at its
slot with no one watching.

So `npm run carousel:book` belongs in production, after a release, never in a
sandbox. That is also why a deck cannot be booked ahead of the release that
carries the renderer it was designed for: `renderCarouselDeck` repaints from
whatever source the running checkout has, so booking from a checkout that is
behind repaints the deck in the OLD layout.

YouTube is not bookable at all — `IMAGE_REFUSALS.youtube` in `images.ts` says
why: the Data API has no picture endpoint and community posts are in no public
API. A carousel for YouTube is posted by hand, from the rendered slides in
`data/carousels/<carouselId>/`.

## Update and restart verification

Update history is recorded by `scripts/update-timing.ps1` in the configured
data directory's `update-history` folder, one atomic JSON record per attempt.
Use stopwatch durations, not the formatted elapsed clock, for step measurements.
Child build/start timings use `[update-timing]` log entries that the updater
stores under the active step. Do not save raw compiler output or credentials
in history. A failed history write must never stop an update. The sidebar's
Update history reads the latest 20 valid records without checking Git remotes;
an attempt without a completion record must not be shown as successful.

Production builds run through `scripts/build-app.mjs`. It sets `NODE_ENV` to
`production` and clears inherited `TURBOPACK`, `NEXT_PHASE` and `NEXT_RUNTIME`.
An update launched by a Turbopack server can inherit `TURBOPACK=1` even when
the build command selects webpack, mixing compiler runtimes and failing on
`/404` after a long compile. Keep `npm run build` on explicit `--turbopack`;
`npm run build:webpack` is the manual compatibility fallback. Only recognized
cache failures get an automatic clean retry. Release child output is streamed
into the update log while it runs, and build/start has a 15-minute limit.

`/api/update/progress` is the lightweight readiness endpoint. It reads the
release log and the process identity captured by `releaseRuntime()` at server
startup, without fetching Git remotes or rendering the home page. The card
unmounts its normal page contents while updating and polls sequentially with a
timeout. A new process reopens the same frame even if further commits have
landed during the build. Never use an empty pending-commit list as restart proof.

`start-server.ps1` starts Node in its own hidden console with separate log files
and verifies this endpoint before returning. `update-app.ps1` must not add a
second home-page readiness wait. Build reuse compares the stamped commit's app
inputs with HEAD and checks for local changes; a changed source or build config
still rebuilds. `src/instrumentation.ts` skips runtime initialization during
`phase-production-build`, so build workers do not load settings or start the
live pipeline. `src/lib/release/server-start.test.ts` exercises the Windows
launcher on an isolated fake server and verifies it outlives the launcher.

## Automation controls and scheduled podcasts

Automation controls live in `src/lib/automations` and are persisted through
`dataPath()`. Automatic entry points must honor the same saved pause state,
including pipeline advancement triggered by a status request. An enabled
setting or a successful scheduler exit does not prove an automation completed.
Pausing cannot recall posts already scheduled with an external platform.

Automation history uses daily append-only journals in `data/automations/history`
so separate scheduler processes cannot overwrite one another's events. Record
delivery transitions after queue state is saved; dry runs must not add history.
Worker completion and scheduling handoffs are separate from confirmed delivery.
Keep seven days, redact credentials, and let a history write failure leave the
posting action intact.

Local control APIs use `allowsRequestOrigin()` with the request Host header.
NextURL normalizes `127.0.0.1` to `localhost`, so comparing Origin directly to
`request.nextUrl.origin` rejects valid loopback browser requests.

Every `/api` request that is not GET, HEAD or OPTIONS goes through
`src/middleware.ts`, which refuses it with 403 unless `mutationOriginAllowed()`
passes: loopback host, same origin, and no cross-site fetch metadata. Local
programs that send neither `Origin` nor `Sec-Fetch-Site` (`curl.exe` in
`publish-runner.ps1`, the ingest CLI) pass; do not make them send one. A route that
an outside service must call, such as a webhook, has to be added to
`MUTATION_GUARD_EXEMPT` in `src/lib/security/mutation-guard.ts` with a reason
and must verify its own signature. `src/middleware.test.ts` fails if a new
mutating route is neither guarded nor on that list.

Podcast delivery uses a durable schedule and the server heartbeat. Feed
publication and Spotify ingestion are separate outcomes: a browser login does
not prove the app is connected or that Spotify has claimed the RSS feed.
Keep the one-time feed setup visible, and retain failed deliveries for retry.

## The brand kit

Who the app speaks for, its voice, the words it never uses, the dash rule, the
call to action and link per channel, the hashtag policy, the palette and the
carousel signature live in `src/lib/brand/` and nowhere else. The defaults are
code, derived from `docs/colateral-messaging.md` (`kit.test.ts` fails if the doc
and the defaults drift); Settings > Brand kit and `GET`/`PUT /api/brand-kit`
save overrides to `data/brand-kit.json`.

- A generator puts `brandPromptBlock(channel)` in its prompt and passes what the
  model wrote through `applyBrandRules(text, channel)`. Both are in
  `src/lib/brand/kit.ts`, which reads `data/brand-kit.json` on the server. Code
  that a client component imports takes the pure `defaults.ts` or the
  `useBrandKit()` hook in `client.ts` instead; `kit.ts` imports `node:fs`.
- Do not copy a rule into a prompt. `guard.test.ts` parses the source, ignores
  comments, and fails on the speaker's name or handles, the first name inside a
  string, a hand-copied list of banned words, a `runAi` call site whose prompt
  never reaches `brandPromptBlock`, code that calls a model SDK directly, and a
  kit-block file that never calls `applyBrandRules` or `applyBrandTitle`. Each
  exception is in the test's allow-list with its reason, per call site.
- A generator that only writes titles passes `{ titleOnly: true }` to
  `brandPromptBlock` (no hashtag or call-to-action lines) and runs the result
  through `applyBrandTitle`, which also drops any `#tag`.
- `prompt-parity.test.ts` holds every generator's prompt against
  `prompt-parity.before.json`, the prompts as they were before the kit. It lists
  the legacy lines each prompt dropped and checks the prompt differs only by the
  kit block; when you change a generator's own wording on purpose, update the
  fixture entry in the same commit.
- The carousel signature is drawn from `brandKit().carousel.signature`
  (`renderDeck.ts` on the server, `useBrandKit()` in `app-provider.tsx`). The
  Profile card's channel name and handle no longer feed it.

## The approval hold

Settings > Publishing sets each channel (YouTube Shorts, Instagram, TikTok,
Facebook, Threads) to `auto` or `hold`, saved in `data/review-policy.json`. All
`auto` is today's behaviour exactly. Under `hold`, a post that has not been sent
(a pending leg with no attempts and no platform id; a pending Threads row) waits
until someone approves it from the Awaiting approval list on the Uploading
Center: `PublishQueue.duePlatforms` and the Threads runner skip it, so it is
never claimed and no attempt or retry is spent. Approving stamps `approvedAt`.
The board's explicit Publish now counts as approval; a post already on a
platform is never held; a Threads post nobody approved before its slot plus the
late grace is skipped, as any missed slot is.

- A READ OF THE POLICY FILE NEVER FAILS OPEN. `readReviewPolicyState` tries a
  read three times, 25 ms apart, then returns the last good policy, or holds
  every channel when there never was one; it never caches a failure and
  carries an `error` that the Uploading Center and Settings show as a banner.
  Only ENOENT means missing, and a missing file is the defaults; any other
  stat error is an unreadable file. Do not return the defaults from a catch
  block. `PUT /api/review/policy` answers 409 with the read error and leaves an
  unreadable file alone.
- APPROVING IS A RELEASE, NOT A STAMP (`release.ts`, `PublishQueue.releaseLegs`).
  A leg whose slot is older than `REARM_MAX_SLOT_AGE_HOURS` (24) goes to the
  next free slot for its platform; at most `shortsPerDay` shorts per platform
  per local day (YouTube also its upload budget) go out in place, the rest take
  later slots; a post that holds other platforms is split so its other legs keep
  their schedule (the copy takes no `buffer` or other delivery state, and
  `planMirror` skips a clip already on a platform, so the split copy is never
  mirrored onto platforms the clip went out on). Switching a channel from hold
  to auto runs the same release first, but only for legs whose slot is at or
  after `heldSince` for that channel (recorded in the policy file when it went
  on hold); a leg that was already overdue before the hold is left exactly as
  it was. It answers 409, staying on hold, if some post has no slot left.
  Threads needs none of this: it skips a late post instead of firing it.
- `POST /api/review/approve` takes `{ channel, id }` or `{ keys }`, the exact
  `channel:id` keys on screen, and approves only those that are still waiting.
  There is no approve-everything call. Approve and Approve all are `destructive`
  on the canvas surface, and the canvas cannot switch a held channel to auto.
- `POST /api/review/hold` takes `{ channel, id }` and puts one unsent leg back on
  hold (`PublishQueue.holdLeg`). A leg that has already failed a try is not
  covered by the hold, so without this it goes out as soon as it can. It answers
  409 for a leg that is sent, being sent, or on a channel set to auto.
- A retry or re-arm keeps a leg or post that had already been sent released
  (`keepReleased` in `rearm.ts`, `retryItem` for Threads); one that was never
  sent goes back to waiting for approval.

The calendar and Day Summary read a held post as "awaiting approval", never
"overdue" (the master-calendar routes pass `heldFrom(policy)` into
`buildMasterCalendarEvents`). The existing long-form YouTube private hold
(`reviewHold.ts`) is a different thing and is untouched.

## Tests

`npm test` is the suite (`vitest run`). It used to be a PowerShell script that
compiled and ran a single file, which is how a green `npm test` sat next to a
dozen failures for so long.

It is hermetic, and has to stay that way — it used to read the live tokens
of whichever checkout it ran in, and asserted against a real YouTube refresh
token. `vitest.setup.ts` holds the three seams:

- **Data.** Every path into `data\` goes through `dataPath()` /
  `dataRoot()` (`src/lib/paths.ts`), which the setup points at a fresh temp
  directory. New code that touches `data\` must use that helper, not
  `path.join(process.cwd(), "data", …)`. Miss it and the test reads the
  running app's queues; `dataRoot()` throws under vitest if the override is
  ever lost, so the failure is loud rather than silent.
- **Environment.** Every app-owned variable (`YOUTUBE_*`, `TIKTOK_*`, `IG_*`,
  `FB_*`, `THREADS_*`, `PUBLISH_*`, `S3_*`, model keys …) is deleted before
  the suite runs. A test that needs one sets it with `vi.stubEnv`.
- **Timezone.** Pinned to `America/Toronto`. The Execution dashboard works in
  local dates, so a fixture written as midnight UTC lands on the previous day
  here. Write fixture timestamps at midday.

