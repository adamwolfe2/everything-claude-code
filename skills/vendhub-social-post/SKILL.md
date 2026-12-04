---
name: vendhub-social-post
description: Post today's approved VendHub Studio social posts (X, LinkedIn company page, Instagram, Facebook Page, YouTube Shorts) through browser-harness in Adam's Chrome, then mark them posted in Studio. Use when Adam says post today's posts, run the social posts, or turn daily social posting on or off.
---

# VendHub social post

Studio is the source of truth. A post goes out only when its `mkt_posts` row is:
- `scheduled_for` = today (America/Los_Angeles)
- `status` = `approved` (Adam or Jeff approved it in Studio)
- `posted_url` empty
- on a channel switched on in `~/.config/vendhub-social/config.json`

Nothing else decides what posts. To change a post, edit or unapprove it in Studio.

## Run it

```bash
S=~/everything-claude-code/skills/vendhub-social-post/scripts/post_daily.py
python3 $S login            # one-time: open the 5 sign-in pages in the posting Chrome
python3 $S                  # dry run: lists what would post, checks each account
python3 $S --live           # posts for real, then checks each live post
python3 $S --date 2026-12-01 --live
python3 $S preflight        # checks tomorrow: unapproved, missing media/hashtags, signed-out accounts
python3 $S install          # posts at run_at (09:30) + retries 10:30, 12:30; preflight 17:00
python3 $S uninstall
python3 $S --self-test
```

Log: `~/Library/Logs/vendhub-social.log`. Every live run and preflight ends with a macOS notification.

## Posting Chrome

Posting runs in its own Chrome (profile `~/.config/vendhub-social/chrome`, debug port 9333, browser-harness `BU_NAME=vendhub-social`), never Adam's Chrome. Other sessions drive Adam's Chrome and stole tabs mid-post (12-01). The script starts this Chrome if it is closed. Its sign-ins are separate: run `login` once and sign into all five accounts there.

## Safety rails

- **Account guard.** Each platform checks the signed-in account before posting and aborts on a mismatch:
  - X: the switcher must show `@vendhubhq`.
  - LinkedIn: the admin page must load for company `144152743`, and the composer must post as VendHub.
  - Instagram: the nav must link to `/vendhubai/`, checked again on the share screen.
  - Facebook: the Page `61596965406793` must show "Manage Page" (switched into the VendHub Page profile), and the composer must post as VendHub.
  - YouTube: Studio must be on channel `UCkXNRIHtaX4CRucOZXIbsiQ` named VendHub (@VendHubHQ). Title = first line (100 chars max), description = the rest; "not made for kids", Public.
- **Caption check before publish.** Every platform reads the composer back and aborts unless it holds the full post text. Instagram lost its caption twice (11-30, 12-01) before this existed.
- **Live check after publish.** The script opens the live post and checks every caption line, the image/video and the first comment. A failure still marks the row posted (it is live) but writes `Autopost ...: posted, but check it: ...` into the row's notes and the notification says NEEDS YOU.
- **No double posts.** Right before the publish click the run writes `~/.config/vendhub-social/attempts/<row id>`. A later run never re-posts such a row; it only looks for the post on the account and records it. If the post truly is not there, delete that file to allow a repost.
- **Retries.** 10:30 and 12:30 runs pick up rows that failed before publishing. Posted rows are skipped (`posted_url` set).
- **Studio is the record.** A row becomes `posted` with the live URL only once the post is found on the account. Failures write `Autopost ...: not posted: <reason>` into the row's notes.
- **First comment.** From Studio: `sample_comments`, else a `First comment: ...` line in notes, else (LinkedIn text saying "in the comments") `Try it here: <link>`. Only LinkedIn comments are automated; preflight flags others.
- **Platform quirks.** LinkedIn text goes in with one `Input.insertText` (Enter keys scramble lines). Facebook text goes in by paste, waits for Next to enable (photo processing), clicks Post via the element (a coordinate click mid-slide opens Scheduling options), dismisses the "Call Now button" upsell, and waits for the composer to close before leaving the page (else Chrome's "Leave site?" stalls the run).

## Needs

- The Mac awake at run time (a missed time runs on wake; Mac off all day = nothing posts).
- Studio DB credentials from `~/vendhub-website/.env.local` (`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`), or `STUDIO_SUPABASE_URL` and `STUDIO_SUPABASE_KEY` in the environment.

## Where the posts come from

`~/VendHub_Launch_Work/social-autopilot/weekly.py` (launchd `com.adamwolfe.vendhub-social-weekly`, Mon and Thu 10:00) fills every empty weekday in the next 21 days: four posts and one graphic per day in the house pattern (`STYLE.md` there, plus the posts that went out and Jeff's own edits), saved as `review` for Jeff. It never approves or posts. Rules live in `problems()`; run `--self-test` after edits. Graphics: `render.mjs`. Log: `~/Library/Logs/vendhub-social-weekly.log`. Jeff gets a Slack reminder at 5pm PT for anything unapproved the next day (website cron `approval-nudge`).

## Not covered

- **YouTube without a video:** a `youtube` row needs an mp4/mov/webm in `asset_urls` (vertical, up to 3 min, so YouTube files it as a Short); otherwise it fails and stays approved.
- **Instagram auto-share to Facebook:** keep it off. Studio has its own Facebook rows, so auto-share would double-post.
- **Reddit and communities:** these stay manual.
