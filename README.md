# StudyMax

A Discord bot that lets students share files that are too big for Discord (lecture recordings, zipped projects, design files) and keeps them organized by class.

**How it works:** someone types `/upload` and gets a private link. They pick a file on that page, it goes straight to cloud storage (Cloudflare R2), and the bot posts a download card in the channel. Files can be put in class folders like "BIO 101" and found again later with `/files`.

The file never passes through Discord or the bot itself, so Discord's upload limit doesn't apply.

## Commands

| Command | What it does |
| --- | --- |
| `/upload` | Get a one-time upload link. Add `folder:` to file it under a class. |
| `/folder create` / `list` / `delete` | Make, see and remove class or project folders. Deleting a folder keeps its files. |
| `/files` | Find files by name, folder or uploader. |
| `/delete` | Delete a file you shared. Admins can delete any file. |
| `/report` | Flag a file that breaks the rules. Goes to the reports channel. |
| `/settings` | Admins only: who can upload, where reports go, storage used. |
| `/summarize` | Key points and important terms from a shared PDF or text file. |
| `/practice-test` | A multiple-choice practice test from a file, with a hidden answer key and a printable copy. |
| `/quiz` | Quiz yourself one question at a time with answer buttons, and get a score at the end. |
| `/help` | Short guide for students. |

Free-plan limits (you can change them in `.env`): 100 MB per file, files deleted after 7 days, 2 GB per server, 10 upload links per person per hour. Risky file types such as `.exe` are blocked.

---

## Set it up (about 30 minutes)

You need:

