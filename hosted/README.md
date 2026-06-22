# Construct — Hosted Mode (code-server / Docker)

Hosted mode runs the Construct VS Code extension inside a [code-server](https://github.com/coder/code-server) Docker container, accessible from any browser. This document covers every step required to build, configure, and deploy it.

---

## Architecture Overview

```
Browser  ──►  code-server (port 9080)  ──►  Extension (Node.js host)
                                               │
                                               ├──►  ASL (port 8001)  ──►  Keycloak
                                               │         │
                                               └──────── └──►  Integration Hub (port 8002)
```

| Component | Default Port | Description |
|---|---|---|
| code-server | 9080 | Browser-based VS Code running the Construct extension |
| ASL (Auxiliary Services Layer) | 8001 | Python/FastAPI service — owns auth, token exchange, and S3 upload |
| Integration Hub | 8002 | Backend AI service (runs separately) |
| Keycloak | external | Identity provider (PKCE, OBO token exchange) |

---

## Prerequisites

| Tool | Required for |
|---|---|
| [Node.js ≥ 18](https://nodejs.org/) + npm | Building the extension |
| [Docker](https://www.docker.com/) + Docker Compose | Running code-server |
| [uv](https://github.com/astral-sh/uv) | Running the ASL |
| [vsce](https://github.com/microsoft/vscode-vsce) | Packaging the VSIX (installed by `npm install`) |

Install Node dependencies from the repo root once:

```bash
npm install
```

---

## Step 1 — Configure the ASL

The ASL reads its configuration from `auxiliary-services-layer/.env`. A template with all variables is already in place; edit the values for your environment.

**Key variables:**

```dotenv
# Keycloak
KEYCLOAK_URL=https://<your-keycloak-host>/keycloak
KEYCLOAK_REALM=<realm>
KEYCLOAK_PKCE_CLIENT_ID=<public-pkce-client>      # e.g. construct-web-core
KEYCLOAK_CLIENT_ID=<backend-client>               # e.g. construct-backend-core
KEYCLOAK_CLIENT_SECRET=<backend-client-secret>
KEYCLOAK_TOKEN_AUDIENCE=<backend-client>

# Allowed OAuth redirect URIs for hosted mode (wildcard required for code-server)
ALLOWED_REDIRECT_URIS=vscode://accenture.construct/auth/callback,http://localhost:9080/*

# Integration Hub
IH_URL=http://localhost:8002
IH_AUDIENCE=integration-hub-backend-core

# Server
SERVER_HOST=0.0.0.0
SERVER_PORT=8001
```

> **Keycloak client setup:** On the `construct-web-core` (PKCE public client), register `http://localhost:9080/*` as a valid redirect URI. The `*` wildcard is required because code-server appends a build-specific hash and per-request query parameters to every callback URL.

### Start the ASL

```bash
cd auxiliary-services-layer

# First time only — create the virtual environment and install dependencies
uv venv .venv
uv pip install -r requirements.txt        # or: uv sync (if using pyproject.toml lock)
uv pip install "botocore[crt]"            # required for S3 uploads

# Start (logs go to /tmp/asl.log)
source .venv/bin/activate
nohup python start_server.py > /tmp/asl.log 2>&1 &
echo "ASL PID=$!"
```

Verify it's running:

```bash
curl http://localhost:8001/health
```

To tail logs:

```bash
tail -f /tmp/asl.log
```

To restart after a code change:

```bash
pkill -f start_server.py
cd auxiliary-services-layer && source .venv/bin/activate
nohup python start_server.py > /tmp/asl.log 2>&1 &
```

---

## Step 2 — Configure the Docker workspace settings

`hosted/workspace/.vscode/settings.json` is baked into the image and used as the default workspace settings. Update the URLs to match your environment:

```json
{
  "construct.hostedMode.backendUrl": "http://host.docker.internal:8002",
  "construct.hostedMode.auxiliaryServiceUrl": "http://host.docker.internal:8001",
  "construct.hostedMode.projectName": "Hosted Workspace",
  "construct.authMode": "keycloak",
  "security.workspace.trust.enabled": false,
  "workbench.startupEditor": "none"
}
```

> `host.docker.internal` resolves to the host machine from inside Docker on macOS/Windows. On Linux, replace with your host's IP address or use `--add-host host.docker.internal:host-gateway` in `docker-compose.yml`.

---

## Step 3 — Configure the bind-mount workspace path

`hosted/docker-compose.yml` bind-mounts a host directory into the container so files created by Construct persist across container restarts and are editable on the host.

Edit the volume line to point to **your** workspace directory:

```yaml
volumes:
  - /path/to/your/workspace:/home/coder/workspace   # ← change this
  - construct-globalstate:/home/coder/.local/share/code-server/User/globalStorage
```

> The second volume (`construct-globalstate`) persists Keycloak tokens and extension global state (project configs) across container restarts. Do not remove it.

---

## Step 4 — Build and run

### Every time you change extension source code

```bash
# From the repo root:
npm run package:hosted
```

This compiles the TypeScript, bundles with esbuild (production mode), and packages a VSIX into `hosted/construct.vsix`.

Then redeploy the container:

```bash
cd hosted
docker compose down
docker compose up --build -d
```

Or as a single command from the repo root:

```bash
npm run package:hosted && cd hosted && docker compose down && docker compose up --build -d
```

### First run only (or after `docker compose down -v`)

```bash
cd hosted
docker compose up --build
```

The `-v` flag on `docker compose down` removes named volumes (including `construct-globalstate`). Only do this if you want to wipe auth tokens and project state.

---

## Step 5 — Open in browser

Navigate to: **http://localhost:9080**

On first load:
1. The extension activates and detects hosted mode via `construct.hostedMode.backendUrl` in settings.
2. The chat panel opens automatically.
3. If not yet signed in, you will be prompted to log in via Keycloak.
4. After login, select a client from the dropdown to issue a scope token.
5. You can now start a new project from the Home panel or begin chatting immediately.

---

## Creating a New Project (Hosted Mode)

In hosted mode, the **Home panel** (`Construct: Open Home`) lists existing projects found on the volume and lets you create new ones.

1. Click **New Project** and enter a project name (e.g. `GSK Operations`).
2. The extension automatically:
   - Slugifies the name → creates a sub-folder on the mounted volume (e.g. `/home/coder/workspace/gsk-operations`)
   - Seeds `.vscode/settings.json` inside the sub-folder with backend URLs
   - Writes `WELCOME.md` and initialises a git repo
   - Switches code-server into that sub-folder via `vscode.openFolder`
3. Files created during a chat session (`.journey`, `.board`, `plan-*.md`) are written into that sub-folder and are immediately visible on your host machine.

> Projects are created as sub-folders of the **volume root** (`/home/coder/workspace`), not of the current workspace folder. This means all your projects persist on the host at the bind-mount path you configured in Step 3.

---

## Updating the Extension (New Version)

Whenever you make changes to the extension source:

1. Make your code changes in `src/` or `webview/`.
2. Run from the repo root:
   ```bash
   npm run package:hosted
   ```
3. Rebuild and restart the container:
   ```bash
   cd hosted && docker compose down && docker compose up --build -d
   ```
4. Reload the browser tab (`Ctrl+Shift+P` → **Developer: Reload Window** or hard-refresh).

> You do **not** need to wipe volumes between extension updates. Auth tokens and project state are preserved.

---

## Troubleshooting

### Keycloak: "Invalid parameter: redirect_uri"

- Make sure `http://localhost:9080/*` is registered as a valid redirect URI on the Keycloak `construct-web-core` (PKCE) client.
- Make sure `ALLOWED_REDIRECT_URIS` in `auxiliary-services-layer/.env` includes `http://localhost:9080/*`.
- Restart the ASL after any `.env` changes.

### Login works but chat returns 401 / no models

- Check ASL logs: `tail -f /tmp/asl.log`
- Verify the ASL can reach Keycloak (`curl $KEYCLOAK_URL/realms/$KEYCLOAK_REALM/.well-known/openid-configuration`).
- Verify `construct.hostedMode.backendUrl` in `hosted/workspace/.vscode/settings.json` points to a running Integration Hub.

### New files not appearing on the host

- Confirm the bind-mount path in `docker-compose.yml` exists on the host (`mkdir -p /path/to/your/workspace`).
- New project files go into sub-folders of the workspace root — check there, not the root itself.

### S3 upload fails: "Missing Dependency: botocore[crt]"

```bash
cd auxiliary-services-layer && source .venv/bin/activate
uv pip install "botocore[crt]"
pkill -f start_server.py && nohup python start_server.py > /tmp/asl.log 2>&1 &
```

### Container fails to start / extension not found

- Make sure `npm run package:hosted` was run before `docker compose up --build`.
- Verify `hosted/construct.vsix` exists: `ls -lh hosted/construct.vsix`

---

## Quick Reference

| Task | Command |
|---|---|
| Build extension + VSIX | `npm run package:hosted` (from repo root) |
| Start ASL | `cd auxiliary-services-layer && source .venv/bin/activate && python start_server.py` |
| Deploy / redeploy container | `cd hosted && docker compose down && docker compose up --build -d` |
| View ASL logs | `tail -f /tmp/asl.log` |
| View container logs | `docker logs hosted-code-server-1 -f` |
| Open UI | http://localhost:9080 |
| Stop container | `cd hosted && docker compose down` |
| Wipe all state (tokens, projects) | `cd hosted && docker compose down -v` |
