[繁體中文](README.zh-TW.md)

# Tournament System

Tournament System is a web application for running sports tournaments. It provides an Admin Panel, a Control Board, and a Public Page. It supports Swiss, round-robin, and elimination formats, with push notifications disabled by default in the open-source edition.

## Features

The open-source edition provides three web interfaces:

- **Admin Panel** (organizer login required): Create tournaments, manage match days and courts, import or edit teams, configure divisions and stages, run draws and scheduling, confirm advancements, and publish schedules, landing pages, and tournament regulations.
- **Control Board** (organizer login required): View matches by court, call matches, start matches, record and correct scores, handle walkovers and withdrawals, and inspect the operation log.
- **Public Page** (no login required): Browse the tournament overview, regulations, announcements, schedules, scores, standings and advancements, tournament code, and shareable QR code. Team tracking is stored locally in the active browser.

Supported tournament formats:

- **Swiss**: Pairs teams based on completed rounds, with support for byes and next-round scheduling.
- **Round-Robin**: Schedules teams to play each other within groups, with group standings tiebreakers and advancement.
- **Elimination**: Supports single elimination and grouped double elimination, including championship paths, placement paths, and final rankings derived from settings.

Account scope: Each tournament has a single organizer owner account. There is no public self-registration portal and no separate co-organizer or scorer role.

## Screenshots

> The screenshots below use fictional demo data only.

![Admin Panel screenshot (demo data)](screenshots/admin.png)

![Control Board screenshot (demo data)](screenshots/control-board.png)

![Public Page screenshot (demo data)](screenshots/public.png)

## Local Setup

The local Supabase stack is for development and trial use only. Its default keys and passwords are publicly known and must never be used in a cloud deployment. Use a disposable development project and bind all exposed Supabase ports strictly to `127.0.0.1`.

1. **Prerequisites and dependencies**: Install Node.js 24, npm, and Docker (Colima on macOS). The commands below use `npx supabase@2.111.0` to run the pinned CLI version without a separate installation. From the repository root, run:
   ```sh
   npm ci
   cp .env.example .env.local
   ```
   Supabase uses the `supabase/config.toml` included in this repository.

2. **Port configuration**: Use the default ports in `supabase/config.toml`, including `54321` for the API and `54322` for PostgreSQL. Bind all exposed Supabase ports to `127.0.0.1` using the Docker network in the next step.

