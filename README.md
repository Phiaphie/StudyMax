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
| `/merge` | Join 2 to 8 files into one PDF. PDFs, pictures and Word/PowerPoint files can be mixed. |
| `/convert` | Turn a file into a PDF, or into pictures (PNG, JPG or WebP). |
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
5. Share two PDFs, then try `/merge file1:… file2:…`, or `/convert to:PNG` and attach a PDF.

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
3. For Word/PowerPoint conversions, also add a variable `RAILPACK_DEPLOY_APT_PACKAGES` with the value `libreoffice-nogui`, so Railway installs LibreOffice. (Skip this if you don't need them; it makes the bot take longer to start up.)
4. Add a **Volume** mounted at `/app/data` and set `DATABASE_PATH=/app/data/studymax.db`, so your folders and file list survive restarts.
5. Add that address to the R2 CORS `AllowedOrigins`.
6. Run `npm run register` once more from your computer without `DISCORD_DEV_GUILD_ID` set, so the commands work in every server (they can take a few minutes to appear).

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
| `TOOLS_MAX_MB` | Most data `/merge` and `/convert` handle at once | `50` |
| `TOOLS_PER_USER_PER_HOUR` | Times each person can use `/merge` or `/convert` per hour | `20` |
| `LIBREOFFICE_PATH` | Where LibreOffice's `soffice` is, if it isn't found by itself | empty |
| `DATABASE_PATH` | Where the database file is saved | `./data/studymax.db` |

## How the code is organized

```
src/
  index.js              starts everything
  config.js             reads .env
  bot.js                connects to Discord, routes slash commands
  commands.js           every slash command and the download card
  server.js             the upload page API and download links
  storage.js            talks to Cloudflare R2
  db.js                 the database (SQLite, built into Node)
  cleanup.js            hourly job that deletes expired files
  convert.js            /merge and /convert: joins PDFs, converts pictures and Office files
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

Tip: set a reports channel in each server with `/settings reports-channel` so moderators see `/report` messages.

## Running the tests

```bash
npm test
```

The tests use a fake storage bucket, so they don't need Discord or R2 accounts.
