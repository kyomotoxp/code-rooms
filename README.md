# Code Rooms

<p align="center">
  <strong>A shared space for four people to code together.</strong>
  <br />
  Create a room, invite your team, and work on Python side by side.
</p>

<p align="center">
  <img alt="Python" src="https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white" />
  <img alt="FastAPI" src="https://img.shields.io/badge/API-FastAPI-009688?logo=fastapi&logoColor=white" />
  <img alt="Database" src="https://img.shields.io/badge/Database-Neon_Postgres-00E599?logo=postgresql&logoColor=111827" />
  <img alt="Hosting" src="https://img.shields.io/badge/Deploy-Vercel-000000?logo=vercel&logoColor=white" />
</p>

<p align="center">
  <a href="https://vsquads.vercel.app">Open Code Rooms</a>
  ·
  <a href="#getting-started">Getting started</a>
  ·
  <a href="#deployment">Deployment</a>
</p>

---

## Overview

Code Rooms is a browser-based collaborative coding workspace. A room can host up to four members, each with their own shared workspace pane. Members can collaborate on Python code and see published run results.

## Features

- **Shared rooms** — create a room and invite others with a link.
- **Room readiness screen** — load room and editor state before entry, with a guide character and rotating tips.
- **Four-member limit** — each room has up to four coder slots.
- **Public and private rooms** — optionally protect a room with a passcode.
- **Invite previews** — shared links include a Code Rooms title, description, and preview image.
- **Collaborative workspace** — view member panes and arrange them in grid, split, or focus layouts.
- **Shared Python editor** — edit code together with conflict detection.
- **Browser-based Python** — run Python using Pyodide inside a sandboxed browser frame.
- **Output sharing** — publish the latest run result to the room.
- **Room controls** — room leaders and admins can manage saving permissions and remove members.
- **Admin dashboard** — review active rooms, member counts, visibility, and expiry; extend room lifespans and kick or ban members. Admin sign-in is limited to username `kyo`, with a bcrypt password hash stored in Neon.
- **Admin room presence** — room members see a character announcement when an admin enters, and the admin's name uses the Minecraft font.
- **Themes** — choose from twelve standard interface themes, plus four palettes available during Chaos Mode.
- **Chaos mode** — room leaders start Mild roulette (60s) or Wild roulette (30s plus join/save/run events); everyone can vote or choose a shared palette, and personal themes return when chaos stops.
- **Abuse protections** — rate limits are stored in PostgreSQL and room creation/joining is protected by Cloudflare Turnstile.

## Tech stack

| Layer | Technology |
| --- | --- |
| Backend API | Python, FastAPI |
| Database | Neon Serverless PostgreSQL |
| Database driver | psycopg 3 |
| Frontend | HTML, CSS, vanilla JavaScript |
| Code editor | CodeMirror 5 |
| In-browser Python | Pyodide |
| CAPTCHA | Cloudflare Turnstile |
| Hosting | Vercel |

## Project structure

```text
code-rooms/
├── public/
│   ├── index.html       # Landing page, room discovery and create/join flow
│   ├── room.html        # Room workspace and shared Python editor
│   ├── admin.html       # Admin sign-in and room management dashboard
│   ├── app.js           # Shared room, lobby, theme and admin UI logic
│   ├── runner.js        # Shared Python editor and run coordination (room page only)
│   ├── sandbox.html     # Isolated browser-side Python runtime
│   ├── admin-arrival.png # Character shown when an admin enters a room
│   ├── chaos-warning.png # Character art shown before Chaos Mode activates
│   ├── chaos-active.png # Character art shown when Chaos Mode activates
│   └── style.css        # Shared application styles and themes
├── tests/
│   ├── test_chaos.py    # Chaos Mode behavior tests
│   ├── test_admin_dashboard.py # Admin dashboard and authentication tests
│   └── test_admin_presence.py # Admin room presence tests
├── main.py              # FastAPI application and API routes
├── runner.py            # Shared code and result API
├── migrate.sql          # Database schema / migration SQL
├── requirements.txt     # Python dependencies
├── vercel.json          # Vercel deployment configuration
├── .env.example         # Environment variable template
├── .gitignore
└── .vercelignore
```

