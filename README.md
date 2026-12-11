# StudyMax

A Discord bot that lets students share files that are too big for Discord (lecture recordings, zipped projects, design files) and keeps them organized by class.

**How it works:** someone types `/upload` and gets a private link. They pick a file on that page, it goes straight to cloud storage (Backblaze B2), and the bot posts a download card in the channel. Files can be put in class folders like "BIO 101" and found again later with `/files`.

The file never passes through Discord or the bot itself, so Discord's upload limit doesn't apply.

**Files are kept until someone deletes them.** Nothing expires on its own. The person who shared a file can remove it with `/delete`, and server admins can remove any file.

## Commands

| Command | What it does |
| --- | --- |
| `/upload` | Get a one-time upload link. Add `folder:` to file it under a class. |
| `/folder create` / `list` / `delete` | Make, see and remove class or project folders. Deleting a folder keeps its files. |
| `/files` | Find files by name, folder or uploader. |
| `/delete` | Delete a file you shared. Admins can delete any file. |
| `/report` | Flag a file that breaks the rules. Goes to the reports channel. |
| `/settings` | Admins only: who can upload, where reports go, storage used. |
| `/merge` | Join 2 to 8 files into one PDF. PDFs, pictures and Word/PowerPoint files can be mixed. |
| `/convert` | Turn a file into a PDF, or into pictures (PNG, JPG or WebP). |
| `/summarize` | Key points and important terms from a shared PDF or text file. |
| `/practice-test` | A multiple-choice practice test from a file, with a hidden answer key and a printable copy. |
| `/quiz` | Quiz yourself one question at a time with answer buttons, and get a score at the end. |
| `/help` | Short guide for students. |

### Merging and converting files

`/merge` and `/convert` work on files already shared in the server (pick them from the list as you type) or files you attach straight from your device. The result is saved as a new file and gets a normal download card in the channel, in the same folder as the first file (or the one you pick with `folder:`).

| From | To | Notes |
| --- | --- | --- |
| PDF + PDF (+ more) | one PDF | `/merge file1:… file2:…`, in the order you pick them |
| Pictures (JPG, PNG, WebP, GIF…) | PDF | one picture per page. `/merge` several photos to make one PDF |
| Word, PowerPoint, Excel (`.docx`, `.pptx`, `.xlsx` and older `.doc`/`.ppt`/`.xls`, plus `.odt`, `.rtf`, `.txt`) | PDF | needs LibreOffice, see Step 1 |
| PDF | PNG, JPG or WebP | one picture per page. More than one page comes as a `.zip` |
| Pictures | PNG, JPG or WebP | |

Not supported: PDF back to Word (free tools do this badly), password-protected files, and iPhone `.heic` photos (set the camera to "Most Compatible" to get JPGs). Up to 50 MB of files at a time and 50 pages when turning a PDF into pictures.

Everything runs on your own computer or server with free, open-source tools, so there's nothing to pay for and files aren't sent to any other website.

Free-plan limits (you can change them in `.env`): 100 MB per file, 2 GB per server, 9 GB in total across all servers, 10 upload links per person per hour. Risky file types such as `.exe` are blocked.

When storage is full, StudyMax refuses new uploads and tells people to free up space with `/delete`. It never deletes anyone's files to make room.

---

## Set it up (about 30 minutes)

You need:

- A computer with **Node.js 22.13 or newer**. Download the "LTS" version from [nodejs.org](https://nodejs.org). Check it with `node --version` in a terminal.
- A **Discord** account and a test server where you're an admin. (Make one with the **+** button in Discord.)
- A **Backblaze** account (free, **no credit card needed**). The free tier gives you 10 GB of storage. With no card on file, Backblaze has no way to charge you: if a free limit is reached, it blocks the action instead of billing you.

### Step 1: Get the code

```bash
git clone https://github.com/Phiaphie/StudyMax.git
cd StudyMax
npm install
```

**Optional, for Word/PowerPoint to PDF:** install [LibreOffice](https://www.libreoffice.org/download/download-libreoffice/) (free). That's all; StudyMax finds it by itself. Without it, everything else still works and `/convert` just says Word files aren't available. (On a Mac or Windows, if StudyMax doesn't find it, add `LIBREOFFICE_PATH=` to `.env` with the full path to `soffice`, for example `LIBREOFFICE_PATH=/Applications/LibreOffice.app/Contents/MacOS/soffice`.)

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

### Step 3: Create the storage bucket (Backblaze B2)

**3a. Sign up**

1. Go to [backblaze.com](https://www.backblaze.com) and sign up for **B2 Cloud Storage** (not "Computer Backup"). You only need an email and a password. Don't add a payment method.
2. Verify your email if asked.

**3b. Make a bucket** (a bucket is like one big folder in the cloud)

1. In the left menu, under **B2 Cloud Storage**, click **Buckets**, then **Create a Bucket**.
2. **Bucket Unique Name:** bucket names are shared by everyone on Backblaze, so pick something like `studymax-files-yourname`. Put it in `.env` as `S3_BUCKET`.
3. **Files in Bucket are:** choose **Private**. (StudyMax makes its own short-lived download links, so nobody can open files without one.)
4. Leave the other options as they are and click **Create a Bucket**.
5. Your new bucket shows an **Endpoint** like `s3.us-west-004.backblazeb2.com`. Copy it into `.env` as `S3_ENDPOINT`.

**3c. Make a key for StudyMax** (this is the "password" the bot uses)

1. In the left menu, click **Application Keys**, then **Add a New Application Key**.
2. **Name of Key:** `studymax`.
3. **Allow access to Bucket(s):** choose your bucket only.
4. **Type of Access:** **Read and Write**.
5. Leave the rest empty and click **Create New Key**.
6. Copy **keyID** into `.env` as `S3_ACCESS_KEY_ID`, and **applicationKey** as `S3_SECRET_ACCESS_KEY`. ⚠️ The applicationKey is shown **only once**. If you lose it, delete the key and make a new one.

**3d. Let browsers upload to the bucket** (one time only)

Backblaze blocks uploads from web pages unless the bucket allows them (this is called a CORS rule), and its website can't set an upload rule. StudyMax has a small script that does it for you.

1. On the **Application Keys** page, click **Generate New Master Application Key** and confirm. Keep that page open: it shows a **keyID** and an **applicationKey**.
2. In your terminal, inside the StudyMax folder, run:

   ```bash
   npm run setup-storage
   ```

3. Paste the master **keyID** and **applicationKey** when it asks. You should see `✅ Done!`.

The master key is only used for that one request and isn't saved anywhere. Don't put it in `.env`. If uploads ever fail with "The upload was blocked", run `npm run setup-storage` again.

**Avoiding surprises:** as long as you never add a payment method, Backblaze can't bill you. If you want an extra safety net anyway, open **Caps & Alerts** in the left menu, where you can set daily spending caps to **$0** and turn on email alerts. StudyMax also stops accepting uploads at 9 GB (`TOTAL_STORAGE_MB` in `.env`), so it stays under the 10 GB free storage.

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
4. `/files` lists it; `/delete` removes it. Files stay until someone deletes them.
5. Share two PDFs, then try `/merge file1:… file2:…`, or `/convert to:PNG` and attach a PDF.

While `PUBLIC_URL` is `http://localhost:3000`, the links only work on **your** computer, and they appear as plain text instead of buttons (Discord only allows buttons for `https` links). That's expected. To let friends test, see the next step.

### Step 6: Put it online so others can use it

Other people need to reach your upload page over the internet, at an `https` address.

**Quick test with friends (free, temporary):** install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) and run, in a second terminal:

```bash
cloudflared tunnel --url http://localhost:3000
```

It prints an address like `https://something-random.trycloudflare.com`. Put that in `.env` as `PUBLIC_URL` and restart with `npm start`. (No storage change is needed: the upload rule from Step 3d works for any address.) The address changes every time you run the tunnel, and it only works while your computer is on.

**Always online (about $5 a month):** host it on [Railway](https://railway.com) (or Fly.io, or a small VPS):

1. Create a project from your GitHub repo.
2. In **Variables**, add every line from your `.env` (Railway doesn't read the file). Set `PUBLIC_URL` to the address Railway gives you under **Settings → Networking → Generate Domain**.
3. For Word/PowerPoint conversions, also add a variable `RAILPACK_DEPLOY_APT_PACKAGES` with the value `libreoffice-nogui`, so Railway installs LibreOffice. (Skip this if you don't need them; it makes the bot take longer to start up.)
4. Add a **Volume** mounted at `/app/data` and set `DATABASE_PATH=/app/data/studymax.db`, so your folders and file list survive restarts.
5. Run `npm run register` once more from your computer without `DISCORD_DEV_GUILD_ID` set, so the commands work in every server (they can take a few minutes to appear).

---

## Settings (`.env`)

| Setting | What it is | Default |
| --- | --- | --- |
| `DISCORD_TOKEN` | Bot token from the Bot tab | required |
| `DISCORD_CLIENT_ID` | Application ID | required |
| `DISCORD_DEV_GUILD_ID` | Your test server's ID, for instant command updates | empty |
| `S3_ENDPOINT` | Your bucket's Endpoint, from the Backblaze Buckets page | required |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | keyID and applicationKey of the StudyMax key | required |
| `S3_BUCKET` | Bucket name | required |
| `S3_REGION` | Only for non-Backblaze storage; worked out automatically for B2 | from endpoint |
| `PUBLIC_URL` | Address people use to reach the upload page | `http://localhost:3000` |
| `PORT` | Port for the upload page | `3000` |
| `MAX_FILE_MB` | Biggest file allowed | `100` |
| `SERVER_QUOTA_MB` | Total storage per Discord server | `2048` |
| `TOTAL_STORAGE_MB` | Total storage for all servers together; uploads stop when it's full | `9000` |
| `UPLOADS_PER_USER_PER_HOUR` | Upload links per person per hour | `10` |
| `BLOCKED_EXTENSIONS` | File types that are refused | `exe,scr,bat,…` |
| `TOOLS_MAX_MB` | Most data `/merge` and `/convert` handle at once | `50` |
| `TOOLS_PER_USER_PER_HOUR` | Times each person can use `/merge` or `/convert` per hour | `20` |
| `LIBREOFFICE_PATH` | Where LibreOffice's `soffice` is, if it isn't found by itself | empty |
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
  storage.js            talks to the storage bucket (Backblaze B2, or any S3-compatible storage)
  db.js                 the database (SQLite, built into Node)
  cleanup.js            hourly job that clears unused upload links (never shared files)
  convert.js            /merge and /convert: joins PDFs, converts pictures and Office files
  register-commands.js  `npm run register`
  setup-storage.js      `npm run setup-storage`: lets browsers upload to your B2 bucket
public/upload.html      the upload page people see
test/                   automated tests (`npm test`)
```

The plan suggested Postgres for the database. This first version uses SQLite instead, because it's a single file with nothing to set up. It's plenty for many servers; switching to Postgres is a contained change in `src/db.js` when you need it.

## Before a public launch

These are in the plan but not built yet:

- **Terms of Service and Privacy Policy.** Discord expects them for public bots; add the links in the Developer Portal under General Information.
- **Malware scanning** (for example ClamAV). Right now only risky file types are blocked, and a zipped `.exe` would still get through.
- **Paid plans** (Stripe or Ko-fi) for bigger files and more storage.
- A takedown form on a website, in addition to `/report`.
- The privacy policy should say that study tools send file text to Google (or Groq), and that on the free plan it may be used to improve their AI.

Tip: set a reports channel in each server with `/settings reports-channel` so moderators see `/report` messages.

## Running the tests

```bash
npm test
```

The tests use a fake storage bucket and a fake AI, so they don't need Discord, Backblaze or AI accounts.