3. **Start local Supabase and verify `127.0.0.1` binding**: On Colima, pre-create the Docker bridge network matching `project_id` and inspect its binding option before starting. If a network with the same name already exists with different options, stop before proceeding. After starting, verify both Docker port mappings and host listening addresses; if any exposed port binds to a wildcard address (`0.0.0.0` or `::`), stop the stack immediately. If Docker Desktop cannot restrict bindings with the same steps, configure a firewall to block inbound external connections first.
   ```sh
   docker network create --driver bridge \
     --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 \
     supabase_network_tournament-management
   docker network inspect supabase_network_tournament-management \
     --format '{{index .Options "com.docker.network.bridge.host_binding_ipv4"}}'
   # The previous command should output 127.0.0.1
   npx supabase@2.111.0 start
   docker ps --filter network=supabase_network_tournament-management --format '{{.Names}} {{.Ports}}'
   lsof -nP -iTCP -sTCP:LISTEN | grep -E ':5432[1-9][[:space:]]'
   ```
   Check each port published by `docker ps`. For ports in the range 54321–54329, the `NAME` column in `lsof` must show `127.0.0.1`. Addresses such as `*`, `0.0.0.0`, and `[::]` are unsafe. On Colima, the listener may appear as `ssh` or a Lima process. If nothing appears, check that the stack is running and the ports are correct.

   References: [Docker bridge host binding](https://docs.docker.com/engine/network/drivers/bridge/#default-host-binding-address) · [Supabase CLI local development](https://supabase.com/docs/guides/local-development/cli/getting-started)

4. **Configure `.env.local`**: The local stack initializes from `supabase/migrations/`. Copy the local API origin and public anon key from the Supabase CLI output into `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in `.env.local`, and set:
   ```sh
   NEXT_PUBLIC_SITE_ORIGIN=http://127.0.0.1:3000
   ```
   Never use local keys in a cloud environment.

5. **Create an organizer account and start the dev server**: Follow [Create an Organizer Account](#create-an-organizer-account) below, then run:
   ```sh
   NODE_OPTIONS=--max-old-space-size=2048 npm run dev -- --hostname 127.0.0.1
   ```
   Open `http://127.0.0.1:3000` and sign in. When finished, stop the local stack with:
   ```sh
   npx supabase@2.111.0 stop
   ```

## Your First Tournament

1. Quick setup offers only two templates, both with group play (round robin or double elimination) followed by single-elimination finals.
   For Swiss, single round robin, or single elimination, choose **賽制之後再選** (choose the format later) and finish creating the tournament.
2. Import teams using **貼上名單** (paste roster). The first column is **單位** (organization) and the second is the team name. For names only, start each line with a comma, e.g. `,Red Team`.
3. Open **賽制** and select **瑞士制** (Swiss), **單一循環** (single round robin), or **單敗淘汰** (single elimination).
4. Draw the teams, generate the schedule, then publish it.
5. On the control board (**主控板**), select **叫場** to call teams to the court, start the match, and record the score.
   With few courts and back-to-back matches, a rest reminder (**休息提醒**) may appear. Check that the teams are ready, tick **我已確認以上情況，仍要叫場**, then select **叫場** again.
6. For Swiss, draw and schedule each subsequent round after the previous one ends. After all matches, confirm the standings and check the results on the public page.

## Cloud Deployment

1. **Create a Supabase project and disable signups**: In the Supabase dashboard under Authentication general settings, disable **Allow new users to sign up** and **Allow anonymous sign-ins**. Keep the Email provider enabled and set the minimum password length to at least `12`. Manage Auth settings in the cloud dashboard. **Do not run `supabase config push`**, as it can overwrite cloud settings with local configuration. Reference: [Supabase Auth General Configuration](https://supabase.com/docs/guides/auth/general-configuration)

2. **Push database migrations**: Log in to the Supabase CLI from the repository root, link your project, verify you are connected to the intended project, and push `supabase/migrations/`:
   ```sh
   npx supabase@2.111.0 login
   npx supabase@2.111.0 link --project-ref "<your-project-ref>"
   npx supabase@2.111.0 db push
   ```
   Set the Site URL for your web application in Supabase Authentication settings.

3. **Deploy to Vercel**: Create a Next.js project on Vercel from this repository and configure `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and your production origin `NEXT_PUBLIC_SITE_ORIGIN` (using HTTPS). Rebuild after changing any public environment variables. You can add `regions` to `vercel.json` to run Vercel Functions in a region near your Supabase project.

   The included cron runs daily at `0 19 * * *` (19:00 UTC). It uses `CRON_SECRET` to call `/api/internal/intro-asset-cleanup`, which queues expired, unreferenced tournament intro images for deletion and processes queued deletions in Supabase Storage. You can change the schedule in `vercel.json`. If you do not use image uploads, you can remove the cron entry. Any previously uploaded images still awaiting cleanup will need another cleanup run.

4. **Create the organizer account**: Run the organizer creation script from your local machine targeting your cloud project, then verify you can sign in on the deployed site.

5. **Verify signup is rejected**: In Bash or Zsh with `jq` installed, replace the example origin, **public anon key**, and email with your project's values and a dedicated, unused test address. Enter a policy-compliant test password at the prompt. The command succeeds only if the API returns `signup_disabled`. Also confirm in the dashboard that no user was created. If the request fails due to an invalid key or malformed input, fix it and run the check again.

   ```bash
   (
     set -o pipefail
     unset signup_password
     printf 'Test password: ' >&2
     read -rs signup_password || exit 1
     printf '\n' >&2
     signup_result=0
     printf '%s' "$signup_password" \
       | jq -Rs --arg email 'signup-check@example.invalid' '{email:$email,password:.}' \
       | curl --silent --show-error --request POST \
           --header 'apikey: <public-anon-key>' \
           --header 'Content-Type: application/json' \
           --data-binary @- \
           'https://example.com/auth/v1/signup' \
       | jq -e '.error_code == "signup_disabled"' || signup_result=$?
     unset signup_password
     exit "$signup_result"
   )
   ```

   You can also check `GET /auth/v1/settings`. Replace the example origin and anon key with your project's values. The check prints `true` and exits successfully only when signup and anonymous sign-in are both disabled.

   ```sh
   curl --fail --silent --show-error --request GET \
     --header 'apikey: <public-anon-key>' \
     'https://example.com/auth/v1/settings' \
     | jq -e '.disable_signup == true and .external.anonymous_users == false'
   ```

## Create an Organizer Account

Run the script in an interactive terminal so you can enter the password when prompted.

The script reads `process.env`. It does not load `.env.organizer` or `.env.local` automatically. Provide the legacy `service_role` key only in the shell on the machine running the script, never in the website environment (`.env.local` or Vercel) or any `NEXT_PUBLIC_` variable. Verify that the URL and both keys belong to the intended local or cloud project.

One option is to create a local `.env.organizer` file with restricted permissions and set all three variables there:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://example.com
NEXT_PUBLIC_SUPABASE_ANON_KEY=<public-anon-key>
SUPABASE_SERVICE_ROLE_KEY=<legacy-service-role-key>
```

Pass that file explicitly to Node.js:

```sh
node --env-file=.env.organizer scripts/create-organizer.mjs \
  --email organizer@example.invalid
```

Alternatively, set the same variables in your current Bash or Zsh shell. Paste the service role key at the hidden prompt:

```sh
export NEXT_PUBLIC_SUPABASE_URL='https://example.com'
export NEXT_PUBLIC_SUPABASE_ANON_KEY='<public-anon-key>'
printf 'Legacy service role key: ' >&2
read -rs SUPABASE_SERVICE_ROLE_KEY
printf '\n' >&2
export SUPABASE_SERVICE_ROLE_KEY
node scripts/create-organizer.mjs --email organizer@example.invalid
unset SUPABASE_SERVICE_ROLE_KEY
```

Replace `organizer@example.invalid` with the organizer email address. After the script confirms both Auth settings are disabled, the terminal prompts for a password (minimum 12 characters) without echoing input. Do not pass passwords in commands or environment files. The script reads Auth settings with the public anon key and calls the admin API with the service role key to create the account with the email pre-confirmed.

## Environment Variables, Optional Image Uploads, and Demo Data

### Environment Variables

- Variables prefixed with `NEXT_PUBLIC_` are bundled into browser code.
- Required: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
- Recommended: `NEXT_PUBLIC_SITE_ORIGIN` so share links and QR codes use the correct canonical origin.
- Optional settings (legacy site, separately deployed participant app, public contact info, attribution, and custom logo) are listed in `.env.example`.
- Next.js derives `NEXT_PUBLIC_APP_VERSION` and `NEXT_PUBLIC_DEPLOY_ENV` from the package version and deployment environment.
- `ENABLE_STYLE_CHECK` controls the style check page in development.
- Keep `PUSH_GATEWAY_SECRET` empty in the open-source edition.

### Optional Image Uploads

Image uploads are optional and allow organizers to edit the landing page hero image and the promotions/events section.

- Deploy the `intro-assets` Edge Function to your linked Supabase project. The function performs its own authorization (`verify_jwt=false` in `supabase/config.toml`).
- Generate two separate, long secrets for upload and cleanup: `INTRO_ASSET_GATEWAY_SECRET` and `INTRO_ASSET_CLEANUP_SECRET`. Set each secret to the same value in both the server-side environment of the web app and Supabase Function secrets (for local functions, place secrets in `supabase/functions/.env`).
- Generate a third, independent `CRON_SECRET` for scheduled cleanup and set it only in the server-side environment of the web app.
- You can generate each secret separately with:
  ```sh
  openssl rand -hex 32
  ```
- For cloud deployment, put the two `INTRO_ASSET_*` secrets in a private `.env.intro-assets` file. From the repository root, after linking your project, run:
  ```sh
  npx supabase@2.111.0 secrets set --env-file .env.intro-assets
  npx supabase@2.111.0 functions deploy intro-assets --no-verify-jwt
  ```
- Supabase automatically provides its internal service key to Edge Functions; do not copy the key from the organizer script into function secrets.
- Reference: [Supabase Function Secrets](https://supabase.com/docs/guides/functions/secrets)

### Optional Demo Data

`scripts/demo/seed-test-all.ts` generates SQL only and does not connect to a database. It requires an existing local organizer account matching the email you pass. `tsx` is fetched via npm separately from the application dependencies. Run the following from the repository root (connect the second command only to a verified disposable local database):

```sh
npx --yes --package=tsx@4.21.0 -- tsx scripts/demo/seed-test-all.ts \
  --out tmp/demo --owner-email organizer@example.invalid
psql -v ON_ERROR_STOP=1 '<local database connection string shown by Supabase CLI>' -f tmp/demo/test-all.sql
```

## License and Security

- Licensed under the [MIT License](LICENSE). Third-party licenses are listed in `NOTICE`.
- To report security vulnerabilities, use GitHub Private vulnerability reporting as described in [SECURITY.md](SECURITY.md).

## Maintenance

This public repository is synced by the maintainer from a private source repository. Pull requests are not merged directly in this public repository; see [CONTRIBUTING.md](CONTRIBUTING.md) for details.

Designed and built by 5071