- A computer with **Node.js 22.13 or newer**. Download the "LTS" version from [nodejs.org](https://nodejs.org). Check it with `node --version` in a terminal.
- A **Discord** account and a test server where you're an admin. (Make one with the **+** button in Discord.)
- A **Cloudflare** account (free). R2 asks for a card on file, but the free tier covers 10 GB of storage each month and downloads are always free.

### Step 1: Get the code

```bash
git clone https://github.com/Phiaphie/StudyMax.git
cd StudyMax
npm install
```

Then make your settings file by copying the example:

```bash
cp .env.example .env
```

(On Windows Command Prompt use `copy .env.example .env`.) Open `.env` in a text editor. You'll fill it in over the next steps.

> ⚠️ `.env` holds your passwords. Never share it, screenshot it or commit it. It's already in `.gitignore`.

### Step 2: Create the Discord bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**. Name it StudyMax (or anything you like).
2. On **General Information**, copy the **Application ID** into `.env` as `DISCORD_CLIENT_ID`.
3. Open the **Bot** tab and click **Reset Token**. Copy the token into `.env` as `DISCORD_TOKEN`. (Discord only shows it once. If you lose it, reset it again.)
   - StudyMax doesn't need any "Privileged Gateway Intents", so leave those off.
4. Open the **Installation** tab:
   - Under **Installation Contexts**, keep **Guild Install** checked.
   - Under **Default Install Settings → Guild Install**, add the scopes `applications.commands` and `bot`, and the permissions **View Channels**, **Send Messages** and **Embed Links**.
   - Click **Save Changes**, copy the **Install Link**, open it in your browser and add the bot to your test server.
5. Optional but handy: get your test server's ID so commands show up instantly while you develop. In Discord, go to **User Settings → Advanced** and turn on **Developer Mode**. Then right-click your server's icon → **Copy Server ID**, and paste it into `.env` as `DISCORD_DEV_GUILD_ID`.

### Step 3: Create the storage bucket (Cloudflare R2)

1. Log in to the [Cloudflare dashboard](https://dash.cloudflare.com) and open **R2 Object Storage** in the sidebar. Turn on R2 if asked.
2. Click **Create bucket**, name it `studymax-files`, and keep the default settings. Put the name in `.env` as `R2_BUCKET`.
3. Copy your **Account ID** (shown on the R2 overview page) into `.env` as `R2_ACCOUNT_ID`.
4. Make an API key: on the R2 overview page click **Manage API tokens** (or **API → Manage API tokens**) → **Create API token** (an "Account API token" is fine).
   - Permission: **Object Read & Write**.
   - Specify bucket: choose `studymax-files` only.
   - Create it, then copy the **Access Key ID** and **Secret Access Key** into `.env` as `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. The secret is only shown once.
5. Allow browsers to upload to the bucket. Open the bucket → **Settings** → **CORS Policy** → **Add CORS policy**, and paste:

   ```json
   [
     {
       "AllowedOrigins": ["http://localhost:3000"],
       "AllowedMethods": ["PUT"],
       "AllowedHeaders": ["Content-Type"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   When you put the bot online later (Step 6), add your public address to `AllowedOrigins` too, for example `"https://studymax.up.railway.app"`. If uploads fail with "The upload was blocked", this setting is almost always why.

Keep the bucket **private** (don't turn on public access). StudyMax makes short-lived download links itself.

### Step 3b (optional): Turn on the study tools, for free

`/summarize`, `/practice-test` and `/quiz` use an AI to read the file. StudyMax uses **Google's Gemini API free plan**, which needs **no credit card**. Without a card or billing account, Google has nothing to charge: when the free allowance runs out, Gemini just says "too many requests" and StudyMax tells people to try again later.

1. Go to [Google AI Studio](https://aistudio.google.com/apikey) and sign in with a Google account.
2. Click **Create API key**. If it asks, let it create a new project.
3. Copy the key and put it in `.env`:
   ```
   AI_PROVIDER=gemini
   AI_API_KEY=paste-your-key-here
   ```

To stay free forever: **don't** click "Set up billing" or "Upgrade" in AI Studio for this project. That's the only way charges could start.

Good to know:

- **Free limits.** Google doesn't publish fixed numbers any more; you can see yours in AI Studio under **Usage / Rate limits**. They reset every day at midnight Pacific time.
- **Your data.** On the free plan, Google may use what's sent to Gemini (the file text and the AI's answers) to improve its products, and people at Google may read it. So the study tools are best for class notes and slides, not private or personal documents. Tell your users this in your privacy policy.
- **Backup option: Groq.** Also free with no card. Make a key at [console.groq.com/keys](https://console.groq.com/keys) and set `AI_PROVIDER=groq`. Its free plan only takes small amounts of text per minute, so StudyMax only reads about the first 18,000 characters (roughly 6 to 8 pages) of each file.

To protect the free allowance, StudyMax limits each person to **5 new study requests a day** and the whole bot to **100 a day** (change these in `.env`). A file that's already been summarized or quizzed is saved, so asking again doesn't count. Each `/quiz` and `/practice-test` picks a fresh mix from 15 saved questions.

Study tools work with **PDFs** (that have real text, not scanned pictures) and **text files** like `.txt` or `.md`, up to 20 MB. Other files get a polite "not supported yet".

If you skip this step, everything else works and the study commands just say they aren't set up.

### Step 4: Run it on your computer

```bash
npm run register   # tells Discord about the slash commands (run again whenever you change them)
npm start          # starts the bot and the upload page
```

You should see:

```
Upload website running on port 3000 (public address: http://localhost:3000)
Logged in to Discord as StudyMax#1234, in 1 server(s).
```

Leave that terminal open; closing it stops the bot.

### Step 5: Try it

In your test server:

1. `/folder create name:BIO 101`
2. `/upload folder:BIO 101`, then open the link the bot gives you and upload a file.
3. A download card appears in the channel. Click the link to download.
4. `/files` lists it; `/delete` removes it.

While `PUBLIC_URL` is `http://localhost:3000`, the links only work on **your** computer, and they appear as plain text instead of buttons (Discord only allows buttons for `https` links). That's expected. To let friends test, see the next step.

### Step 6: Put it online so others can use it

Other people need to reach your upload page over the internet, at an `https` address.

**Quick test with friends (free, temporary):** install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) and run, in a second terminal:

```bash
cloudflared tunnel --url http://localhost:3000
```

It prints an address like `https://something-random.trycloudflare.com`. Put that in `.env` as `PUBLIC_URL`, add it to the R2 CORS `AllowedOrigins`, and restart with `npm start`. The address changes every time you run the tunnel, and it only works while your computer is on.

**Always online (about $5 a month):** host it on [Railway](https://railway.com) (or Fly.io, or a small VPS):

1. Create a project from your GitHub repo.
2. In **Variables**, add every line from your `.env` (Railway doesn't read the file). Set `PUBLIC_URL` to the address Railway gives you under **Settings → Networking → Generate Domain**.
3. Add a **Volume** mounted at `/app/data` and set `DATABASE_PATH=/app/data/studymax.db`, so your folders and file list survive restarts.
4. Add that address to the R2 CORS `AllowedOrigins`.
5. Run `npm run register` once more from your computer without `DISCORD_DEV_GUILD_ID` set, so the commands work in every server (they can take a few minutes to appear).

---

## Settings (`.env`)

| Setting | What it is | Default |
| --- | --- | --- |
| `DISCORD_TOKEN` | Bot token from the Bot tab | required |
| `DISCORD_CLIENT_ID` | Application ID | required |
| `DISCORD_DEV_GUILD_ID` | Your test server's ID, for instant command updates | empty |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | From Cloudflare R2 | required |
| `R2_BUCKET` | Bucket name | `studymax-files` |
| `PUBLIC_URL` | Address people use to reach the upload page | `http://localhost:3000` |
| `PORT` | Port for the upload page | `3000` |
| `MAX_FILE_MB` | Biggest file allowed | `100` |
| `SERVER_QUOTA_MB` | Total storage per Discord server | `2048` |
| `FILE_RETENTION_DAYS` | Days before files are deleted | `7` |
| `UPLOADS_PER_USER_PER_HOUR` | Upload links per person per hour | `10` |
| `BLOCKED_EXTENSIONS` | File types that are refused | `exe,scr,bat,…` |
| `DATABASE_PATH` | Where the database file is saved | `./data/studymax.db` |
| `AI_PROVIDER` | `gemini`, `groq`, or `none` to turn study tools off | `gemini` |
| `AI_API_KEY` | Your free Gemini (or Groq) key. Empty turns the study tools off. | empty |
| `AI_MODEL` | Which AI model to use | `gemini-3.5-flash-lite` / `llama-3.3-70b-versatile` |
| `AI_REQUESTS_PER_USER_PER_DAY` | New study requests per person per day | `5` |
| `AI_REQUESTS_PER_DAY` | New study requests for the whole bot per day | `100` |
| `AI_MAX_FILE_MB` | Biggest file the study tools will read | `20` |

## How the code is organized

```
src/
  index.js              starts everything
  config.js             reads .env
  bot.js                connects to Discord, routes slash commands
  commands.js           every slash command and the download card
  study-commands.js     /summarize, /practice-test, /quiz and the quiz buttons
  study.js              reads PDFs and text files, writes the AI instructions
  ai.js                 talks to the AI (Gemini or Groq)
  server.js             the upload page API and download links
  storage.js            talks to Cloudflare R2
  db.js                 the database (SQLite, built into Node)
  cleanup.js            hourly job that deletes expired files
  register-commands.js  `npm run register`
public/upload.html      the upload page people see
test/                   automated tests (`npm test`)
```

The plan suggested Postgres for the database. This first version uses SQLite instead, because it's a single file with nothing to set up. It's plenty for many servers; switching to Postgres is a contained change in `src/db.js` when you need it.

## Before a public launch

These are in the plan but not built yet:

- **Terms of Service and Privacy Policy.** Discord expects them for public bots; add the links in the Developer Portal under General Information.
- **Malware scanning** (for example ClamAV). Right now only risky file types are blocked, and a zipped `.exe` would still get through.
- **Paid plans** (Stripe or Ko-fi) for bigger files and longer storage.
- A takedown form on a website, in addition to `/report`.
- The privacy policy should say that study tools send file text to Google (or Groq), and that on the free plan it may be used to improve their AI.

Tip: set a reports channel in each server with `/settings reports-channel` so moderators see `/report` messages.

## Running the tests

```bash
npm test
```

The tests use a fake storage bucket and a fake AI, so they don't need Discord, R2 or AI accounts.
