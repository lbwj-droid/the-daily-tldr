# The Daily TL;DR

A Drudge-style link board for five readers aged 19 to 25 in India. Two issues a week, **Monday and Friday**, at most **10 links** each. Every issue is built at about 05:37 Dubai time and shown to readers from **07:30**, and it's curated from the Google Sheets app.

## How an issue is made

1. **About 05:00 to 06:00 Dubai, Monday and Friday:** Vercel Cron calls `api/cron-issue.js`, which starts the GitHub workflow (`.github/workflows/daily.yml`). GitHub's own schedule (05:37 and 06:37) is a backup, because it can start hours late. Automatic starts do nothing if the issue already exists, or if it's no longer Monday or Friday in Dubai. Vercel needs `GH_DISPATCH_TOKEN`: a fine-grained GitHub token with Actions read and write on this repository only.
2. `scripts/build-edition.mjs`:
   - reads your **Inbox** and **Desk** tabs
   - fetches the sources listed in the Sheet's Sources tab for the days since the previous issue
   - drops YouTube videos longer than 30 minutes
   - asks Claude to fill whatever room is left under the 10-link limit (at most 3 Hindi items), using `prompts/editorial.md`
   - rewrites and fact-checks the headlines
   - writes `public/data/editions/<date>.json`, keeping the last 8 issues, and commits it; Vercel redeploys
   - mirrors the issue into the **Today** tab
3. The site loads the issue, then applies your Today-tab edits through `/api/overrides`, which refreshes about every minute.
4. If the build fails, nothing is published and GitHub emails you.

**Preview:** `https://the-daily-tldr.vercel.app/?preview=1` shows the next issue before 07:30, including every reader's personal links. It isn't secret; it simply isn't linked from anywhere.

## Your tabs in the Sheet

**Inbox:** links for the next issue. Each row must be used in that issue.

| Column | Meaning |
| --- | --- |
| `issue_date` | Blank means the next issue. A future date holds the row until that issue. |
| `thumbnail` | Optional image link for this item. A Drive share link of an image in the "TL;DR uploads" folder works. |
| `arc` | Optional story arc (column J): a name from the Arcs tab, or `none`. Blank lets Claude tag it. |
| `section` | Blank means Editor's Picks (usually 4 an issue, up to 9). Also `lead`, `india` or `world`. |
| `url` | Required. Use a newsletter's gift or share link where it has one. |
| `my_headline` | Optional. If blank, Claude writes one from the article's title. |
| `important` | `yes` shows the headline in blue. |
| `for` | A reader's nickname shows the link only on that reader's page. |
| `subscriber` | `yes` adds a [subscriber] tag. |
| `status` | Filled in by the pipeline (`used <date>`). Clear it to reuse the row. |

**Desk:** "Notes from the news desk", above the lead. One row per issue: `teaser` (one line) and `url` (a Google Doc shared as "anyone with the link can view"). Every row needs the issue's date in `issue_date` (for the next issue, its Monday or Friday date; for a note added after an issue is out, that issue's date). A row with a blank `issue_date` never shows, and each build names it in the run report notes (not a warning, so the run still passes) (from 18 Dec 2026). No row means no Desk box.

**Today:** one row per link in recent issues. Edits show on the site within about a minute.

| Column | What to do |
| --- | --- |
| `my_headline` | Replaces the headline. It also becomes a style example for Claude. |
| `status` | `hide` removes the link. `lead` makes it the lead (the old lead goes back to its own section). `pin` keeps it at the top of its section in every issue. |
| `section`, `rank` | Move a link to another section, or reorder it within one (1 = top). |
| `important`, `for` | As in the Inbox. |
| New row | Add `date`, `url` and `my_headline` (leave `ai_headline` blank) to add a link to a published issue. |

## Focus topics (showcase sections)

A focus is a time-boxed section shown under the lead, for example "Campus Watch, Week 1 of 2". Several can run at once. None is live at present: Campus Watch ended on 27 Oct 2026 and its priorities now steer the India section through `prompts/india.md` (a section brief, set with `brief` in `config/settings.json`).

1. Write the brief: copy `prompts/focus/_TEMPLATE.md` (or edit `campus.md` / `mideast.md`) and fill in its 7 parts.
2. In `config/focus.json`, set the focus's `enabled` to `true`, plus its `start` date, `days`, `maxLinks` and any extra `sources`.
3. Focus links, including pinned ones, count towards the issue's 10-link limit. When the last day passes, the page goes back to normal by itself.
4. **Pinned links:** in the Sheet, add a row with `section` set to the focus key (`campus`, `mideast`), plus `url` and `my_headline`, and `status` = `pin`. It stays at the top of that section in every issue, marked START HERE, until you clear the status. Pins can also go in regular sections.