## Getting started

### Requirements

- Python 3.10 or newer
- A PostgreSQL database (the project uses Neon)
- A Cloudflare Turnstile site key and secret key

### 1. Clone the repository

```bash
git clone https://github.com/kyomotoxp/code-rooms.git
cd code-rooms
```

### 2. Create and activate a virtual environment

**Windows PowerShell**

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```

**macOS / Linux**

```bash
python3 -m venv .venv
source .venv/bin/activate
```

### 3. Install dependencies

```bash
python -m pip install -r requirements.txt
```

### 4. Configure environment variables

Copy `.env.example` to `.env` and fill in your own credentials.

Never commit your real `.env` file or share database passwords, admin passwords, or Turnstile secret keys.

### 5. Prepare the database

Create a Neon PostgreSQL database and apply the SQL in `migrate.sql`. For an existing Code Rooms database, back it up and rerun the idempotent migration to add the Chaos Mode columns, vote table, admin credentials, and admin room-presence table. Then create or reset the `kyo` admin password in Neon:

```sql
INSERT INTO admin_credentials (username, password_hash)
VALUES ('kyo', crypt(encode(digest('REPLACE_WITH_A_LONG_RANDOM_PASSWORD', 'sha256'), 'hex'), gen_salt('bf', 12)))
ON CONFLICT (username) DO UPDATE
SET password_hash = EXCLUDED.password_hash, updated_at = now();
```

Replace the placeholder in the SQL editor with your own strong password. Only its bcrypt hash is stored in the database.

> The migration is designed to be safe to rerun. Back up existing data before applying schema updates.

### 6. Start the development server

```bash
python -m uvicorn main:app --reload
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000).

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Neon PostgreSQL connection string. |
| `ADMIN_SESSION_SECRET` | Yes | Random secret used to sign admin session cookies; it is not the admin password. `ADMIN_PASSWORD` is accepted as a legacy fallback for this setting only. |
| `TURNSTILE_SITE_KEY` | Yes | Cloudflare Turnstile public site key. |
| `TURNSTILE_SECRET` | Yes | Cloudflare Turnstile secret key. Keep this private. |
| `SECURE_COOKIES` | No | Set to `1` to force secure cookies outside Vercel. Vercel enables secure cookies automatically. |

## Deployment

The repository is configured for Vercel and uses the Singapore region (`sin1`).

1. Import this GitHub repository into Vercel.
2. Add the environment variables listed above to the Vercel project.
3. Configure your Cloudflare Turnstile widget with the hostname you will use for the site.
4. Deploy the `main` branch.
5. After changing production environment variables, redeploy so the new values are applied.

The database must be provisioned separately in Neon. Keep all credentials in Vercel environment settings, never in source files.

## Important runtime notes

- Python code is executed in the visitor's browser using Pyodide. The FastAPI server stores shared code and published results; it does not execute visitor code.
- Browser-side execution is not a secure server-side sandbox. Do not use this project to run untrusted code with access to sensitive data or privileged resources.
- Each visitor's device supplies the CPU and memory for Python execution.
- Python `input()` is not supported by the current browser runner.
- Shared room updates are synchronized by periodic browser requests; this is not a WebSocket-based system.
- Edit the `loadingMessages` list in `public/app.js` to customize the tips shown while a room loads.
- Run output is a client-published result and should not be treated as independently verified execution evidence.

## Security

- Keep `.env` out of Git.
- Use a strong, unique admin password; it is stored as a bcrypt hash in Neon.
- Keep `ADMIN_SESSION_SECRET` private; it signs admin session cookies.
- Keep the Turnstile secret key and database connection string private.
- Restrict the Turnstile widget to the hostnames used by your deployment.
- Review the runtime notes before exposing the application to untrusted users.

## Contributing

Bug reports and improvements are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

No license has been added yet. Until a license is chosen and included in this repository, the project is not explicitly open source and standard copyright restrictions apply.

---

<p align="center">
  Built with care by <a href="https://github.com/kyomotoxp">Kyomoto</a>.
</p>
