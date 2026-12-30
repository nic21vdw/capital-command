# CoLateral Marketing

Read `AGENTS.md` first. It covers how a change reaches the running app —
the production checkout stays on `main` and is never edited; work happens
in a sandbox worktree on a branch cut from `main`. The rest of this file is
subsystem conventions.

## Updating the app from inside it (`src/lib/release`)

The banner and the sidebar's "Check for updates" (above Settings) both offer
the release that `update-capital-command.bat` runs. `/api/update` reads the
status and starts the script; it never merges, rebuilds or restarts anything
itself.

- "There is an update" means THE RUNNING BUILD is behind `main`, not the
  checkout: `next start` serves `.next`, so a merge that never rebuilt is still
  stale. `status.ts` compares `.next/BUILD_COMMIT`, not `HEAD`.
- Only the production checkout on `main` may release, and `POST /api/update`
  re-checks that itself — the UI hiding a button is not the gate.
- CLEAR `.next/cache` with the rest. Keeping Next's incremental compile cache
  looks like free speed — a warm build is ninety seconds against nine minutes
  cold — but a warm build against the RELOCATED `.next` (reached through a
  junction, because OneDrive locks build output) fails in `Collecting page
  data` with `Cannot find module for page: /_document` or a missing webpack
  chunk. `start-server.ps1` then clears it and rebuilds cold anyway, so keeping
  it buys a failed build on top of the cold one. Measured twice. A sandbox
  worktree is not evidence here — it is outside OneDrive and builds in place.
- No validation is duplicated in TypeScript. `update-app.ps1` refuses a dirty
  or ahead checkout and backs out a conflicting merge; a second copy of those
  rules here would only go stale.
- The release kills the server running the request, so it must outlive it AND
  survive a tree kill: `run.ts` launches it through `Start-Process`, which
  gives it its own hidden console and an immediate orphan. Do NOT go back to
  `spawn(..., { detached: true })` — on Windows that PowerShell child exits 0
  without executing a line, which is how "Install and restart" appeared to
  work for weeks while doing nothing at all. `run.test.ts` guards it.
- The script writes `update-app.log` itself, given `-LogPath`. Redirecting the
  child's stdio cannot work once it has its own console, and an empty log is
  invisible: the banner shows the last `==> ` step and any `ERROR:` line, so a
  release that dies mid-way says so instead of spinning forever.
- THIS REPO HAS TWO REMOTES AND THEY ARE NOT THE SAME THING. `github` is where
  work lands — agent sessions merge pull requests there. `origin` is a local
  bare repository under `C:\Users\nic21\GitOrigin`, the backup hub for every
  one of Nic's repos, which `backup-to-github.ps1` syncs DOWN from GitHub on a
  schedule. Watching one of them is wrong in both directions: only `origin` and
  a merged pull request is invisible until the nightly backup, only `github`
  and a release made offline looks like it never happened. So `status.ts`,
  `update-app.ps1`, `dev-worktree.ps1` and `start-capital-command.bat` all
  enumerate `git remote` and take whichever copy CONTAINS THE MOST, by
  ancestry — never by date. The choice is `pickMostAdvanced` in `refs.ts`,
  tested there.
- THE RELEASE PUSHES TO EVERY REMOTE. Dating the changelog is a commit the
  release makes itself, and pushing it to only one remote is what made the two
  drift apart in the first place — `main` on GitHub and `main` in the backup
  each held commits the other did not, and every later release met them as a
  conflict in the one file every change touches.
- GITHUB IS OPTIONAL, still. Every fetch and push is best effort: a worktree
  shares this repository, so the commits are already local. Never let a network
  call become fatal — under `$ErrorActionPreference = "Stop"` a native command
  writing to stderr is a TERMINATING error, which is how an unreachable remote
  used to kill a release before it printed a word.
- One `ReleaseProvider` holds the status for the whole shell. Every check costs
  a `git fetch`, and two components polling separately would disagree on
  screen. Any new surface reads `useRelease()`.
- Decisions about what a surface SAYS live in `shared.ts`
  (`shouldShowBanner`, `updateCheckState`) and are tested there — every way of
  getting them wrong is silent, and that file is also the only half of the
  module the client bundle may import.

## Sourceflow Agents (`/agents`, `src/lib/agents`)

The agent command centre runs a bounded team of specialist model calls in
parallel, then asks an orchestrator to reconcile their work. Agent transcripts,
steps and approvals live in `data/agents/runs.json` through `dataPath()` and do
not belong in the main app-data document.

- OpenAI and xAI credentials stay server-side in `.env`; API responses expose
  only configured booleans and model labels.
- Model output never changes app state directly. It can only propose an action
  from the allowlist in `actions.ts`, and a user must approve that exact action
  before its validated executor runs.
- Publishing, token changes, deletes and scheduled-task registration are not
  agent tools. Do not add them without a separate fail-closed approval design.
- Keep provider transport behind `provider.ts`, team behavior behind
  `orchestrator.ts`, and durable history behind `store.ts` so the UI and model
  cannot bypass the safety boundary.

## Live voice (`/agents`, `src/lib/voice`)

A speech-to-speech session (OpenAI Realtime or Grok Voice) that can call app
tools while you talk. Read `src/lib/voice/README.md`.

- SUBSCRIPTION FIRST. Grok Voice runs on a SuperGrok / X Premium OAuth sign-in
  (`xaiAuth.ts`, device code against `auth.x.ai`, tokens in
  `data/voice/xai-oauth.json`), because a client secret minted with that token
  is billed against the subscription. `XAI_API_KEY` is the fallback, not the
  plan. OpenAI has no such route — ChatGPT Plus does not cover the realtime API
  — so it stays the second option. Do not make an API key the happy path again.
- The API key NEVER reaches the browser. `/api/voice/session` exchanges it for a
  short-lived vendor session secret and builds the whole `session.update`
  payload server-side, so provider quirks stay testable in Node.
- `tools.ts` is the allowlist and it is enforced twice: the action tools are not
  loaded into the session unless it is armed, and `/api/voice/tool` re-checks
  against a server-held grant. Publishing, scheduling, deletes, token changes
  and scheduled-task registration are not tools at all — same line as the agent
  team. Every action tool stops at "ready to schedule".
- A voice turn cannot wait on a four-hour fan-out: long tools start work, return
  an id and are polled.
- THE ORCHESTRATOR DOES THE WORK. Its failure mode is narrating — reporting a
  broken run back instead of fixing it — so every capability it describes must
  exist as a tool: `open_screen` puts a screen on the display, and
  `retry_pipeline_stage` / `render_topic_segment` start real work.
  `pipeline_run_status` returns `retryableStages`, which is what tells it what
  it may fix. When a new way of un-sticking a run appears in the UI, give it a
  tool too or the answer goes back to being advice.
- WHAT CAN BE RETRIED IS DECIDED ONCE. `repairable.ts` is a leaf (no store
  imports) and `runOverview` puts its answer on every overview as `retryable`,
  so the Retry buttons on the pipeline page, `POST /api/pipeline/<runId>` and
  the orchestrator all offer exactly the same set. Never re-derive it in a
  component.
- Repairs live in `src/lib/pipeline/repair.ts`, not in the tool layer. Every
  stage in `advanceRun` is guarded by a marker ("already tried and gave up"), so
  a repair CLEARS that marker and lets the run advance itself; the only special
  case is a long-form export left `processing` by a restart, which is retired
  first (`isExportRendering` is how a stalled render is told from a live one).
  The `podcast` stage is deliberately not repairable — retrying it would
  publish, and the orchestrator does not publish.
- Nic names streams, not ids. Pipeline tools take `runName` and resolve it
  themselves (`runReferenceFrom` tolerates whatever the model calls the
  argument); an ambiguous name comes back as a question, never a guess.

## X Drafts (`/x-drafts`, `src/lib/x-drafts`)

Nic posts to X by hand and wants a steady supply of drafts in his X voice, with
every draft also going out on Threads without him.

- The Threads tick (`threadsTick`) starts `ensureXDraftsInBackground`: today's
  batch if none was written and its last slot has not passed, and tomorrow's
  after `X_DRAFTS_WRITE_AHEAD_HOUR` (17). One write at a time per process
  (`globalThis`), and a failed day waits `X_DRAFTS_RETRY_MINUTES` before trying
  again. The writer is Opus through `claude -p` (`writer: "claude-code"`,
  switch `X_DRAFTS_WRITER`), falling back to the configured models.
- There is NO idea-library fallback. A day the writer cannot fill stays empty
  and says why; stock copy must never go out under his name as a hot take.
- `draftProblem` is the gate: a model or product named in the first line, a
  call to action at the end (`endsOnCallToAction`, the third of the three Cs in
  `voice.ts`), no link in the post, at most 480 characters (so the Threads copy is never cut),
  no brand-kit blocking violation, and `breaksPersona`: nothing that calls
  CoLateral engineering or structural software or talks about selling to
  engineering firms. His public persona and his engineering work stay apart.
- Each draft is booked on the Threads queue as an `origin: "pipeline"` item
  with `sourceDraftId`, from the first account only, `X_DRAFTS_THREADS_OFFSET_MINUTES`
  (30) after its X slot, never sooner than `X_DRAFTS_MIN_LEAD_MINUTES` (60) from
  the write. It is not approved on booking: a review hold still holds it.
  "Don't post" skips its Threads item unless sending has started.
- FACTS ARE READ, NOT REMEMBERED (`liveFacts.ts`, `liveFactSources.ts`). Before
  each batch the writer reads the stream ledger, the subscriber count, the
  analytics store's YouTube rows, the desktop releases on GitHub and merged
  pull requests on `main` of the CoLateral and Arcade checkouts. Builders are
  pure and tested; a source that fails keeps its last good read in
  `data/x-drafts-live-facts.json`. `publicSafe` drops anything that names
  engineering, VB&S, revenue or a secret before a fact reaches the prompt.
  Hand-written `data/x-drafts-facts.json` entries still come first. `mixFor`
  alternates model takes with one topic slot per fact topic, rotated by date,
  so the feed covers several things he is doing and never one.
- The phone page is static HTML uploaded to the media bucket at
  `x-drafts/<random key>/index.html` (`noindex`), rebuilt after every write and
  status change. It needs `S3_PUBLIC_BASE_URL`; without it the screen says so.
  Its "Posted on X" marks live in the phone's own storage.

## Podcast / Spotify (`/podcast`, `src/lib/podcast`)

Every long-form edit also goes out as a podcast episode. Spotify has NO write
API for creators — the Web API is read-only and the Distribution API is open
only to licensed hosts — so the app IS the podcast host: it writes an RSS feed
to the same R2 bucket the publisher uses and Spotify pulls from it.

- Do not replace this with a headless-browser upload into Spotify for Creators.
  The feed is the sanctioned route, it is less work, and a scripted upload
  breaks on every UI change.
- ONE manual step, ever: submitting the feed URL once and clicking the link in
  Spotify's verification email. That is why a valid owner email is a hard
  requirement in `feedProblems` — a feed nobody can be emailed cannot be
  claimed, and it only fails after submission.
- The feed needs `S3_PUBLIC_BASE_URL`, not just the other `S3_*` variables. An
  RSS enclosure cannot be a presigned URL: those expire and Spotify re-reads the
  feed for the life of the show.
- `feed.ts` is pure and holds every rule Spotify judges the feed on (tags,
  ordering, escaping, `feedProblems`), tested without a network. `publish.ts`
  does the upload; `store.ts` owns `data/podcast/show.json`.
- The pipeline's `podcast` stage schedules the finished MP3 in the durable
  delivery queue. The server heartbeat publishes due episodes, keeps setup
  blockers waiting without spending upload retries, and recovers expired
  upload claims. Never call the scheduler from a separate process: the running
  app owns this queue too.
- Shorts never become episodes.
- See `src/lib/podcast/README.md`.

## Channel ingest from inside the app (`/api/ingest`)

The daily scan can now also be driven from the app — the voice console and the
Channel ingest panel both do it — as a background job in a `globalThis` map
(`src/lib/ingest/service.ts`), one scan at a time.

- The in-app scan talks to ITSELF, not to `APP_BASE_URL`: the route calls
  `setAppBaseUrl(request.nextUrl.origin)` first. Without that, a sandbox
  worktree on port 3100 would inherit `APP_BASE_URL=http://localhost:3000` from
  the copied `.env` and drive the PRODUCTION app's pipeline. Keep that call on
  any new entrypoint that starts a scan in-process.
- The CLI (`npm run ingest:scan`) is unchanged and still goes over HTTP, because
  it is a separate process and the pipeline's run map has one owner.

## Which stream a screen is about (`streams.ts`, `StreamProvider`)

Every Formats screen is a view of ONE recording, but each was a flat list of
everything the app had ever made, and the open run lived in the Pipeline page's
own state — so walking down the sidebar lost it and nothing on screen said what
you were looking at. `StreamProvider` holds that selection above the routes.

- `src/lib/pipeline/streams.ts` is the ONE place that maps a stream to each
  screen's piece of it. `STREAM_LINKS` may only name a param the target page
  ALREADY reads: a link carrying an id nobody reads is worse than no link,
  because the sidebar then claims a filter that is silently not applied.
- A stream with no piece on a screen yet gets the PLAIN href. `?longform=undefined`
  filters to nothing, which reads as "this stream made no carousel" when the
  truth is "not written yet".
- The list rides the badge's existing `GET /api/pipeline?summary=1` poll — the
  shell knowing what you are working on costs no extra request. The SELECTION
  is localStorage; the list is cached in sessionStorage because each route
  mounts its own `AppShell`, so the provider remounts on every navigation and
  would otherwise blink the name out and back in.
- Opening a run on the Pipeline page (`?run=`) IS choosing what you work on.
- Only leaf components read the query string, each behind its own `Suspense`.
  Putting `useSearchParams` in the provider prerenders EVERY page as an empty
  fallback.
- `next build` rejects `setState` inside an effect, so a screen syncing itself
  to a param derives it during render (a "last param" state that resets the
  manual pick) rather than an effect — see `clip-generator-page.tsx`.
- The nav label and the page title are the same words. They drifted on five of
  nine screens ("Short Clips" vs "Clip Generator"), which is most of why the
  app felt scattered. Keep them equal when adding a screen.

## Stream Pipeline (`/pipeline`)