Each run's `reports/last-run.json` shows `focusCoverage`: how many candidate stories matched each focus in that issue's window. Use it to check whether `maxLinks` is realistic.

## Story arcs pilot (from November 2026)

The running storylines every link is attached to, so a new headline lands on a story the readers already know. Plan and reasoning: the "Daily TL;DR: hyper-curation working notes" Claude Doc. Nothing changes on the page until the **Arcs** tab has at least one active arc.

**Arcs tab**: the first build with arcs (9 Nov 2026) fills it from `config/arcs-seed.json`; after that, edit the Sheet only.

| Column | Meaning |
| --- | --- |
| `arc` | Short name shown as the label, for example `Exam paper leaks`. At most 40 characters. |
| `side` | `india` or `world` |
| `status` | `active` (or blank): Claude tags links to it. `watch`: kept, not looked for. `closed`: retired. At most 8 active. |
| `so_far` | One line, shown when a reader taps the label: "The story so far". |
| `notes` | Yours. |
| `links`, `clicks`, `last_link` | Written by each build, over the last 4 issues. |

- Claude tags every link with an arc, or none (at most 1 per issue: the period's biggest story), or `new` ("New story to watch", at most 1).
- Your own links: type the arc in the Inbox `arc` column (column J), `none` to keep it out, or leave it blank for Claude to tag. In the Today tab, the `arc` column (column N) changes or clears a label live.
- **Recap**: every 4th issue counted from the first issue with arcs, a box above the lead says what changed on each arc over the last 4 issues, with one "Test yourself" question (tap for the answer). One extra Claude call. Check it in the preview.
- **Questions**: a "? Ask" button under each link (shown once arcs exist). Questions land in the **Questions** tab with the reader's name. Answer one per issue in the Desk note and write `answered` in its `status`.
- **Pilot tab**: each build adds a row for its issue; type your curation minutes in `minutes`.
- **Primers**: Arcs columns I `primer` (an explainer link) and J `primer_headline`. The first issue that has it shows it as a "Start here" link at the top of the arc's section (it counts towards the link limit); after that it sits behind the arc label, under "The story so far". Clicks on primers are counted separately in `arcReport`.
- **Hard cap** (`hardCap` in settings, from 13 Nov 2026): the link limit is absolute for Claude. If your own links fill it, Claude adds nothing, and a new primer waits for an issue with room. If you go over it on purpose, write why in that issue's Pilot tab `notes`.
- **Restart**: `arcs.startIssue` in settings (14, from Fri 11 Dec 2026) is where recaps and the arc report start counting.
- **Extra picks**: Claude may add up to 2 links beyond the 10-link limit (`extraMax` in settings) for a story readers must not miss. The preview marks them "Extra pick"; hide one in Today if you disagree.
- **Your edits as feedback**: each build reads what you did with the last 4 issues (Today tab: hides, section and arc changes, `lead`, `important`, rows you added; your Inbox links, including ones you later hid; clicks) and gives it to Claude before it picks. Today's `note` column (column O) is for a few words on why ("sent on WhatsApp already"); Claude reads it. The run report's `feedback` counts the edits it saw.
- At each recap, Claude drafts an update of each active arc's `so_far` from the period's links into Arcs column K `so_far_draft` (same call as the recap; readers never see it; drafts of active arcs with no links are blanked). Copy a draft into `so_far` if you agree; it shows from the next issue.
- At each recap, `reports/last-run.json` has `arcReport`: links and clicks per arc, clicks on arc links versus other links, questions, and your logged minutes.

## Personal links for readers

Give each reader `https://the-daily-tldr.vercel.app/?r=<name>`. Your own page, `?r=lester` (`editorReaders` in settings), shows every reader's personal links, each labelled "For <name>". Each of them opens it in Safari, taps **Share → Add to Home Screen**, and the icon keeps their name. The Clicks tab then shows who clicked what. The page footer tells readers that clicks are counted.

## Changing things

| To change | Edit |
| --- | --- |
| Sources | The Sheet's **Sources** tab (master list): `name, link, role, language, tag, status, notes`; each build fills `last_checked, items, error`. Paste a YouTube channel link (youtube.com/@name), an RSS feed or any web page as the link. `status` off keeps a source listed but unread. `config/sources.json` is a copy saved by each build, used only if the Sheet cannot be read. Roles: `detect`, `prefer`, `neutral`, or `official` (linked only for that body's own statement). Kinds: `rss`, `youtube`, or `site` (any web page: its feed if it has one, otherwise its article links, dated by when first seen) |
| Sections and their maximums (India 2, AI & Society 1, World 2), link limit, Hindi cap, video length, schedule times, model | `config/settings.json` (the schedule itself is in `.github/workflows/daily.yml`) |
| What gets picked or excluded | `prompts/editorial.md` |
| Headline voice and starter examples | `prompts/voice.md` |
| Focus topics | `config/focus.json` and `prompts/focus/*.md` |