One stream in (VOD link or uploaded file) → every format out, ready to
schedule. `src/lib/pipeline/runs.ts` is the orchestrator: a run stores a
shared clips source id plus references into the existing subsystems (the
long-form project, the clip job, the carousel, the publish queue) — it owns
no media of its own. `runOverview` both reports and ADVANCES the run
(auto-export the long-form edit when analysis is ready, extract the MP3 from
the finished export, write the carousel + text posts from the transcript),
so polling `GET /api/pipeline` is what drives runs forward and every step is
idempotent behind an id check.

- When a NEW output format is added to the app, wire it into the pipeline:
  a stage in `runs.ts` (+ `types.ts`), a row in
  `src/components/pipeline/pipeline-page.tsx`, and a count in the
  scheduler-stage summary.
- Pipeline runs are owned by ONE process: a `globalThis` Map flushed to
  `data/pipeline/runs.json`. Anything outside the Next server that wants to
  start or advance a run must go through the HTTP API (`POST /api/pipeline`,
  `GET /api/pipeline`) — see `src/lib/ingest/pipelineClient.ts`. Importing
  `@/lib/pipeline/runs` from a separate process (a CLI, a scheduled task)
  gives it a second copy of that Map and the two clobber each other's
  `runs.json`.

## What a stage says about itself (`runs.ts`, `repairable.ts`, `status.ts`)

- A SKIP BY DESIGN IS NOT A FAILURE. `stage("skipped", …)` means nothing to work
  from (no speech, one continuous topic, no audio track) and offers no retry;
  `gaveUp(…)` means it tried and failed, and that is what puts a Retry button on
  the row. Getting this wrong is a permanent amber banner and model calls that
  land back on the same skip.
- A step that fails `GIVE_UP_AFTER` times in a row stops being retried by
  `advanceRun` and reports as an error the user can act on (`run.failures`).
  Without it a deleted source left the stage saying "Creating the long-form
  project…" forever.
- `runListStatus` decides how a run reads in a list, and it is tested. A run
  with broken stages must never read as "Finished".
- The server advances runs on its own (`heartbeat.ts`, wired in
  `src/instrumentation.ts`). Polling from a page still works and still advances;
  the heartbeat is what covers a closed tab.

## The last mile (`queueOutputs.ts`)

"Ready to schedule" used to mean a person still had to schedule it, one clip at
a time, and the long-form video and its topic segments could not be scheduled at
all. `planRunOutputs` collects everything a run produced that has a file and is
not already in the publish queue; `queueRunOutputs` books them.

- Long video goes to `LONG_VIDEO_PLATFORMS` only. A ten-minute segment posted as
  a Reel or a TikTok is a rejection, not a post.
- AND IT IS NOT A SHORT. `enqueue({ format: "long" })` is what says so: the
  Shorts gate in `vertical.ts` (three minutes, 9:16) belongs to short-form posts
  and used to run on everything, which refused every long-form edit the pipeline
  ever produced. `format` defaults to `"short"`, so only the pipeline's
  `longform` / `segment` kinds opt out — and a long-form file is posted exactly
  as rendered, never reshaped.
- ONE OUTPUT PER SLOT (`assignSlots`, tested). The Uploading Center treats a
  taken slot as taken; double-booking is how one day posts twice and the next
  posts nothing.
- Dedupe is by resolved file path against the live queue, so pressing the button
  twice cannot queue the same video twice — and `enqueue()` refuses a duplicate
  underneath it either way (see below).
- The first slot offered is TOMORROW's, never one left in today.
- One failure never stops the rest, and every failure is named back to the user
  — a silent gap here is a day with nothing posted.
- Nothing here publishes. It writes the same queue the Uploading Center writes,
  at a future slot, for the publish runner.
- `queueWhenReady` is a STANDING instruction set by the button, drained by the
  heartbeat (`queueReadyOutputs`) and cleared when the run settles. It exists
  because the click happens while segments are still rendering. It can only
  book what the same plan would have booked, deduped by file path, so it can
  never queue something twice or something he unticked in a later plan.

### Car yaps are already on YouTube (`carYaps.ts`)

The "Yapping Until I Can Buy a Nicer Car" series is posted to the channel live.
An edit of one booked back to YouTube spends a daily upload slot to duplicate
what is already there — 17 were booked and pulled by hand on 2026-08-20 — and
the pipeline makes another every time a car yap runs through it. `collectLongform`
refuses them by title, whatever their length. The Instagram vertical cut of a
car yap is a different thing and is wanted; only the YouTube long-form booking
is refused.

## The running app owns the publish queue (`queue.ts`)

`publishQueue()` is a process-wide singleton that keeps the whole queue in
memory and serializes it back over `data/publish-queue.json` on every save. A
save now takes the queue's lock file, re-reads the file, and merges item by item
before it writes (`queueMerge.ts`): an item the other process added or deleted
survives, and two edits to different fields of one item both land. Only when both
sides changed the SAME field does the newer `updatedAt` win, so a second process
moving a `publishAt` the app also moved can still lose that one field. A platform
leg is the exception: one that has a `postId`, a `publishedAt` or a published
status always beats one that does not, and between two retrying legs the higher
attempt count wins, so a stale writer can never un-publish a post and trigger a
second upload. `claim()` checks the stored leg under the lock too and returns
false unless it is still due and unclaimed, which is what keeps two runners from
both uploading the same leg. Before
this, a second process's edit was reverted the next time the app saved anything,
and it looked like it worked — the file was right, the audit log recorded it —
and then it was silently gone.

That is why the publisher CLI is a maintenance tool and not a second door into
a live queue. Anything that has to change scheduled times while the app is
running should still go through the app's own HTTP API, in-process:

- `POST /api/publish` with an explicit `publishAt` books a video at a chosen
  slot, which is how to place something outside the earliest-free-slot order
  `planRunOutputs` deals in. A carousel books through
  `POST /api/studio/carousels/:id/book` (a one-off to Instagram/Facebook, via
  `enqueueImagePost`) or the pipeline's booking sheet. TikTok, YouTube and
  repeating carousel schedules are only reminders on `carousel.schedules`.
- `PATCH /api/publish/:id` renames, `DELETE /api/publish/:id` removes.

If a file-level edit is unavoidable, stop the server first or restart it after
(`scripts/stop-server.ps1`, then `npm run start` — that serves the existing
`.next` and is not a release), and confirm the times through the API afterwards
rather than by reading the file.

Two related things the queue does not do for you. Facebook holds a natively
scheduled Reel 29 days out at most, so a post moved beyond that window keeps
whatever time Facebook already took — delete the Page post and set the leg back
to `pending` so it goes up with its other platforms. And YouTube holds its own
`publishAt`: a moved item that is already `scheduled` on YouTube needs
`updateYoutubeVideoPublishAt` too, which is what `frontload --push` exists for.

## Writing state files (`src/lib/storage`)

Every JSON file under `data/` is written through `atomicWriteJson` /
`atomicWriteFile` (`atomic-json.ts`): a uniquely named temporary file in the same
folder, fsynced, renamed over the target with a bounded retry on Windows
`EPERM`/`EBUSY`/`EACCES`, and unlinked in a `finally` if anything fails. It
never falls back to writing the target directly - a full disk during that
fallback is what emptied the publish queue - so a write that cannot be swapped
in throws and leaves the old file exactly as it was. Do not hand-write a
tmp-then-rename again; call the helper.

A store that more than one process writes also takes `withFileLock`
(`file-lock.ts`): an `O_EXCL` lock file `<target>.lock` holding the holder's pid,
taken over when that pid is gone or the lock is older than 30 s. The publish
queue, the Threads queue and heartbeat, the app document and `createJsonStore`
files use it. Stores written by one process (clip jobs, pipeline runs, long-form
projects, the music, SFX and podcast files) use the atomic write only.

The `.env` that Settings edits goes through the same helper (`envFile.ts`,
`writePublicBaseUrl`): writes are serialised in-process, every duplicate `KEY=`
line is rewritten, and comments, CRLF and a BOM survive.

`sweepStaleTmpFiles` runs once at server start (`instrumentation.ts`) and removes
`*.tmp` files under `data/` that are more than an hour old and whose target has no
live lock.

## Two things the publisher must never do (`schedule.ts`, `duplicates.ts`)

A batch booking once put a run's whole output onto the channel inside one
morning — the same shorts more than once — and YouTube locked the account out of
uploading for the rest of the day. Both halves of that are now rules with a leaf
module each, and BOTH are enforced at `enqueue()`, the one door every route into
the queue goes through (Uploading Center, the editor's Schedule Short menu, the
pipeline's booking sheet, the ingest scan, the CLI, `/api/publish`).

- NOTHING IS SCHEDULED FOR THE DAY IT IS BOOKED. The earliest slot is TOMORROW
  in `PUBLISH_TIMEZONE — `schedule.ts` says so, `generateSlots` marks a slot
  `bookable`, and every picker, the auto-assign, the agenda board and
  `planRunOutputs` filter on that field rather than on `past`. A picker can be
  bypassed, so `enqueue()` refuses a same-day time outright; `allowSameDay` is
  for a person typing it, never for anything automatic. The rule is about the
  CALENDAR DAY, not a number of hours — "24 hours out" would still let two
  batches land on one day.
- NOTHING IS QUEUED TWICE. `duplicates.ts` asks whether the queue already
  carries these bytes (the file, its pre-vertical original, every picture of a
  deck) or the same clip retitled (same `jobId`, same normalized title). A
  fully-failed post is not a duplicate — re-scheduling it is the point.
- A YOUTUBE ITEM UPLOADS THE MOMENT IT IS QUEUED (`queue.duePlatforms` — that is
  what makes the schedule survive downtime), so booking three weeks ahead still
  sends every file today. The runner therefore stops at
  `YOUTUBE_DAILY_UPLOAD_BUDGET` uploads per quota day and reports the rest as
  `deferred`: untouched, unclaimed, no attempt counted, sent after the reset.
  The cap counts FRESH uploads only — resuming or finalizing a video that is
  already on the platform is not a new upload.
- The channel itself is the last check (`duplicateGuard.ts`): a video whose
  title is already up in the last 30 days is not uploaded again. It fails OPEN
  — a 403, a timeout or an empty read must never stop a legitimate post. The
  matching audit is `GET /api/publish/youtube-channel/duplicates`, which reports
  repeated titles on the channel and repeats on the queue, and changes nothing.

## Old TikTok posts (`tiktokBacklog.ts`)

About 326 TikTok legs never went out and Nic wants them kept. They go out one per
time in `data/tiktok-backlog.json` (off by default, listed ids only) through a
forced TikTok-only run, so their old `publishAt` never fills a day's Shorts limit.
Do not approve them in bulk (that moves them into future slots) and do not switch
TikTok back to Auto: legs older than the hold would all come due at once.

## Sponsored posts (`paidPartnership.ts`)

`paidPartnership: true` on a queue item sets `paidProductPlacementDetails` on the
YouTube upload and `is_paid_partnership` on the Instagram container. No other
platform's label can be set from here, so `enqueue`, the mirror, the Threads
mirror and the runner all refuse or skip a sponsored post there. The flag is
only read when the post is sent: a video already on YouTube is ticked in Studio.

## Winner multiplier (`src/lib/winners`, `npm run winners:scan`)

A post that beats its platform's median by 2x gets remade, with a NEW hook, as
a Short script, a Threads post and a tweet draft, plus a retest inside 7 days.
Drafts only: it never posts, books or touches a queue.

- `detect.ts` is pure and tested. Each post is compared with the same
  platform, account and format AT THE SAME AGE (`metricsAtAge`, capped at 7
  days), against posts from the last 120 days; only the last 30 days can win,
  nothing under a day old, at least 10 peers, and a floor of 200 views or 10
  engagements so two likes against a median of one is not a winner. Platforms
  with no view counts (Instagram and Facebook without insights) are judged on
  engagements. One clip that won on two platforms is one idea.
- X IS NEVER READ (Nic, 2026-11-27). X winners come only from
  `data/winners/x-posts.json`, which Nic fills by hand. No scraping, no browser
  automation, no X API.
- `remix.ts` holds the prompt and every gate: the tweet must pass the X Drafts
  `draftProblem`, the Threads post stays under 500 characters with no link and
  opens differently from the tweet, the Short is under 45 seconds spoken, no
  hook repeats the original or each other, and nothing breaks the persona.
- The writer is Opus through `claude -p` (`WINNERS_WRITER=off` to skip). An
  idea drafted once is never redrafted; `data/winners/winners.json` is the
  record and `report.md` beside it is the readable copy.

## Experiments and learned posting times (`src/lib/experiments`, `analytics/bestTimes.ts`)

Both read the analytics store (`data/analytics/metrics.json`) and neither ever acts on its own.

- AN EXPERIMENT IS OPT-IN PER CLIP. `createExperiment` is called from `POST /api/experiments` and nowhere else,
  and that is called only by Start test in the Uploading Center's `experiment-panel.tsx`. `optIn.test.ts` fails
  if the pipeline, ingest, autopilot, runner or `enqueue` ever reach it.
- A variant is a queue item per platform (title test: the title; hook test: the caption's opening line).
  Every variant carries the same caption body and hashtags so only the tested thing differs.
- THE DUPLICATE GUARD STILL MEANS WHAT IT SAYS. A clip that is already on the schedule is refused before anything
  is booked; the first booking then goes through `enqueue` unaided and only the experiment's own later bookings
  pass `allowDuplicate`. A hook test refuses YouTube, whose channel guard will not take one title twice in 30 days.
  Thumbnail tests are refused: a queue item has no per-variant thumbnail.
- NEVER TWO VARIANTS OF A VIDEO ON ONE PLATFORM AND ACCOUNT WITHIN 48 HOURS (`spacing.ts`). `plan.ts` picks open
  slots at least 48 real hours apart (a DST change makes "two days at the same clock time" 47 hours). Schedule
  repair and shuffle can still move an item later, so `evaluate.ts` re-checks the times the posts actually went
  out and settles as "confounded" rather than scoring a spoiled test.
- SCORING (`evaluate.ts`, `winner.ts`, `baselines.ts`). Each post is read at the variant's window (72 hours) by
  `metricsAtAge`, which interpolates the daily snapshots and refuses a bracket wider than 4 days. Views and
  engagement rate are divided by the median for the same platform and account, computed WITHOUT the experiment's
  own posts, and need 5 earlier posts. A variant under 100 views is "not enough data"; a lead under 10% is a tie.
  Once decided, the decision is written into `data/experiments.json` (by the GET that notices it) and never
  recomputed, because the account median keeps moving.
- BEST TIMES (`bestTimes.ts`). Views at 48 hours by local publish hour in PUBLISH_TIMEZONE, per platform, account
  and weekday or weekend, log-scaled and shrunk toward the account's mean with neighbouring hours blended in.
  An account needs 20 posts, an hour 3; the suggestion keeps the grid's size, never puts two slots in
  neighbouring hours, and keeps the minutes of a current slot. Only hours already posted at can win. Threads and
  long-form videos are left out (their cadence is not this grid).
- THE ONLY WRITE IS A CLICK. Use these slots calls `PATCH /api/automations/cadence`, the cadence editor's own path
  (`saveCadence`), from `applySuggestedSlots` in the Performance page. `bestTimesApply.test.ts` fails if the
  learning, its read route or anything scheduled imports the writer.

## Automatic channel ingest (`src/lib/ingest`)

A daily scan reads the YouTube channel and runs each NEW LIVE STREAM through
the whole Stream Pipeline unattended, stopping at "ready to schedule" — it
never publishes, UNLESS `settings.autoScheduleOvernight` is on. That one
setting is the only thing that lets an unattended run book its outputs into
the publish and Threads queues (which do post, at their slots, with copy he
has not read), it is OFF unless he sets it, and the decision is made
server-side in `POST /api/pipeline` — never taken from the request, because
the scan asks for it every time. Any single run can still be stopped from its
Scheduler row. Live streams only by default (`--all` widens it to ordinary
long-form uploads). Two guards stop it re-ingesting the app's own output:
exact provenance (`platforms.youtube.postId` in the publish queue) and a
Shorts shape heuristic. The ledger (`data/channel-ingest.json`) records what
has been taken in; only a SETTLED pipeline run counts as done, so a timeout
is retried rather than lost. See `src/lib/ingest/README.md`.

## TikTok Direct Post consent (`tiktokPost.ts`, `tiktok-consent.tsx`)

TikTok's review of Direct Post is a review of this panel against its published
Direct Post guidelines, line by line. `docs/TIKTOK-RESUBMISSION.md` holds the
gap table; keep it true when the panel changes.

- The rules live in `tiktokPost.ts` and are enforced three times: the panel and
  Schedule (`consentBlocker`), `/api/publish` (`consentProblem`) and the adapter,
  which re-reads `creator_info` before every direct post. A rule added to the
  panel alone is not a rule.
- Nothing is ever preselected: audience, Comment, Duet, Stitch, the content
  disclosure switch and its two boxes all start unset, and switching the
  disclosure on ticks neither box. `consentedAt` is stamped only by ticking the
  consent box and is cleared by changing any answer; a direct post without it is
  refused everywhere.
- The Music Usage Confirmation line is shown on every direct post, not only a
  disclosed one. Its wording and the 'Promotional content' / 'Paid partnership'
  labels are TikTok's own; the tests pin the exact strings.
- `creator_info` is limited to 20 calls a minute per token, so the panel reuses
  an answer for 30 seconds (`use-tiktok-creator-info.ts`) and no longer. Its
  avatar link expires after two hours.
- A refusal can arrive as a 200 with an `error.code` in the body or as a 4xx;
  `creator_info` does both for `spam_risk_too_many_posts`,
  `reached_active_user_cap`, `rate_limit_exceeded` and
  `spam_risk_user_banned_from_posting`. All surface as `CreatorCannotPostError`;
  the adapter defers through `throttleFor` or, for the ban, fails. The wait times
  live once, in `tiktokThrottle.ts`, shared with the inbox flow.
- The inbox flow (no `item.tiktok`) must stay byte-for-byte what it was: no
  `creator_info` call, no duration probe, no consent. It is the only route open
  to the sandbox key.

## Threads autopilot (`src/lib/threads`)

A scheduled task ticks every few minutes; each tick plans today's batch if it
isn't on the queue yet (DeepSeek writes the pack via `ensureDailyPack`) and
posts whatever is due. Both halves are idempotent, which is what makes a dumb,
frequent scheduler safe.

Each connected Threads account posts ONE version of every idea — the pack's
punchy `text` or its warmer `threadsVariant` — which is why the pack writes
both. Two accounts posting the same wording would read as mirrored spam.

- The app owns `data/threads-queue.json`. Anything outside the Next server
  (CLI, PowerShell task) must go through `/api/threads`, never import
  `@/lib/threads/queue` — a second in-process copy clobbers the app's writes,
  same trap as the Stream Pipeline.
- A BADLY missed slot is skipped, and past slots are never scheduled. The whole
  point is that an offline morning can't dump a backlog into the feed — but
  "never fired late" is too strong, and stating it that way put a false promise
  on screen once. Two things soften it, both on by default: `lateGraceMinutes`
  (`THREADS_LATE_GRACE_MINUTES`, 45) still sends a slot that is merely late,
  and `catchUpToday` (`THREADS_CATCHUP`) RE-LAYS a day that fell behind across
  the hours left in it. Preserve the spirit when touching `runner.ts` /
  `plan.ts`, and read the config before describing this in the UI.
- A slot is past/future by its OWN time, never the per-account offset, so the
  accounts can never drift out of step at the edges of the day.
- Planning is CHECK, generate (minutes), then APPEND — three steps, not one
  atomic write. The append re-checks that nothing landed on the day meanwhile
  and drops its own batch if it lost the race; without that, two overlapping
  ticks each see an empty day and every slot gets posted twice.
- Never put a token in an API response or a log line — the route exposes only
  each account's id, label, version and offset.
- A rejected token (HTTP 401, OAuth code 190, "Session has expired") holds only
  THAT account for the rest of the run: its posts and link replies stay pending
  with their attempts (and a reply's `plugAttempts`) untouched, and the other
  account keeps posting. Before this, a 401 was a permanent error, so one dead
  token failed 542 of 558 posts in three weeks. Do not route an auth failure
  back through the `failed` / `retrying` accounting in `runner.ts`. See
  "Platform health" below.
- INSTAGRAM IS MIRRORED, NOT RE-BOOKED (`mirror.ts`, `mirrorService.ts`). Each tick reads the publish queue and books every Instagram leg published in the last `THREADS_MIRROR_LOOKBACK_HOURS` (12) onto the Threads queue once, keyed by `sourceItemId`, `THREADS_MIRROR_OFFSET_MINUTES` (20) after it went live and `THREADS_MIRROR_GAP_MINUTES` (30) clear of other Threads posts. It is a pull from the queue the app already owns, not a new publisher platform. Only public items with hosted media, and nothing `breaksPersona` catches. The copy carries the Instagram leg's `approvedAt`, so holding Threads does not ask twice. The item carries `media: { kind, keys }`, never a URL: `media.ts` mints the link at send time, because presigned links expire.
- MEDIA POSTS WAIT FOR THE CONTAINER (`api.ts`). A video or carousel container is polled until `FINISHED` before `threads_publish`; still processing is `StillProcessingError` (transient), so the container is kept and the runner's backoff retries it. Carousels are at most 20 children.
- PAUSING THREADS DOES NOT PAUSE X DRAFTS. The paused branch of `threadsTick` still starts `ensureXDraftsInBackground`; before that, pausing Threads quietly stopped the drafts too.
- See `src/lib/threads/README.md`.

## Engagement inbox (`/inbox`, `src/lib/inbox`)

Comments and replies on published posts, one list for YouTube, Instagram,
Facebook and Threads, in `data/inbox.json` (`createJsonStore`, so the shared
atomic write and lock). Items run `new` -> `seen` -> `replied` -> `done`.

- NOTHING IS SENT UNLESS A PERSON PRESSES SEND. Fetching and drafting are
  read-only; `sendReply` is the only write, `POST /api/inbox/send` refuses
  without `confirm: true`, and the page's Send controls are `destructive` so the
  canvas asks Nic. Never call a write endpoint from sync, tests or a scheduled
  task. The tests assert no non-GET request leaves a sync.
- A SEND CAN NEVER POST TWICE BY ACCIDENT (`send.ts`). The in-process slot is
  claimed before any await, then the item is re-read inside the store lock and a
  durable `send: { state: "sending", at, text }` is written BEFORE the platform
  call. A refusal from the platform (HTTP 4xx other than 408, a failed scope
  check, a Threads container that was never published) clears the record. Any
  other outcome (timeout, dropped connection, 5xx, a Threads publish with no
  id, a throw after the POST) leaves `send-unknown`, and a restart leaves
  `sending`; both refuse a resend with 409 `kind: "send-unknown"` until the
  request carries `override: true` (the UI's "Check the platform first, then
  send anyway"). Saving the reply is retried; if it never saves, the sending
  record stays and `ReplyUnrecordedError` says the reply is already posted.
  Replies post the stored text exactly (no `attributeLinks`); an Instagram
  mention is answered through `/{ig-user-id}/mentions`, not the comment edge.
- Fetching is incremental. Each post keeps `newestAt` in `cursors` and paging
  stops at it, unless a page limit or the YouTube budget cut the walk short
  (`truncated`): then the items are kept and the cursor stays put. `schedule.ts`
  decides which posts are asked: published in the
  last 30 days, or a comment landed in the last 7, then every 25 minutes for the
  first 6 hours of effective age, 2 hours to 2 days, 12 hours to a week, daily
  after that.
- YouTube reads spend the same 10,000 daily units uploads use (1,600 each, six a
  day), so the inbox debits the shared quota ledger as `inbox`, one unit before
  EVERY request (failed ones count), under a sub-cap of `INBOX_YOUTUBE_DAILY_UNITS`
  (default 200) inside the ledger's non-upload allowance. A reply is debited as
  `inbox-reply` (50 units): it is never refused, whatever the read budget or the
  allowance holds, but it is counted, so readers give way to it. A spent budget
  reports `deferred` ("YouTube quota saved for uploads"), never an error. The old
  `youtubeUnits` field in `data/inbox.json` is still readable (the ledger carries
  today's count over on first use) and is no longer written.
- A missing permission is not an outage. `failures.ts` sorts an error into
  `auth` (trips the platform-health breaker through `recordAuthRejection`),
  `scope` (the platform state says "Reconnect <platform> with comment
  permission" and is re-probed every 6 hours, or on Refresh; one post failing
  on scope is only a per-post error unless it is the lane's only post, because
  a collab or ad media post can refuse comments alone, so two different posts
  must fail), `gone`,
  `comments-disabled` and `throttled`. Add new Meta or Google wording to the
  patterns there with a test.
- The Instagram webhook verifies the signature, answers 200 at once and queues
  the event (`webhookQueue.ts`, drained by one worker in batches), so no queue
  read or locked inbox write sits on Meta's clock. Still exempt from the origin
  guard. The poll is the backstop, so a failed write loses nothing.
- Drafts go through `runAi` with `voice.ts` (`replyVoiceBlock`), the one seam
  where the brand voice plugs in. The comment is fenced as untrusted text.
- The server syncs every 30 minutes (`scheduler.ts`, started in
  `instrumentation.ts`, single-flight on `globalThis`); `INBOX_SYNC_ENABLED=false`
  turns it off. `npm run inbox:sync [-- --force]` and the Refresh button run the
  same `syncInbox`.
- Scopes the platforms need: YouTube `youtube.readonly` to read and
  `youtube.force-ssl` to reply; Instagram `instagram_manage_comments`; Facebook
  `pages_read_engagement`, `pages_read_user_content` and
  `pages_manage_engagement`; Threads `threads_read_replies` (replies reuse the
  publish scope). Subscribe the Meta app's webhook to `comments` and `mentions`.

## Platform health (`src/lib/platform-health`)

A platform whose token is rejected used to fail silently: the runner kept
spending slots on it and nothing on screen said so. Now the first auth failure
trips a breaker for that ACCOUNT, keyed `platform:accountId` (`threads:primary`,
`youtube:youtube-3f9a1c2d`). One dead YouTube channel or Threads handle never
pauses the others.

- `isAuthFailure` (`auth.ts`) decides what counts, by message: `HTTP 401`,
  Meta code 190, "Session has expired", `invalid_grant`, the YouTube and TikTok
  reconnect texts. A 403, a 400 for a bad parameter or the TikTok sandbox
  refusal is NOT an auth failure. Adding a pattern here changes what stops an
  account, so add a test beside it.
- `store.ts` keeps `data/platform-auth.json`: platform, account id and display
  name, `since`, reason, fix link, and a sha256 fingerprint of that account's
  credentials when it broke. `accountAuthBlocked` answers "hold this account?":
  yes until the next trial is due (30 minutes), and never once the fingerprint
  differs. That is how a pasted or refreshed token clears it with no one
  telling the app. A call that succeeds clears it too, for that account only.
- Fingerprints (`fingerprint.ts`): Threads reads the account's token from
  `threadsConfig()`; YouTube and TikTok read the primary from
  `publisherConfig()` and an added account from its cached refresh token;
  Instagram and Facebook added accounts are manual reminders and never call the
  API. An account that no longer exists drops out of the list.
- A rejected token REFRESH trips the same breaker without waiting for a post:
  `refreshThreadsTokens` (`threads/tokens.ts`) and the YouTube and TikTok
  adapters' access-token refresh call `recordAuthRejection` (`store.ts`), which
  applies `isAuthFailure` itself, so a 5xx or a network error records nothing.
  It never overwrites an existing break for the same credentials (no stacked
  `failures`, no pushed-back trial), and a Threads refresh that is skipped
  during its 6 hour cool-off re-reads the stored error so a failure logged
  before the account was tracked still shows. A refresh that works calls
  `clearAuthState`. `platform-health/refresh.ts` is the publisher-side wrapper.
- The Threads runner holds the failing account and carries on with the rest.
  The publisher runner (`runDue`) does the same per `platform + item.accountId`
  and releases the item through `queue.releaseForAuth`, which keeps attempts and
  sets no backoff. `force` (Publish now) ignores the hold.
- `GET /api/health/platforms` lists what is broken (never a token or its
  fingerprint). `PlatformHealthBanner` in the root layout polls it each
  minute and sets `--platform-banner-height` so the framed screens and the
  sidebar make room for it. What it shows is decided in `banner.ts`.
- `scripts/health-toast.ps1` runs after the tick in `publish-runner.ps1` and
  `threads-autopilot.ps1`. It reads the endpoint and `data/health-notified.json`
  and shows one Windows toast for accounts that are newly broken, whose break
  date changed, or that are still broken 24 hours after the last toast; an
  account that recovers is forgotten. The decision logic is tested by running
  the script with `-NoToast` / `-DryRun` (`healthToast.test.ts`). A task
  registered "whether the user is logged on or not" (S4U, which
  `register-*-task.ps1` picks when run elevated) has no desktop, so nothing is
  shown AND nothing is recorded: the toast waits for a run that can show it.
  Re-register the tasks from a normal prompt to get toasts.
- The same script also toasts new Listening leads ("N new leads", linking to
  `/listening`), at most once every two hours, from `GET /api/listening?summary=1`
  and `data/listening-notified.json` (`leadToast.test.ts`). With `-HealthJson`
  given and no `-LeadsJson` it skips the lead check, so the health tests never
  touch the network or the lead state.
- There is no email, push or other notification code: the banner, the sidebar
  lead badge and these toasts are the only alerts.

## Client Discovery (`/discovery`, `src/lib/prospecting`)

Gojiberry's find-score-draft loop for CoLateral's own clients and for each client's. One agent is one ICP, pitch, signals and campaign. Data is in `data/prospecting.json`.

- DRAFTS ONLY. Nothing sends, posts or automates anything on LinkedIn or email, and there is no X, scraping or browser automation. Gojiberry drives the user's personal LinkedIn session, which LinkedIn's User Agreement bans; a person copies each draft and sends it. Do not add a sender.
- SIGNALS ARE HUMAN-INITIATED: pasted by hand (what the person saw themselves), CSV import, or from Listening. The Listening import is read-only on `data/listening.json` and dedupes by url.
- THE SCORING CONSTANTS LIVE IN `scoring.ts` and are tested there (fit 0-100 across role, industry, size, location, mandatory keywords; intent from signal weights with a 30 day half-life; score = 0.6 fit + 0.4 intent; hot >= 70, warm >= 45). Change them there with the tests, not in a component.
- A discarded prospect is kept with its reason, never deleted. The blocklist applies even in "Skip ICP Filtering" mode. Review Mode holds new leads until approved; only approved leads get drafts.
- EMAIL IS GATED TWICE (`drafts.ts`). A complete sender identity (name, business, mailing address, email) and a CASL consent basis on the prospect (`consentBasis`: conspicuous publication with a source URL, existing relationship, referral with the referrer's name, or express). Every email ends in the footer with the "Reply 'unsubscribe'" line, and "on behalf of" when the agent has `onBehalfOf`. LinkedIn steps skip both gates. An unsubscribe reply stops the campaign and blocklists the person.
- CRM TOKENS STAY SERVER-SIDE (`crm.ts`): HubSpot batch upsert by email plus a note; Pipedrive search, v2 person create, v1 note, token in the `x-api-token` header, never in a URL. The status route returns booleans only. A push is one explicit click.
- THE BUILDING DESIGN PRESET (`BUILDING_DESIGN_PRESET` in `model.ts`, "Start from the building design preset" on the agent form) targets architects and general contractors, who win work through public records, hence the `tender-or-rfp`, `permit-filing` and `project-announcement` signals. It excludes structural engineering and MEP firms ON PURPOSE (owner decision 2026-12-02) and sets `excludeServiceProviders` false, because architects are professional service firms. Code compliance is described as tracking and organising work the design professional owns, never as the tool determining compliance, in the preset's pitch, its criteria note and the draft prompts. THE PRESET FOLLOWS NIC'S OUTREACH SCRIPT (owner, 2026-12-02): a free sample of project leads (tenders, RFPs, permit filings, announcements) plus a website and SEO diagnosis that is a teaser only, then a map drawn from the outside (public information only) of a dashboard inside their own tools, starting with the fee and invoice tracker (the wedge), then the PAID audit of their own files (with consent, never offered free; owner, 2026-12-03), then the monthly dashboard retainer. The ongoing lead system is a SEPARATE paid add-on (free sample, paid supply), sold only after 2 or 3 dashboard clients have results. The preset carries its own campaign; drafts state no prices.
- EVERY LEAD HAS ITS OWN PROBLEM CHAIN (owner rule, 2026-12-02, `chain.ts`). The "pretzel problem": link 1 is what the free offer solves for THIS lead, fixing it opens link 2, which opens link 3. It is never one fixed chain for everyone: `proposeProblemChain` asks the model with the lead's signals, facts and website (read through `fetchSiteText`), and only falls back to a per-signal starter (`templateChain`, marked `template`) that carries the lead's own signal note. The draft route proposes and saves one before a lead's first draft; a hand edit (`source: "manual"`) is never overwritten by drafting, only by "Propose again". Drafts and replies get it through `chainPromptLines`, the CRM note through `chainNote`.
- THE DM PROMISES A LEAD SAMPLE, SO EVERY LEAD GETS A REAL ONE (`sample.ts`, `sample-shared.ts`). Built per lead for its city and province from public records only: open federal tenders in the CanadaBuys open data file (`CANADABUYS_OPEN_TENDERS_URL`, Open Government Licence - Canada, cached 12 h in `data/prospecting/canadabuys-open-tenders.csv`, a failed refresh keeps the old copy; columns are read by their English key so a reorder does not break it), plus the tender, permit and announcement signals recorded on OTHER firms in the same province in the last 90 days. No municipal permit feed is read: none was verified, so recorded signals stand in. An agent whose offer or value proposition says "sample" (`promisesSample`) gets its sample built before its first message draft, the writer is told only that it is ready (`samplePromptLine`, never the items), and `mark-sent` refuses every step after the invite until the lead has at least one item (`sampleProblem`). `sample-shared.ts` has no node imports because the page imports it.
- THE OFFER COPY HAS ONE SOURCE: `docs/b2b-offer.md`, a copy of Nic's offer and script. `offer.test.ts` fails when the preset drifts from the script's words or order or states a price. Drafts carry no em dashes (`noEmDashes`) and a LinkedIn message stays under 100 words.
- UNSUBSCRIBE IS GLOBAL AND SENDS ARE CHECKED: `applyReply` blocklists the person and stops every prospect under any agent sharing their email or LinkedIn URL; a blocklisted lead is never drafted for, never due and never approved. `mark-sent` needs `expectedStep` (a stale or double click is a 409), approving an approved lead is a no-op, and a lead with no title or industry goes to review with a note instead of being discarded on fit.
- NO CREDENTIALS IN DRAFTS (owner, 2026-12-03 and 2026-12-07, `eit.ts`). Drafts, replies and chains leave credentials out entirely. Every draft, reply and problem-chain prompt carries `EIT_RULE`, and `eitProblem` checks what comes back: a model draft or reply that fails is swapped for the template, a chain that fails falls back to `templateChain`, and the agents route refuses a one-liner, offer or pitch that fails. The check fails closed: a sentence that mentions engineering, licences, stamps, seals or certifying passes only when it is plainly about the prospect's own engineer. It is the same check the Lead Finder artifact uses; `eit.test.ts` holds the adversarial sentences, so add a sentence there before loosening a pattern.
- `learnBusiness` reads the site through `fetchSiteText`, which refuses non-http(s) and local or private hosts (IPv4-mapped and translated IPv6 included), resolves DNS before every connection and redirect hop and refuses if ANY address is private. A resolve-then-connect gap remains (DNS rebinding). Its result is a draft the person edits and saves.

## Lead Finder engine (`src/lib/lead-finder`, `npm run leads:find`)

The data side of the standalone Lead Finder artifact, which replaces Client Discovery as the place Nic works leads (owner, 2026-12-03). It runs on the PC, not in the app: it reads public open data, writes `data/lead-finder/leads.json`, and that file is imported into the artifact. Nothing here sends or drafts anything.

- LEADS COME FROM PUBLIC AWARDS. `awards.ts` reads CanadaBuys award notices and contract history by header pattern (bilingual, renamed between years), keeps Ontario architects and GCs only (`roleFor`: engineering, MEP and trade firms are never leads, by name or by work), and groups awards into one firm by `companyKey`.
- BIGGER-TICKET FIRMS ONLY (`score.ts`, Nic 2026-12-03): a firm must clear its role's size bar in won value, or show several wins where values are unpublished. The fit score is size, track record and open work. Proximity and freshness are not scored: Ontario-wide, because the building code is provincial.
- THE SAMPLE IS THE FIRM'S OWN KIND OF WORK (`sample.ts`): design RFPs for architects, construction for GCs, trade-only and goods notices dropped, nearest the firm first, Toronto permits at most half when tenders exist, 5 items to count as enough.
- THE TEASER IS THREE POINTS WITH THEIR BASIS (`site.ts`), read from the firm's own site. A guessed domain is kept only if the page names the firm (`siteNamesFirm`). `principalHints` are names beside a principal-level title, to check, never a fact.
- The blocklist matches on name words or domain (`names.ts`, `blocklistMatch`); a one-word entry must be the whole name.

## Listening (`/listening`, `src/lib/listening`)

Public posts where someone describes a problem CoLateral solves, found on Hacker
News, Reddit, YouTube and Bluesky. It reads and classifies; it never posts.

- THE APP SCANS ITSELF, IN PRODUCTION ONLY. `startListeningSchedule()` (called
  from `instrumentation.ts`) does nothing unless `NODE_ENV === "production"` or
  `LISTENING_SCHEDULE=1`, so `next dev` sandboxes never poll the real sources.
  It checks every 10 minutes and scans when the last scan is two hours old, so a
  restart does not rescan. `runListeningScan` in `run.ts` is single-flight on a
  `globalThis` promise: the page's "Scan now", the schedule and a CLI in the same
  process all join the scan already running. The CLI is a separate process and
  does not share that lock.
- A FAILED SCAN STILL COUNTS AS A SCAN. A scan that throws writes
  `lastScan = { at, sources: [], error }`, and the schedule also keeps the time
  of the failure in memory for when the store itself is what broke, so the next
  attempt is two hours later and not ten minutes later.
- TWO FILES. Keywords, source switches and the schedule switch live in
  `data/listening/config.json` (versioned: `migrateConfig` switches YouTube off
  for a file older than version 2, keeps the structural groups out of the leads
  for one older than version 3, and always cuts groups to `MAX_TERMS_PER_GROUP`
  terms and the list to `MAX_KEYWORD_GROUPS`; the first read also builds the file
  from the keywords and switches of the old single-file Listening if
  `data/listening.json` still holds them). Hits, the last scan, the YouTube
  ledger and the Reddit cursor live in `data/listening.json`. Defaults are in
  `defaults.ts`; if a brand-kit module ever lands, derive them from it there.
- DEDUPE IS BY URL AND BY TEXT. `mergeResults` keeps one result for the same
  words posted on two sources (or two subreddits) and records the other places in
  `alsoOn`. A scan never resets a status, so a dismissed hit stays dismissed.
- CLASSIFY ONLY WHAT IS NEW. `classify.ts` sends new hits to `runAi` in batches
  of 8, at most 40 per scan and 90 seconds, then falls back to the keyword
  heuristic for anything the model did not answer, so a dead model never stops a
  scan. A "high" lead is `category === "lead" && score >= 70 && status === "new"`
  (`leads.ts`), and the sidebar badge, the toast and the page all use that one
  definition. A hit is a lead only if EVERY group it matches allows leads. The
  structural engineering AI group and the structural software group (ETABS,
  SAP2000, RISA, Tekla, Revit) have `canLead: false`, so a post about them is a
  mention or a competitor hit even when it asks for an alternative: CoLateral does
  not market itself as engineering software (`docs/colateral-messaging.md`), and
  the classifier prompt follows that file.
- YOUTUBE SPENDS THE UPLOAD QUOTA, SO IT IS OFF BY DEFAULT. `search.list` is 100
  units out of the daily 10,000 that uploads share (about 1,700 each, and
  `YOUTUBE_DAILY_UPLOAD_BUDGET` is 6). When switched on it makes one search per
  scan, spread over the Pacific day, and stops at `YOUTUBE_LISTENING_DAILY_UNITS`
  (default 100, which is one search and no comment lookups). Every unit is debited
  as `listening` in the shared quota ledger BEFORE each request (`ledger.ts` keeps
  only the term-rotation cursor in `data/listening.json`; its old `youtube.day` and
  `units` are still readable, carried over on first use, and no longer written),
  under a 100-unit sub-cap inside the non-upload allowance, so a crash after the
  fetch still counts. Listening no longer takes anything out of the upload budget:
  the allowance is reserved outside the six uploads. Not connected, a spent
  budget, pacing and X are reported as `skipped`, which is not a failed scan.
- REDDIT IS SLOW ON PURPOSE. Requests are 6 seconds apart, a scan searches 8
  terms and carries on from where the last scan stopped (`redditCursor`, advanced
  by a delta), and a `Retry-After` of 30 seconds or less is waited out once;
  longer, or a second refusal, ends Reddit's part of the scan. A term that fails
  for any reason other than a 429 is stepped past, so one bad term cannot hold
  the rotation on itself.
- BLUESKY needs no sign-in, but `public.api.bsky.app` answered 403 from this
  network while `api.bsky.app` answered 200, so the scan tries `api.bsky.app` first
  and moves to the other host on a 401 or 403. Authors who set `!no-unauthenticated`
  are skipped.
- X has no code: its search needs a paid API. The source exists so the page can
  say so.
- "Send to Outreach" (`outreach.ts`) files the hit as an Outreach contact of kind
  `thread`, with the post's title as `topic` and no `recentVideo`, so it uses the
  thread template (which claims to have watched nothing) rather than the creator
  template. It reuses a contact already on that url instead of overwriting what
  was written on it. The thread template ships with one bracketed line to be
  replaced by an answer (`THREAD_ANSWER_PLACEHOLDER`); the Outreach page shows a
  thread message in an editable box and will not copy it or mark it sent until
  that line is gone (`hasUnfilledPlaceholder`).

## Post analytics (`src/lib/analytics`, `/performance`)

Every published post is read back from its platform into `data/analytics/metrics.json`
(`store.ts`: `atomicWriteJson` under `withFileLock`, compact JSON, one process-wide
write queue). A record per post keeps the latest numbers plus one snapshot per UTC day,
capped at 90 (`metrics.ts`). Numbers a platform did not report are absent, never zero.

- **What is read** (`targets.ts`): every publish-queue leg that is `published` with a
  `postId`, and every published Threads item. The Threads queue keeps 14 days, so the
  store, not the queue, is the long-term record of a Threads post.
- **Per platform**, each a pure parser plus a fetcher over an injectable `fetch`:
  YouTube reads Data API counts in batches of 50 and, when the token has
  `yt-analytics.readonly`, Analytics watch time and average view duration (a 403 on that
  scope drops back to the Data API for the rest of the run; `source` on the record says
  which). Instagram, Facebook and Threads read insights with a metric-set ladder kept per
  media type (`ladder.ts`: Instagram REELS, FEED, CAROUSEL_ALBUM, VIDEO; Facebook REELS, VIDEO,
  CAROUSEL, POST, PHOTO, by format and not by node; Threads TEXT). One media the platform
  refuses falls back for itself only; a type moves to its next set, for the rest of the
  run, only after two different media of that type are refused the same way. Once any
  media gets through a set, that set is proven for the type: later refusals of it fall
  back for that media only and never advance or exhaust the type, and a type is
  exhausted only if no set was ever proven. All of them fall back to likes and comments when the
  token has no insights permission. Facebook asks per node type (`facebookNodeOf`): a
  Reel or video reads `blue_reels_play_count` / `fb_reels_total_plays` / `post_video_*` from
  `video_insights`, a feed post (carousel) reads `post_media_view` and `shares`, and a
  single photo has neither `shares` nor an insights edge. Instagram drops `plays` from
  Graph v22. TikTok is marked unsupported until the app's scope (`TIKTOK_SCOPE`) includes
  `video.list`.
  Connect YouTube asks for `yt-analytics.readonly` (`YOUTUBE_SCOPES` in `googleAuth.ts`,
  added 2026-11-17 with Nic's yes). A grant made before that has only `youtube.upload`,
  `youtube.readonly` and `youtube.force-ssl`, so watch time does not arrive until YouTube
  is reconnected, and the YouTube Analytics API must be enabled on the OAuth client's
  Google Cloud project.
- **Failures** (`http.ts`, `classifyFailure`): a 429 backs off (honouring `Retry-After`
  up to 60 s, else the account is left alone for the advised time and shown as rate
  limited); an auth failure goes through the platform-health breaker per account
  (`recordAuthFailure`, and `accountAuthBlocked` skips it until the next trial), exactly
  like posting (a trip the publisher recorded after the sync began is never cleared by it);
  a missing permission is a note on the account, not a break. Five failed reads in a row stop
  an account for the run, but only transport and 5xx failures count: a post's own 4xx does not.
  Ten posts in a row refused with a 4xx stop the account for the run as a probably retired
  endpoint. Meta's "does not exist, cannot be loaded due to missing permissions" is not
  treated as gone.
- **When** (`schedule.ts`, started from `src/instrumentation.ts`): the running server checks every
  15 minutes and syncs when the last completed sync is 6 hours old (30 minutes after a failed one),
  first check 2 minutes after start. Single-flight in the process (`globalThis`) and across
  processes (a `sync.running` marker with pid and 30-minute staleness). `ANALYTICS_SYNC=off`
  disables it. The marker carries a heartbeat refreshed every 5 minutes, so a long pass is
  not taken for a dead one. Posts are read every cycle in their first week, daily to day 30,
  every third day to day 90, and once more after day 90 (`final`); a post missing three times
  is `gone`, and is looked at again weekly and on every forced sync. Each account is read
  oldest-`attemptedAt` first, so posts that keep failing do not go first forever.
  `npm run analytics:sync [-- --force]` and the page's Sync now (`POST /api/analytics/sync`,
  202, runs in the background, 429 within 10 minutes of the last Sync now) use the same code.
- **Meta pacing** (`pacing.ts`): Instagram, Facebook and Threads get 150 calls per account
  per run (`ANALYTICS_META_CALLS_PER_RUN`), and every response's `x-app-usage`,
  `x-page-usage` and `x-business-use-case-usage` is read; above 75% the account is left
  alone for an hour (or the time Meta gives), so reading numbers never starves
  `media_publish`.
- **YouTube quota ledger** (`src/lib/youtube/quotaLedger.ts`): one ledger per Pacific day in
  `data/youtube-quota.json`. `debit(units, purpose)` applies a delta under the file lock
  before each call; `remaining(purpose)` and `snapshot()` give the per-purpose breakdown.
  Uploads keep a reserve of `YOUTUBE_DAILY_UPLOAD_BUDGET` x `YOUTUBE_UNITS_PER_UPLOAD`
  (`publisher/quota.ts`, 1,600 each, 9,600 by default). Everything else shares
  `YOUTUBE_NON_UPLOAD_DAILY_UNITS` (default 300), which is capped at what the reserve leaves
  of the 10,000-unit day, with one warning in the log when it is. An upload is never refused:
  it is recorded when it can be, and goes through unrecorded when the file is unreadable or
  the lock is held for over 5 seconds (`remaining("upload")` then says the whole day). Anything else is refused as `budget` (allowance
  spent) or `unavailable` (ledger unusable). Analytics debits 1 unit per `videos.list` batch;
  on `budget` it rests until midnight Pacific (`nextResetAt`, exact across the 23- and 25-hour
  DST days), on `unavailable` it tries again next cycle. Every other YouTube Data API caller
  debits it too, before the call: the upload adapter and the story uploader as `upload`
  (insert 1,600, update 50, status read 1, captions 400), the inbox as `inbox` (sub-cap
  `INBOX_YOUTUBE_DAILY_UNITS`, 200) and `inbox-reply` (50, never refused), Listening as
  `listening` (sub-cap `YOUTUBE_LISTENING_DAILY_UNITS`, 100), the outlier scan as `outliers`,
  video statistics as `stats`, the Uploading Center's channel schedule as `schedule`, the
  daily channel scan as `ingest` and the channel name lookup as `channel`. A refusal skips the
  call and says "YouTube quota saved for uploads" (`quotaSpend.ts`, `QuotaSavedError`).
  `remainingYoutubeUploads` is the smaller of the queue's count of today's uploads and
  `floor((10,000 - spent) / 1,600)` from the ledger, so uploads fall back to the queue's
  count alone when the ledger cannot be read; the Uploading Center meter shows the ledger's
  per-purpose split. The first use of the shared ledger in a process carries today's counts
  from the old inbox and Listening stores (`quotaLegacy.ts`, `carryOver` raises a purpose to
  the old count and never adds, so running it again changes nothing).
- **For later slices**: `queryAnalytics`, `queryRows`, `topRows`, `platformTotals` and
  `getPostMetrics` are exported from `src/lib/analytics/index.ts`; `GET /api/analytics`
  takes `platform` (comma list), `since` (`28d` or a date), `top` and `sort`. The page
  declares its filters, Sync now and a reading of the totals through
  `buildPerformanceSurface` (`surface.ts`).

## LinkedIn (`adapters/linkedin.ts`, `linkedinAuth.ts`, `linkedinApi.ts`)

Ships switched off. With `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` unset the
Settings row says what to set and links `docs/LINKEDIN_SETUP.md`, and the Uploading Center
shows no LinkedIn tab until an account is connected. `linkedin` is in `ALL_PLATFORMS` but
not in `DEFAULT_PLATFORMS` (`types.ts`), which is what the default platform list and
"All platforms" use, so connecting it does not start posting every clip there. Opt in with
`PUBLISH_PLATFORMS` / `PUBLISH_MIRROR_TARGETS`.

- Posts go to `POST /rest/posts` with `LinkedIn-Version` (`LINKEDIN_API_VERSION`, default in
  `linkedinApi.ts`) and `X-Restli-Protocol-Version: 2.0.0`. Media is uploaded by the
  adapter (Images, Videos, Documents APIs), so LinkedIn never needs the S3 hosting; the
  runner skips hosting for a picture post whose legs are all LinkedIn. A multi-slide deck
  becomes one PDF (`carousels/pdf.ts`, `@napi-rs/canvas`) posted as a document.
- Commentary uses LinkedIn's little-text format. `littleText` escapes `| { } @ [ ] ( ) < > # \ * _ ~`
  and turns hashtags into `{hashtag|\#|tag}`; an unescaped `(` cuts the post short.
- A create that may have gone through is never retried. `adapters/linkedin.ts` writes a
  `posting:<media urn>` marker into the leg's `containerId` (through `onHandle`) BEFORE
  `POST /rest/posts`. A timeout, 408 or 5xx of that POST, or a resume that finds the marker
  and no `postId`, throws `AMBIGUOUS_POST_MESSAGE` (permanent): the user checks the feed and
  re-arms, and `rearmItem` turns the marker into `rearmed:<media urn>` so the stored media is
  reused and the leg remembers it came from an ambiguous create. A definite refusal (4xx,
  429) clears the marker back to its starting handle. A duplicate-content 422 that names
  `urn:li:share` or `urn:li:ugcPost` is recorded as published ONLY for a `rearmed:` leg; on
  a fresh leg (and for `publishLinkedinText`) it fails with "LinkedIn refused: same text as
  an earlier post". A network failure that proves the request was never sent
  (`LinkedinUnsentError`: ENOTFOUND, EAI_AGAIN, ECONNREFUSED, TLS certificate errors) is
  retryable and clears the marker; a timeout, 408 or 5xx stays "may already be posted".
  Uploads time out after 120 s plus 30 s per 10 MB (`linkedinUploadTimeoutMs`).
- LinkedIn only posts public items. `enqueue`/`enqueueImagePost` hold a non-public LinkedIn
  leg as `manual` with the reason, the mirror skips it (`PUBLIC_ONLY`), and the adapter
  refuses it. "Connected" for LinkedIn is `linkedinConfigured` (credentials plus a stored
  token) and does not depend on `PUBLISH_PLATFORMS`, which only decides what books
  automatically. The duplicate rule treats LinkedIn as its own audience
  (`DuplicateCandidate.platforms`), so a deck booked to Instagram and Facebook can also be
  booked to LinkedIn. Text-with-link (`publishLinkedinText`) is adapter-only: nothing in the
  queue creates one.
- Errors: 429 is a `ThrottledError` that waits for the daily reset at midnight UTC (or
  `Retry-After`), 5xx and network errors are transient, 401 is `HTTP 401` so
  `isAuthFailure` trips the account breaker, everything else is permanent. A UTC-day budget
  (`LINKEDIN_DAILY_POST_BUDGET`, `remainingLinkedinPosts`) defers fresh posts past it.
- The mid-flight handle (`containerId`) is the media URN, stored after the upload finishes;
  a retry polls that asset and posts instead of uploading again.
- Tokens live in `data/publisher-tokens.json` under `linkedin.*` (`linkedinKeys.ts`),
  written with `setCachedTokens` / `updateCachedTokens` (one locked, atomic read-modify-write;
  a read that fails for any reason but ENOENT throws and nothing is written; EBUSY, EPERM and
  EACCES are retried five times with a short backoff first). A refresh token that rotates
  must never cost the request: TikTok, Spotify and LinkedIn save it through
  `rotatedToken.ts` (or catch the write), log "the rotated refresh token could not be
  saved" and carry on with the new access token. The
  OAuth state is single-use and expires in ten minutes. Standard apps get a 60 day access
  token and no refresh token: `platform-health/expiry.ts` adds an `expiring` entry to
  `/api/health/platforms` seven days ahead and the banner shows it. A refresh token, when
  LinkedIn issues one, is used silently.
- The author (`urn:li:person:<sub>` or `urn:li:organization:<id>`) is chosen in Settings
  (`/api/linkedin/author`). A page needs `w_organization_social`; page posts are always public.

## Launch Pad (`src/lib/launch`)

Product Hunt launch planning at `/launch`. Product Hunt has NO write API for
creating a launch, so this module never publishes — it dates a playbook
backwards from launch day, writes the listing copy, and reads the live standing
back once the listing exists. Submitting stays manual on purpose.

- The checklist is DERIVED, never stored: `LAUNCH_PLAYBOOK` holds `offsetDays`
  per task and `buildLaunchPlan` dates them off `launch.launchDate`. Only the
  completed task ids are persisted, so editing the playbook updates every
  launch and moving the date moves the schedule. Keep it that way.
- Rank is read off the day's vote-ordered leaderboard because the API has no
  rank field; outside the top 20 it must return null, never a guess.
- Launches live in `AppData.productLaunches` and go through `/api/data` like
  every other collection. `/api/launch` generates copy and reads Product Hunt;
  it never writes.
- See `src/lib/launch/README.md`.
## Music Studio (`/music`, `src/lib/music`)

Background music written by licensed models hosted on fal.ai. One key
(`FAL_KEY`), one queue transport (`fal.ts`), and a registry (`models.ts`) that
holds everything model-specific.

- LICENSED PROVIDERS ONLY. Suno has no official self-serve API; every public
  "Suno API" is a reverse-engineered gateway whose commercial-use promise it
  isn't licensed to give, which is the wrong footing for monetized videos. Do
  not reintroduce one. Manual Suno + upload stays the cleanest rights chain.
- Adding a model is ONE registry entry: capabilities (the studio form renders
  itself from them), a pure `buildInput`, and a pure `readAudio`. Keep both
  pure — the whole registry is tested without the network.
- Per-model quirks belong behind that seam so the studio's Instrumental toggle
  means one thing everywhere: Lyria has no flag (append to the prompt),
  ACE-Step uses `[inst]`, MiniMax needs `lyrics_optimizer` when a vocal track
  has no lyrics, and audio comes back under `audio` / `audio_file` / `audios[]`.
- Generated tracks land in the SAME library as uploads
  (`src/lib/longform/music.ts`); only `MusicTrack.origin` differs. Don't build
  a parallel store.
- fal's POLL routes are NOT under the submit path: a job sent to
  `fal-ai/lyria3/pro` is polled at `fal-ai/lyria3/requests/{id}` (405
  otherwise), and fal's own OpenAPI schema documents this wrong. Store the
  `status_url` / `response_url` a submission returns and reuse them.
- Polling `GET /api/music?requestId=…` is what ADVANCES a job — the poll that
  first sees `COMPLETED` imports the takes — so every step is idempotent behind
  the ledger plus an in-flight map, same rule as the Stream Pipeline: the job
  map lives in one process, outsiders go through the HTTP API.
- See `src/lib/music/README.md`.

## Renders clean up after themselves and refuse to fill the disk (`src/lib/disk`, `src/lib/retention`)

`data/` reached 660 GB and the drive filled: every long-form export left its
`export-<id>-*` intermediates in `longform/work/<project>/`, and nothing checked
free space.

- Every export deletes its own scratch files in a `finally` (`runExport` in
  `longform/render.ts`, `renderClipIndexes` and `ensureVerticalClipFile` in
  `clipping/jobs.ts`, `runExport` in `clipping/export.ts`). The record flips to
  `done` only AFTER the cleanup, so a finished export has already given its disk
  back. A new stage that writes a file next to the others must use the same
  `export-<recordId>-` prefix (long-form) or `seg-NN.` / `caps-NN.ass` (clips) or
  it will leak. The only files kept across renders are the caches
  (`source-audio.mp3`, the visual timeline), and none of them is prefixed that way.
- `assertEnoughDiskSpace()` runs before a long-form export, a clip job, a clip
  re-render, a Clip Editor export and "send to clips", and refuses under
  `RENDER_MIN_FREE_GB` (default 40, `0` switches it off). A full disk MID-render
  surfaces through `renderFailureMessage()`, so the user sees one sentence
  whichever way it failed. Do not guard publishing: a post must not be refused
  because the drive is low.
- Recording a failure can itself hit ENOSPC. `startLongformExport` swallows that
  after cleanup instead of leaving an unhandled rejection; do the same for any
  new background job.
- `console.log` on a full disk raises an `error` event on stdout, which Node
  turns into an `uncaughtException` per line (118 of them on 10-05, all from the
  publisher's default log sink). `instrumentation.ts` installs the guard in
  `disk/stream-guard.ts`.
- `npm run data:prune` is a dry run; `-- --apply` deletes. It only ever touches
  `longform/work/*/export-*` and `clips/uploads/*/{seg,caps,export}-*` older than
  24 h, orphaned `*.tmp` older than 24 h, and `clips/sources/<id>` older than
  `--source-days` (30). It never touches `longform/outputs`, any source a publish
  queue item references (by path, job or run), or a source with recent clip-job,
  run or long-form activity, and it leaves every source alone if the queue file
  cannot be read or the queue lives in R2 (`PUBLISH_QUEUE_BACKEND=r2`). It is not scheduled; keep it that way until Nic says so.
- The Day Summary disk line comes from `/api/disk`. `data/` is walked once per 10
  minutes in the background (`disk/usage.ts`); never walk it per request.

## Long-form topic segments vs short-form clips

A stream is several videos. `src/lib/longform/topics.ts` reads the transcript
and splits the recording into the 3-5 subjects it actually covered (lexical
cohesion — vocabulary turnover marks where one subject ends), each one roughly
ten minutes and each exportable as its own long-form upload. `projectForTopic`
in `plan.ts` renders one by clipping the project's timeline to that window and
moving the hook onto its opening, so segments go through the SAME export engine
as the full edit (cuts, captions, overlays, mix) and nothing downstream needs a
special case.

- Topic segments and short-form clips are independent selections over the same
  transcript, and must stay that way: the Clip Generator scans the whole stream
  for its best 30-second moments wherever they fall; topic segments carve the
  stream into whole subjects. Neither constrains the other.
- Topics need a transcript of the WHOLE recording. Long-form analysis only
  transcribes the opening of a long source (that is all the hook needs), so
  `planProjectTopics` falls back to the full transcript the clip job made from
  the same `sourceId`; the pipeline plans the segments once that lands.
- Segments are planned automatically but rendered on demand — auto-rendering
  five ten-minute videos per stream is hours of encoding nobody asked for.
- EIGHT MINUTES IS THE FLOOR (`length.ts`, `MIN_LONGFORM_SEC`). It is where a
  YouTube upload can carry mid-rolls, so it is what "long-form" means here:
  `planTopicSegments` never returns a window under it, `queueOutputs` refuses to
  book a shorter export as a long-form upload, and the editor warns before the
  render. A forty-second project was rendered, booked and posted as a long-form
  video on 2026-08-19 — that is the hole this closes. A hand-made request for
  `count` segments still overrides the floor, because it has already decided how
  long they are.
- A SEGMENT'S WORDS COME FROM THE WHOLE RECORDING (`withFullTranscript`). Long
  sources are only transcribed as far as the hook needs, so `project.transcript`
  covers the opening minutes and nothing else; a segment hours in had no words
  to burn and opened on silence. The render reads the shared source transcript
  for a segment render and never stores it — a four-hour transcript is megabytes
  and `projects.json` is rewritten on every save.
- EVERY SEGMENT OPENS LIKE ITS OWN VIDEO (`segment-review.ts`). `projectForTopic`
  hands each segment the project's hook settings, so one switch left off opens
  all five of them flat. The review reads each segment the way `hook-review.ts`
  reads the whole edit — the opening line's strength AND whether the treatment
  is actually on (burned-in words, motion, a push-in over 1.03x) — and stores
  the verdicts on the project as `segmentReviews`.
- CAPTIONS SIT IN THE LOWER THIRD, both the hook's and the body's. The middle of
  a 16:9 upload is the screen-share, the editor and the face; words burned over
  it hide the video they are about. The hook still reads as a hook through size,
  weight and the push-in, not through where it sits.

## The best-of edit (`highlights.ts`)

The third answer to "what is the long-form video of this stream". The full edit
is the whole recording with its dead space cut (a two-hour upload from a
three-hour stream); topic segments carve it into several videos. The best-of
edit is ONE upload at a target runtime (12, 20 or 30 minutes, 20 by default):
the stream's strongest passages, in the order they happened, opening on a cold
open, with chapters.

- A PASSAGE is a run of complete sentences, 40 seconds to 4 minutes, closed on
  a sentence end or a real pause and never across a dead stretch
  (`buildPassageWindows`). Every candidate is stored on the project, picked or
  not, so the editor can swap one in without re-reading the stream.
- THE PICK is an editor pass (`runAi`, one call over every passage) that keeps
  the story and cuts setup, waiting, stream trouble and repeats. It is only
  used when it lands near the target; otherwise the offline scorer
  (`scorePassage` + `selectPassages`: density, energy, standalone, opening,
  channel keywords, with a continuity bonus) decides. The button always
  produces an edit.
- APPLYING IT IS JUST SEGMENTS AND A HOOK (`applyHighlight`). The cut plan is
  rebuilt from the pace and restricted to the enabled passages
  (`restrictSegments`: dead space inside a passage stays cut), and the hook is
  re-pointed at the cold open. So the whole-edit export, the preview, the
  podcast MP3 and the scheduler render it with no special case. Swapping a
  passage, rebuilding, or a new pace resets manual timeline edits, the same way
  a replan always has.
- THE COLD OPEN is the strongest sentence in the edit (8-20 seconds), used only
  when it beats the first passage's own opening by a margin. The body skips
  the lifted window, as it skips any hook window.
- CHAPTERS ARE DERIVED, NEVER STORED (`highlightChapters`). They are timed on
  the edited runtime with `sourceTimeToOutput`, so a timeline edit moves them.
  They follow YouTube's rules or are empty: first at 0:00, at least three, none
  under ten seconds. `generateLongformMetadata` uses them instead of asking the
  model for chapters.
- THE PIPELINE BUILDS IT BEFORE IT RENDERS (`pipeline/highlight-gate.ts`) when
  the edit runs over 1.25x the target. It needs the whole stream's words, so
  the render waits while the clip job is still transcribing and falls back to
  the whole edit when no transcript is coming. One attempt per run
  (`highlightPlanned`); a failure is recorded in `highlightNote`.
- Anything that describes or renders a best-of edit reads the whole-recording
  transcript (`withFullTranscript`), because its passages come from hours past
  what the project itself transcribed. The render also carries the body
  captions on past the stored ones (`extendCaptionSegments`), which fixed the
  same gap for topic segments.

### Finding the story and watching the footage

The best-of edit is cut to a story from footage it has looked at, not to a
transcript. Words that read well can sit over a blank card, a private message
or a screen that only makes sense after something that was cut.

- THE KEYFRAME SCAN (`visual-scan.ts`) runs first, always. One ffmpeg pass
  decodes only keyframes at 64x36 grey (`-skip_frame nokey`, seconds for a
  multi-hour stream; every other second when keyframes are sparse) and keeps,
  per sample, brightness, spread, change and a 16x9 signature. It is cached in
  the project's work dir as `visual-timeline.json`, NEVER in `projects.json`.
  A passage mostly on a blank screen is marked down and dropped, and every
  passage's edges are pulled in past a blank screen onto a sentence
  (`trimBlankEdges`), so no shot starts on the tail of a "starting soon" card.
- THE STORY PASS asks the model for a premise and a role per kept passage
  (setup, goal, attempt, problem, turn, payoff, wrap) with the scan's screen
  notes beside each passage. Offline, `ensureStoryArc` pins the passage that
  sets up the goal and the one with the result, and `repairContinuity` bridges
  or drops a passage that opens by pointing back ("like I said", "it's still
  broken") at something the edit skipped.
- WATCHING (`vision-review.ts`): every passage that goes in is shown to a
  vision model as a 3x2 contact sheet of six frames, with its words, its role,
  the premise and the line before it. A drop (blank, loading, sensitive,
  unrelated, needs context) takes it out and the best untried passage takes
  its place and is watched too, up to 40 per build. A `sensitive` verdict is a
  drop whatever the verdict line says. Claude directly with
  `ANTHROPIC_API_KEY` (`ANTHROPIC_VISION_MODEL`, default Haiku), else fal's
  vision gateway with `FAL_KEY` (the model the carousel check was calibrated
  on); with neither, the scan's verdict stands and the panel says "Scan only".
- CLEAN-UP (`fillers.ts`) is cut from word timings: standalone fillers (um,
  uh, erm; never "like" or "so"), the first of a doubled word, and any pause
  between words over 0.45s, carved between word edges so no kept word is
  clipped. Each passage starts on its first real word (`cleanInPoint`), not
  its "so, okay". Captions drop any word the edit does not play
  (`remapCaptionsToOutput`). Passage runtimes are measured AFTER the clean-up
  (`cleanedRuntimeSec`) and a pick never fills short of the eight-minute
  floor: measured before, an eight-minute target shrank to 6m 50s.
- ZOOM CUTS (`zoom-cuts.ts`) are the only effect: a jump cut inside the same
  shot alternates between wide and a 1.12x punch-in on the hook's focus point,
  held at least 3.5s; a cut to new material (a long skip, or a signature
  change) is a straight cut back to wide. It is one `zoompan` over a frame
  pre-scaled so the punch-in is a 1:1 crop, in the body pass, wide layout
  only. They are opt-in: `project.zoomCuts` absent means off, because Nic's
  story-edit review found a zoom on every jump cut "bounces".
- A BUILD IS A BACKGROUND JOB. `POST /highlight` answers 202 and the panel
  polls `highlightBuild` (stage, progress, error). `runHighlightEdit` shares
  one build between the editor and the pipeline; passage edits and "back to
  the whole stream" are refused while one runs, and a build left running by a
  restart is marked failed on load.
## The story edit (`src/lib/story`, `/editor?mode=story`)

The fourth answer, and the only one that REORDERS: an 8-12 minute (aim 10)
story cut of a stream, packaged and uploaded to YouTube as a private draft.
It has its own project folder (`data/longform-story/<id>/`) and does not touch
long-form projects, the pipeline run or the publish queue.

- Run it with `npm run story:edit -- --url <link>` (or `--id <id>` to resume;
  `--stages edit,render` to redo part; `--upload --tokens-file <path>` to push).
  Stages are file-idempotent: analysis outputs that exist are reused.
- ANALYSIS IS OUT OF PROCESS, in Python (`scripts/story/`): faster-whisper
  large-v3 on the GPU with word timestamps and a filler-heavy initial prompt
  (Whisper drops "um" otherwise), a 10 ms loudness envelope, and OpenCV YuNet
  face detection + sharpness/exposure/motion on a 720p proxy at 2 fps, split
  across six workers. The CUDA DLLs come from the pip `nvidia-*` wheels, which
  `transcribe.py` adds to the DLL path itself. The face model lives at
  `data/clips/bin/face_detection_yunet_2023mar.onnx`.
- Every sentence unit is scored on what is SAID and what is SEEN
  (`scoring.ts`); retakes are grouped and the best combined take wins.
- The story editor (`ai.ts`, `runAi`) picks the hook from anywhere and the
  sections; `fitRuntime` then forces the 8-12 minute window, and reports a
  shortfall instead of padding with moments under the score floor.
- Cuts are made between words only (`cleanRange`), snapped to the quietest 10 ms
  in the gap, frame-aligned, with 15 ms crossfades. Silences go to ~0.22 s,
  dramatic pauses before a new section keep up to 0.6 s.
- WHISPER'S WORD EDGES ARE NOT GOOD ENOUGH TO CUT ON. Around fillers they ran
  0.3-0.6 s early on Nic's streams, so a cut at the logged edge kept the "um"
  (70% removal). `scripts/story/align.py` force-aligns the kept units with
  wav2vec2 (torchaudio MMS_FA, CPU torch) and the EDL cuts on those edges
  (99-100%). The envelope cannot stand in for it: his "um" is a -35 dB hum over
  a -41 dB room.
- The filler-primed transcriber writes "Um" at hard cuts where the audio is
  silent, so `verify` only counts a re-transcribed filler with audible voice
  under it, and aligns the render's words before measuring caption drift.
- FRAMING IS A SHOT PLAN, NOT A ZOOM PER CUT (`shots.ts`). Nic's reviews:
  zooming on every jump cut "bounces", and zooming into the middle of the
  screen is lazy. The default is the WHOLE SCREEN. A screen zoom happens only on
  a line that references something small ("look at this", "right here", a %, a
  price) AND where the screen shows where he is pointing: a confident pointer
  match (`scripts/story/cursor.py`, templates from his real cursor, 0.965+ and
  two agreeing sightings) or a compact region that changed, such as a popup or a
  hover (`focus.py`: at most 35% x 40% of the frame, zoom 1.3-1.6x sized to fit
  it). Window capture often hides the cursor, which is why the change region
  matters. Brief CAMERA reactions (1.5-3.5 s) are framed on the detected facecam
  box and only where his face is really inside it.
- EVERY JOIN IS CHECKED FOR DOUBLED AUDIO. Low-confidence alignments (< 0.3) put
  word edges inside the previous word, so two pieces overlapped and a word played
  twice ("goo-good energy"). `trustedAlignment` only accepts confident edges for
  kept words (removed fillers always take the aligned span), `removeOverlaps`
  forbids overlapping pieces, and `verify` reports any word repeated across a cut.
- Yellow captions run through the whole video (`captionsAss`): big for the cold
  open, smaller for the body, both lower third.
- Natural breaths under 0.3 s are merged instead of cut (`mergeBreaths`), and
  silences under 0.4 s are left alone. Together that took Day 61 from 353 cuts
  to 225.
- The render (`render.ts`) encodes source-order CHUNKS first (one decode per
  chunk, so a hook lifted from hour four doesn't buffer four hours of frames),
  then joins them with J-cuts at section starts, two-pass loudnorm to -14 LUFS.
- PRIVATE IS HARD-CODED (`privacy.ts`). `assertPrivate` runs on every body
  before it is sent and refuses anything else, including a `publishAt`;
  `story.test.ts` pins it. After upload the video is read back with
  `videos.list` and the run fails if YouTube does not say private.
- Chapters come from the story sections on the FINAL timeline, and `verify`
  re-transcribes the render to check fillers, caption drift, loudness and
  that each chapter lands on the words it should.

## What a short ships as (`audio.ts`, `hook.ts`)

Two things separate a clip that reads as a real short from one that reads as a
recording of a stream, and both used to be missing from the file that actually
posted.

- EVERY SHORT IS MASTERED (`shortsAudioFilter`). Shorts went out with whatever
  the stream recorded: no gain staging, no loudness target, AAC 128k at the
  source rate, while long-form had normalized its final mix for ages. They now
  go out at -14 LUFS under a -1.5 dBTP ceiling with a gentle 3:1 compressor
  under it, at 48 kHz stereo. Every short-form render reads that one chain —
  `renderCaptionedVertical`, `renderVertical`, `renderClipLayout` and the Clip
  Editor export, which applies it AFTER the amix so the creator's clip/music/sfx
  balance is what gets normalized and not each source separately. Long-form has
  its own loudnorm in `longform/render.ts`; don't fold the two together, the
  targets and the LRA differ on purpose.
- KEEP THE MASTER IN ITS OWN FILTERGRAPH. `loudnorm` holds about three seconds
  of audio, and inside the video's `-filter_complex` that held three seconds of
  1080x1920 frames too: about 250 MB more per export, for a byte-identical file.
  The Clip Editor export passes its audio as a second `-filter_complex`; the
  other renders use `-af`, which is already separate.
- A SHORT OPENS ON THE FIRST WORD (`hookTrimSec`). `leadingSilenceSec` has
  always known where that is, but only the Uploading Center's PREVIEW acted on
  it — it seeked past the pause, so the dead air was invisible in the app and
  shipped in every file. The ready render cuts it, and `hook.ts` caps the cut
  (never more than a quarter of the clip, never leaving one under five seconds,
  never a cut under half a second). The burned ASS is shifted by the same amount
  (`shiftSegments`) or every caption plays a beat late.
- THE TRIM IS RECORDED ON THE CLIP (`clip.hookTrimSec`). That is what stops the
  preview skipping the pause a second time on a file that no longer has one, and
  what keeps renders made before this existed behaving as they did. Don't infer
  it from the transcript at display time.
- The master encode is `medium`/CRF 17 with AAC 320k (`encode.ts`), shared by
  shorts and long-form. A frame carrying burned captions, a title and a
  screenshare is exactly what x264 softens first at `superfast`/`fast` CRF 20,
  and four platforms then re-encode that softness. The extra encode time is the
  trade.
- SOURCE FOOTAGE STAYS AT THE ORIGINAL RESOLUTION. Clip sections used to
  download at 720p (`downloadSection`) and get stretched to 1080x1920, which is
  the softness you see on a posted short. They now pull 1080p; a full VOD
  prefers 1440p and falls back to 1080p. Every quality-critical `scale` uses
  lanczos. The long-form punch-in (`animatedReframeChain`) feeds zoompan a
  cover already sized to the max zoom so the crop at target zoom is 1:1 with
  the output instead of bilinear-upscaling.

## Clip metadata conventions (titles, descriptions, tags)

Clip titles are NEVER raw transcript fragments — a slice of what was said
reads as a broken, mid-sentence thought. Titles are written by Claude in
`src/lib/clipping/titles.ts`, which carries the channel's title style guide:
a system prompt with example titles plus the recurring keyword set (AI, vibe
coding, Claude, ChatGPT, AI agents, coding, SaaS, startup, business,
building in public, engineering, automation). The heuristic titler in
`src/lib/clipping/editor.ts` (`generateClipTitle`) is only the offline
fallback when no API key is configured or the call fails.

- Apply the SAME approach to any future clip/video metadata generation —
  descriptions, tags, hashtags: put `brandPromptBlock(channel)` from
  `src/lib/brand/kit.ts` in the prompt (it carries the keywords, the voice,
  the banned words and the hashtag policy), take the title examples from
  `brandTitleExamples()`, run what comes back through
  `applyBrandRules(text, channel)`, and write viral, keyword-aware copy with
  Claude rather than slicing the transcript.
- HASHTAGS FOLLOW THAT RULE (`hashtags.ts`). Everything the app books by itself
  — the pipeline's booking sheet, the clip job, the ingest scan — reaches the
  queue through `generateClipMetadata`, which returned `hashtags: []`, so every
  automatically scheduled short posted untagged with no YouTube `snippet.tags`
  at all; only the Uploading Center's own button (`publisher/ai-copy.ts`) ever
  wrote them. The offline fallback matches the kit's keywords on WHOLE WORDS —
  "AI" as a substring hits "said", "again" and "email", which would tag every
  clip ever made with the channel's biggest keyword.
- Every generated clip shows its title in white text centered just above
  the video band (over the blurred fill) by default: the ready-to-post
  render burns it in (`writeClipDownloadAss` + `buildClipTitleDialogue` in
  `captions.ts`), and fresh editor projects seed the matching white text
  overlay (`makeTitleOverlay`).

## Caption presets and bundled caption fonts

The generator's caption styles are `CAPTION_PRESETS` in `captions.ts`, ported
from BridgeClip's engine presets. Their faces (Montserrat, Poppins, Anton,
Archivo Black, Instrument Serif, all SIL OFL with licence files alongside) live
in `public/fonts/captions/`. The browser loads them through `@font-face` in
`globals.css`; ffmpeg gets them because every `ass=` filter goes through
`assFilter()` (`caption-fonts.ts`), which adds `fontsdir`. Add an `ass=` filter
without it and libass silently falls back to a system face.

- The ASS `Fontname` is the family's own name (`Montserrat Black`, not
  `Montserrat` at weight 900), and `buildAss` turns Bold off for bundled faces,
  or libass fakes bold on an already-heavy face.
- A job's `captionPreset` decides the burned-in look; a job without one (every
  Stream Pipeline run) keeps `defaultCaptionStyle`.
- Boxed styles draw the plate in `backgroundColor` (BorderStyle 3 paints the box
  in OutlineColour). A popped (scaled) word breaks the plate into steps, so
  boxed presets fade instead.

## Clip previews: center + blur, always the whole frame

Every surface that shows a clip renders through `ClipFrame`
(`src/components/clips/clip-frame.tsx`), never a bare `<video>`. It reproduces
the center + blur composition `renderCaptionedVertical` burns into the
ready-to-post file: the whole frame `object-contain` over a blurred, dimmed
copy of the same footage.

- CENTER + BLUR IS PUNCHED IN, and one constant says how far:
  `DEFAULT_CENTER_BLUR_ZOOM` in `src/lib/clipping/centerBlur.ts` (a leaf, no
  imports, tested). Dropping the whole widescreen frame into the middle of a
  9:16 canvas left the footage as a thin band with blur taking the rest of the
  height, so the centred copy is zoomed and the extreme left and right edges of
  the source are given up ON PURPOSE. Everything reads that one number: the
  ready-to-post render (`verticalCompositionChain`), the Clip Editor's export
  and live preview through `reframe.scale` (which is why a new project is
  created at that zoom, not 1), the burned title's position
  (`centerBlurVideoTopFrac`, used by `framingVideoTopFrac` too), and `ClipFrame`.
  It is an OPTION, not a law — the editor's Zoom slider goes back to 1.00x for
  the full width of the source.
- NEVER `object-cover` on a clip — it crops to the box's shape, throwing away
  whatever the render kept. `ClipFrame` reproduces the punch-in with a plain
  `scale()` over `object-contain`, capped at `centerBlurCoverScale` so a file
  that is ALREADY the shipping 9:16 shape is not zoomed a second time.
- NEVER let a clip letterbox onto the card background — black bars are the bug
  this exists to prevent. A tile has to look right whichever file is backing
  it: the finished 9:16 render (`downloadFile`), the instant 16:9 preview
  published before the HD render lands (`previewFile`), or the neutral master
  of an older job whose ready render never happened (`file`).
- Preview boxes are a full `aspect-[9/16]` — the shape the clip posts in — so
  nothing is cut off. Use `aspect="16/9"` only when the subject genuinely is a
  widescreen master (e.g. an editor project's source).

Center + blur is the FALLBACK composition, not the target one — see
auto-framing below. It is still what `ClipFrame` must be able to show, because
a clip whose speaker could not be found is composed exactly that way, and
because the preview has to look right for a 16:9 master too. `compositionMode`
still defaults to `"center-blur"` at project creation (`editor.ts`) and on load
(`schemas.ts`). `DEFAULT_CLIP_LAYOUT` in `layouts.ts` is `"restream-stack"`,
but that is only a parameter fallback for the opt-in layout-variant helpers —
it is NOT a shipped default, so don't "fix" it into `center` and change what
the variants mean.

## Which moments become Shorts, and how they open (`transcript-select.ts`, `virality.ts`, `channel-lessons.ts`)

The 2026-11-01 audit of 558 Shorts found the auto clips were general musing
with summary titles (median 181 views) while the ones that worked named one
specific thing (median 332). Three rules hold that line:

- THE CHANNEL'S OWN RESULTS ARE IN EVERY PROMPT. `channel-lessons.ts` gives the
  picker, the virality judge and the title writer the best and worst recent
  YouTube Shorts from the analytics store, falling back to a measured baseline
  until 15 are measured. Never replace it with generic "viral" examples.
- A CLIP OPENS ON ITS HOOK. The judge sees each clip as timed lines and returns
  `openAt`; `matchLineTime` only accepts a time that is one of the clip's own
  line starts, and `recutToHook` only moves the start later and never below the
  length floor. The re-cut happens before render, so captions and the title
  follow it.
- PRODUCT ON SCREEN IS A TIEBREAK (`PRODUCT_BONUS`, 8), not a reason to pick a
  weaker moment.
- All three passes ask Claude through `claude -p` first (`clip-writer.ts`,
  `CLIP_WRITER=off` to skip) and fall back to the configured models.

### Finding the moments in a long stream (`moment-finder.ts`, `tighten.ts`)

- A recording of `FINDER_MIN_SEC` (30 minutes) or more goes through
  `findMoments`: every part of the stream is read by a scout, and an editor pass
  then sees only the marked moments. Shorter recordings keep the single read.
- FEWER CLIPS IS A VALID ANSWER. Picks under `KEEP_SCORE` are dropped, and
  `jobs.ts` does not top a finder result up with loudness-only moments.
  `null` means no model answered, which still falls back to the old route; an
  empty list means nothing was good enough.
- `scripts/find-clips.ts` (`npm run clips:find`) runs the same finder on a local
  file. Its `look` step shows the frames to Claude and holds back a clip with
  anything private on screen. It never books or uploads.
- `clips:find -- auto --recordings <folder> --out <folder>` does every step for each
  finished OBS recording of 20 minutes or more. It runs nothing while any
  recording was written to in the last 10 minutes, and picks up where it stopped.
- `tighten.ts` cuts pauses from MEASURED silence, never from word times: Whisper
  ends words 0.3 to 0.45 s early.

## Auto-framing a clip on the speaker (`subject.ts`, `framing.ts`)

A short that shrinks a whole widescreen recording into the middle of a 9:16
frame reads as a downscaled desktop. The ready-to-post render instead gives
the frame to whoever is talking: `planClipFraming` (`autoframe.ts`) locates
the speaker and picks one of three compositions, and `renderCaptionedVertical`
takes the result.

- Detection is dependency-free and offline: ffmpeg decodes the section once
  into a 192x108 raw RGB strip and `subject.ts` works on a cell grid over it.
- What separates a person from a screenshare is NOT skin tone — warm syntax
  highlighting, a beige sidebar and a photo on a web page all pass a skin
  test. It is skin tone that MOVES CONTINUOUSLY, accumulated across the whole
  clip (`speakerMap`). Text changes in bursts, a photo never changes at all.
  Measured on real streams, that product leaves the camera as the brightest
  thing in the frame. Don't "simplify" it back to a per-frame skin search.
- Per-frame tracking only searches INSIDE the region the clip-wide map found,
  so a face on the screen can never pull the crop across the frame.
- THE FACE DETECTOR GOES FIRST (`face.ts`, `scripts/clips/face_track.py`). On
  the basement camera the skin-and-motion map often finds nothing (a warm room
  reads as skin wall to wall) and the clip shipped as a strip over blur. YuNet,
  the same model and Python the story edit uses, finds the face in every camera
  frame; the face that stays put across the clip is the speaker
  (`pickSpeakerFace`), a face shorter than 10% of the frame is a camera overlay
  (`speaker-stack`), and the crop holds still until the face drifts 18% of its
  width (`holdThenMove`). No Python, OpenCV or model file returns null and the
  skin detector below runs exactly as before. `CLIP_FACE_FRAMING=off` skips it.
- NIC'S OBS SCREEN SCENES GET THEIR OWN LAYOUT (`stream-stack.ts`), checked before
  the generic ones: when the speaker's face sits in the camera corner
  (`OBS_CAMERA`), the camera goes on top, the screen underneath without the live
  chat, subscriber goal or taskbar, and the title and captions in the band between. The generic stack
  cut the chat into the camera shot and burned captions over it. Moving the
  camera in OBS means changing `OBS_CAMERA`.
- Three modes, and the fallback is load-bearing: `subject-fill` (crop 9:16
  around the speaker, fill the frame, pan with them), `speaker-stack` (a small
  camera on a screenshare — lead with the DETECTED camera region instead of
  the hardcoded corner guess, screen kept as a banner), and `center-blur` when
  confidence is low. Detection failure must always land on the last one:
  `planClipFraming` never throws.
- Only crop's `x`/`y` may vary with time. Its `w`/`h` are evaluated once at
  graph-config time where `t` is NaN, so the window SIZE is fixed per clip and
  only its position is keyframed (`keyframeExpression`).
- The burned title has no letterbox to sit above once a clip is full-bleed —
  `framingVideoTopFrac` is what tells `writeClipDownloadAss` where the footage
  starts under each mode.
- The Clip Editor reaches the same decision through
  `POST /api/clips/<jobId>/autoframe`, which answers in the editor's OWN
  settings (`framingToReframe` → `crop-fill` scale/offset, or the camera-lead
  layout plus a `faceSource`). That is deliberate: the live preview and the
  export already render those, so auto-framing needs no second code path.
## Carousels (`/carousels`)

Slide copy is written by `src/lib/studio/carousel.ts` from a script, a
long-form transcript (which is what the Stream Pipeline produces), a clip, an
uploaded photo batch, or pasted text. Deck sizing lives in
`src/lib/carousels/deck.ts` — imported by BOTH the page and the generator, so
the picker can promise what the server will do.

- One source can produce several carousels in a pass. Each batch gets its own
  angle from `CAROUSEL_ANGLES` and they run concurrently; a single batch is
  asked for with no angle and no batch record, which is what keeps the
  pipeline's unattended carousel exactly as it was.
- DECKS ARE WRITTEN BY OPUS 5.5 THROUGH CLAUDE CODE. `generateCarousel` asks
  `runAi` with `writer: "claude-code"`, which runs `claude -p` headless
  (`src/lib/ai/claudeCode.ts`) on the machine's own Claude login: no tools, no
  settings, no MCP servers, and a scratch working folder so no CLAUDE.md is read
  into the writer. If the CLI is missing or gives no answer, the call falls back
  to the configured models exactly as before. `CAROUSEL_WRITER=off` turns it
  off; `CLAUDE_CODE_MODEL` picks another model. It never spawns under test.
- A deck is ONE STORY. `CAROUSEL_SYSTEM_PROMPT` has the model find the story
  first (goal and stake, obstacle, turn, outcome) and state it as "I needed X,
  but Y, so Z, which meant W" in the reply's `story` object, which the parser
  ignores. Slides chain with BUT/SO, every slide but the last ends on a swipe
  bridge, the payoff is held back to its own slide, and it is written first
  person in Nic's voice. CoLateral is plugged where the session shows it, never
  as a slide that only recites what it is, and the CTA invites people to try it
  WITHOUT spelling out the address: the header puts colateralai.com
  (`COLATERAL_SITE`) on every slide and the CTA slide paints a "Try it at
  colateralai.com" button under its copy. The words a skimmer must catch are
  wrapped in `**double asterisks**`; `src/lib/carousels/emphasis.ts` parses them,
  the painter sets them heavier and in the accent colour, and anything that
  matches slide copy as words (anchoring, the vision gate, the hook check) reads
  it through `plainCopy`. A new reader of slide copy must do the same.
- THEN EVERY DECK IS REVIEWED. `reviewCarouselStory`
  (`src/lib/carousels/storyReview.ts`) runs at the end of
  `illustrateFromRecording`, and on decks with no recording to illustrate from
  inside `generateCarousel` / `generateCarouselBatches`. It swipe-tests every
  slide 1-10 and rewrites anything under 9, and checks the plug. Where the
  deck has stills (only `fit: "frame"` stills — an uploaded photo is never
  dropped), they are copied to a temp folder and Opus opens each one with the
  Read tool beside its slide, rewrites a slide to match what its picture shows
  or drops the picture, and drops repeats of an earlier shot. Slide count and
  order are fixed (pictures are positional) and a reply that changes them is
  thrown away. It fails open: no CLI, no answer, the deck stands as written.
- Every slide is set in Inter (`SLIDE_FONT_STACK` in `src/lib/carousels/render.ts`,
  with Arial and its metric-compatible substitutes behind it). The canvas
  renderer and the editor's live text overlay both read that one constant —
  change it there, not per call site, or what you drag stops matching what
  exports. The browser loads the app's own `InterVariable.woff2` and
  `renderSlideCanvas` waits for it; the SERVER cannot use the variable font
  (`@napi-rs/canvas` draws every weight as the default instance), so
  `registerSlideFonts` in `renderDeck.ts` registers the static weights in
  `public/fonts/slides`. A weight used by the painter must be in
  `SLIDE_FONT_WEIGHTS` and have its file there, or the server sets it regular.
- The look is CoLateral's, in one of two themes (`SLIDE_THEMES`, chosen in
  Settings as `carouselTheme`, black by default): a gradient ground with
  drifting Office Blue / violet / cyan glows, a fine grid and grain, the Beam
  Buddy mark (drawn from its sprite, never fetched) with the wordmark and
  colateralai.com, a progress bar, left-set copy, a numbered kicker and a ghost
  slide number on middle slides, a Swipe/Next pill, and a Follow pill plus a
  "Try it at colateralai.com" button on the CTA. `setSlideTheme` is module
  state like the signature: the app provider sets both from the document, and
  `renderCarouselDeck` sets both from app data before it plans, because the
  deck fingerprint includes them. Before that, server-rendered (posted) decks
  were never signed at all.
- `slideLayout` decides the template per slide. `bleed`: a full-slide cover
  image — the HOOK — with the headline low over a dark gradient and its bold
  keyword in a blue box. `framed` / `photo`: the picture on top, then the
  theme's ground painted from the picture's bottom edge down (so the blurred bed
  never shows), the brand strip and progress bar set in the gap under the
  picture, and the copy centred below it. A picture too tall to leave room (a
  16:9 still on a 16:9 slide) falls back to `bleed`. `plain`: header on top.
- THE HOOK IS A FRAME FROM THE STREAM. `illustrateFromRecording` cuts
  `HOOK_CANDIDATES` stills across the stream plus the opening and closing
  minutes (where Nic is usually on full camera — a small webcam inset over a
  screen share never makes a hook) and hands them to the review, which picks
  one and says where its subject sits (`hookFocus`). `cropForHook` cuts a 4:5
  window around it so `cover` never slices the face, and
  `attachHookBackdrop` makes slide 1 a `bleed`. Candidates that lose are
  deleted from `data/carousel-images`.
- EMOJI ARE PICTURES, NOT GLYPHS. No font in that stack has an emoji in it, and
  the SERVER has no emoji font at all — a deck booked into the publish queue is
  painted by `@napi-rs/canvas`, so every emoji the copy asked for came out as
  empty space while the browser preview looked fine. `src/lib/emoji/apple.ts`
  splits a line into text and emoji runs and names the Apple image for each;
  `render.ts` measures and paints those runs itself (which is also why wrapping
  cannot go back to a plain `measureText` on the whole string), the browser
  loads them `crossOrigin="anonymous"` so the export can still make a blob, and
  the server reads them from `data/emoji-apple` through
  `src/lib/carousels/emojiFiles.ts`. SEVERAL filenames are tried, not one, and
  each was a glyph that came out blank until it was added: `emoji-data` keeps
  U+FE0F for some glyphs (🛠️ is `1f6e0-fe0f.png`) and drops it for others, and
  zero-pads codepoints below U+1000 (1️⃣ is `0031-fe0f-20e3.png`, which is every
  keycap a numbered listicle is made of). There is no rule to derive — probe the
  CDN before assuming a name.
- A CHANGE TO THE PAINTER MUST BUMP `PAINTER_VERSION` in `deckFiles.ts`. Decks
  already rendered to `data/carousel-decks` are served from disk and their
  slides are unchanged by a fix to how they are drawn, so without the bump the
  old pictures are what gets posted.
- A still is FRAMED, never cropped (`fit: "frame"`, `attachSlideBackdrops`).
  Cropping a 16:9 frame to fill a 4:5 slide throws away 55% of its width from
  the middle out — which is the half the webcam is in, so the deck became a zoom
  into the middle of a screen share with Nic's face sliced off the edge. The
  whole frame sits high in the slide over a blurred fill of itself, with the
  copy band under it, so the face AND the editor AND the terminal are all in
  shot. Same rule as clips: never `cover` footage. `FRAME_POSITION` is read
  exactly as CSS `object-position` reads it, because the editor's live overlay
  IS an `object-position` — anything cleverer has no CSS equivalent and the two
  silently drift apart.
- THE COPY IS SIZED TO ITS BAND, not set at a fixed size (`fitCopy`). A photo
  slide's band is the strip under the picture and the generator is allowed a
  220-character body, which is more lines than that strip holds — so the block
  was drawn straight past both ends of it, heading onto the picture and the last
  body line through the accent bar. Wrapping changes the line count, so the size
  is re-measured after each step down rather than solved once.
- LOOK AT A DECK BEFORE IT GOES OUT. `npm run carousel:proof` renders a stored
  carousel to the exact files the publisher would post and prints their paths
  with each slide's copy. Both defects above shipped for weeks because nothing
  ever opened the picture — a passing `npm test` says the geometry is right, not
  that the slide has words on it.
- A carousel written from a RECORDING is illustrated with the recording, and
  the COPY IS WRITTEN FIRST. The model is given a timestamped transcript of the
  whole stream (`transcriptDigest` thins it, never truncates — a 9k-character
  slice meant eight slides were written out of the first thirteen minutes) and
  returns an `atSeconds` per slide; `anchorSlides` in
  `src/lib/carousels/anchors.ts` turns those into the seconds the stills are cut
  at, falling back to matching the slide's own words against the transcript and
  then to an even spread. Never illustrate before the copy exists: spreading
  stills evenly puts the agent-terminal slide on whatever was on screen at
  minute 32, which measured 4.8/10 for relevance against 8.6/10 anchored.
- Stills are still CHOSEN, not grabbed — several candidates around the anchor
  are scored on exposure, detail and sharpness, near-duplicates are pushed down,
  and a slot with only black/blurred candidates gets no picture rather than a
  bad one. `attachSlideBackdrops` lays the winner behind the copy under a scrim.
  The candidate window is deliberately NARROW (`CANDIDATE_SPREAD_SEC`): a
  screen-share is a different application ten seconds away, so wandering to find
  a prettier frame breaks the anchor — widening it to ±10s took a slide from 9
  to 2.
- Then the still is LOOKED AT. `relevance.ts` shows the top candidates to a
  vision model with the slide's words and takes the BEST-rated one if it clears
  8/10; if none do, that slide gets no picture. Best-rated, not first-to-pass:
  the candidates are seconds apart and differ only in the instant caught, so
  that comparison is what steps off a blink or a hand across the face. Anchoring alone cannot tell a crossfade, a
  blink, or "the transcript is right there" sitting on a music generator — every
  failure left after anchoring was a question about what is IN the frame. It
  runs on `FAL_KEY` (the free text gateway refuses images) and fails OPEN: no
  key, or a dead endpoint, and the looks-only pick is used exactly as before.
- `ExtractedFrames.images` is POSITIONAL and may contain nulls. A rejected slide
  must keep its place — pushing the next slide's picture back onto it is how one
  bad frame becomes eight wrong ones.
- `scripts/eval-carousel-frames.ts` is how that number is checked: it runs the
  real path over a stored source and writes each slide's copy next to its still,
  for a person (or an agent) to score. Re-run it after touching the prompt or
  the picker rather than guessing — this pipeline is stochastic, one deck is not
  evidence, and two changes made on intuition here each made it measurably
  worse. `scripts/calibrate-relevance.ts` is the matching check for the gate:
  it re-rates frames whose true score is already known, which is the only way to
  tell a gate that works from one that passes everything.
- Uploaded photos land on disk (`data/carousel-images`, served by
  `/api/studio/carousels/images/<id>`), never inline as data URLs — a batch of
  base64 photos in `data/capital-command.json` would be re-read and rewritten
  on every app-data operation.
- Every uploaded photo gets its own slide: `resolveSlideCount` raises the deck
  to the photo count, and a short model reply is padded rather than dropping
  photos. The model never sees the photos — the description box is how it knows
  what they show.
- A photo takes the top of the slide and the copy stays in `heading`/`body`
  with a `textBand` under it, so one photo slide still renders correctly at
  4:5, 1:1, 9:16 and 16:9 without being laid out per ratio.

## Remotion / motion video conventions

When asked to make a "motion video" (a new Remotion short/segment), the
video is not done until it's wired into the app's Segment Deck, not just
committed as a standalone project under `video/`.

- Standalone Remotion projects live under `video/<project-name>/` (own
  `package.json`, `Root.tsx`, `Video.tsx`, `src/scenes/`, `src/components/`)
  — see `video/vibe-coding-first-steps/` as the reference layout.
- The Segment Deck (`src/app/presentation/deck.tsx`) is the in-app viewer —
  a `PROJECTS` array of `{ id, name, description, format, slides[] }`. It is
  NOT auto-discovered; every new video project must be added there manually:
  import each scene component and add a `Project` entry with one `Slide`
  per scene (id, title, note, component, durationInFrames).
- Note: `video/ai-price-war` and `video/free-ai-builds-intro` were never
  wired into the deck — don't treat their absence there as the pattern to
  follow; `vibe-coding-first-steps` (added in PR #155) is the example to
  copy.
- After wiring it in, verify by running the dev server, opening
  `/presentation`, selecting the new project tab, and confirming the
  Player actually renders/autoplays each scene — don't just rely on
  `tsc --noEmit`. When the dev server is off-limits, the equivalent check is
  `npx remotion still src/remotion/deck-entry.tsx "<project>--<slide>" out.png`
  — same bundle the Download MP4 button uses, so a scene that stills cleanly
  will play in the deck.
- A project directory may back MORE THAN ONE deck entry. `video/broll-collateral`
  is one Remotion project whose ten scenes are grouped into four `PROJECTS`
  entries; share the theme/components rather than copying a project folder per
  deck tab. Deck entries can carry a `group` label, which the picker renders as
  a section heading.

## B-roll for advertising collateral

`video/broll-collateral/` is the library of 5-second product-footage clips
(see its README). Two rules hold it together:

- **The product screenshots are drawn, not captured.**
  `src/components/AppWindow.tsx` renders the app's own chrome, sidebar groups,
  and screen bodies as components. When the real nav or palette changes, update
  that file and `video/broll-collateral/src/theme.ts` to match — stale-looking
  footage is the failure mode here, and a captured PNG also goes soft when a
  screen sits close to camera.
- **Every clip is exactly 150 frames and self-fades at both edges**
  (`clipFade` in `src/motion.ts`), so any two cut together without a flash. New
  B-roll clips must keep both properties or they stop being interchangeable.
  Use the helpers in `src/motion.ts` (`enter`, `stagger`, `ramp`, `drift`)
  rather than hand-rolled easings, so the whole library moves as one system.

## The CoLateral canvas bridge (`src/lib/colateral`)

- **The messages are pinned.** `docs/colateral-card-contract.md` lists every
  `colateral:*` and `capital-command:*` message; `contract.ts` has the types and
  JSON schemas and `contract.test.ts` fails when either side drifts. Change
  `protocol.ts`, `contract.ts` and the CoLateral host together.
- **A page is drivable by calling `useColateralSurface`.** A control that
  publishes, sends or deletes sets `destructive: true`. A handler refuses with
  `false` or, better, `refuse("why")`, so the agent hears why.
- **Booking from the canvas never has its own path.** `book-clip.ts` calls the
  Uploading Center's `schedule`, which posts to `/api/publish`; the duplicate
  guard, caps and any approval hold live there. Do not add a second route.
- **Personal finance is not marketing.** `src/lib/personal-routes.ts` lists the
  pages that stay out of `routes.ts` and out of `registerSurface`.