## One-time setup

### 1. GitHub secrets

In the repository, go to **Settings → Secrets and variables → Actions** and add three secrets:

| Secret | Value |
| --- | --- |
| `ANTHROPIC_API_KEY` | Your Anthropic API key |
| `SHEET_ID` | The long ID in the Sheet's URL, between `/d/` and `/edit` |
| `GOOGLE_SA_KEY` | The entire contents of the service account's JSON key file |
| `YOUTUBE_API_KEY` | A Google Cloud API key restricted to YouTube Data API v3. YouTube channels are read through the API, with the public feed as a fallback. |

### 2. Google Sheet and service account

1. Create a blank Google Sheet, for example "The Daily TL;DR curation". The job creates the Today, Style and Clicks tabs itself.
2. Go to console.cloud.google.com and create a project called `the-daily-tldr`.
3. Under **APIs & Services → Library**, search for **Google Sheets API** and click **Enable**.
4. Under **IAM & Admin → Service Accounts**, click **Create service account** and name it `tldr-bot`. Skip the optional role steps and click **Done**.
5. Open `tldr-bot`, go to **Keys → Add key → Create new key → JSON**. A `.json` file downloads.
6. In the Sheet, click **Share** and add the service account's email address (it ends in `iam.gserviceaccount.com`) as an **Editor**.
7. Save the key file's contents as `GOOGLE_SA_KEY` and the Sheet ID as `SHEET_ID`, both in GitHub (step 1) and in Vercel (step 3). Then delete the downloaded file.

### 3. Vercel

1. Go to **Add New → Project** and import `lbwj-droid/the-daily-tldr`. Set Framework Preset to **Other** and leave the build settings empty.
2. Under **Settings → Environment Variables**, add `SHEET_ID` and `GOOGLE_SA_KEY`, then redeploy.

### 4. First run

Go to **Actions → Daily edition → Run workflow**. After that it runs on its own every morning.

## Checking the sources

**Actions → Check sources → Run workflow** reads every feed and lists which worked on the run's Summary page. It also writes each source's health into the Sources tab. It makes no Claude calls and publishes nothing, so it's free to run after adding a source.

## Local development

```bash
npm install
npm test                    # parser tests plus an offline dry run from made-up fixtures
node test/make-fixtures.mjs && node scripts/build-edition.mjs --dry-run --out /tmp/dry
node scripts/dev-server.mjs --data /tmp/dry   # preview on http://localhost:3000
```

## Cost

Each issue makes three Claude Opus 5.5 calls: pick, rewrite and fact-check. At two issues a week that comes to roughly $3 to $5 a month (estimate). Every run logs its actual token usage and estimated cost in `reports/last-run.json`. GitHub Actions, Vercel Hobby and Google Sheets are free at this scale.

## Issue reminders (push notifications)

Readers can tap **Remind me when a new issue is out** at the foot of the page. On iPhone the button shows only in the Home Screen app (iOS 16.4 or later); Apple allows notifications nowhere else. Each phone that says yes gets one row in the Sheet's **Push** tab (`created, reader, endpoint, p256dh, auth, status, last_sent, error`).

- **Sending:** Vercel Cron calls `/api/cron-push` at 07:31 Dubai on Monday and Friday. It sends only if today's issue is live, and each phone gets each issue once (`last_sent`). A build that finishes after 07:30 sends the reminders itself (workflow step "Send issue reminders").
- **Text:** "The Daily TL;DR / Issue N is out. Tap to read." Tapping opens the reader's own link. No headline, so the lock screen shows nothing political.
- **Stop one phone:** set its `status` to `off`. `gone` means the reader turned notifications off on the phone.
- **Test:** `/api/cron-push?test=lester` sends the latest issue to the editor's own phones only (names in `editorReaders`).
- **Setup:** Vercel environment variables `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (a key pair only this site uses), then redeploy. Without them the button stays hidden.
