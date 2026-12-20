# Sim Setup

`sim-setup` is the installer and management tool for a self-hosted
[Sim](https://sim.ai) deployment. Sim is a workspace for building, deploying,
and managing AI agents and workflows.

For an npm user, `sim-setup` creates a Docker Compose installation from published
Sim images. It generates the required secrets, writes the deployment files,
starts the containers, runs database migrations, and checks that the application
is healthy. It does not clone the Sim repository.

This package installs the Sim server. To manage workflows, tables, files, and
other resources in a running Sim workspace, use the separate
[`sim` CLI](https://www.npmjs.com/package/sim).

## Requirements

- Node.js 20 or newer
- Docker with the Compose plugin
- Ports `3000` and `3002` available
- At least 12 GiB of system memory and 20 GB of free disk for a small installation

Allocate at least 8 GiB of memory to Docker for reliable workflow execution.
Docker Desktop, OrbStack, Colima, and Docker Engine are supported as long as the
`docker` command can reach the daemon.

## Install and run

```bash
npx sim-setup
```

To install it globally instead:

```bash
npm install --global sim-setup
sim-setup
```

The examples below use `npx`; omit it if you installed the package globally.

The default standalone setup creates a `sim` directory under the current
directory:

```text
sim/
├── .env
├── .sim-setup.json
└── docker-compose.prod.yml
```

Use `--dir` to choose an explicit location:

```bash
npx sim-setup --dir /srv/sim
```

When setup finishes, open the URL it prints ([http://localhost:3000](http://localhost:3000)
by default) and create the first account. On a public URL, then set `REGISTRATION_MODE=closed` in
`.env` and run `npx sim-setup restart`, or anyone who reaches the URL can sign up.

## What the setup wizard does

The wizard:

1. checks Docker, available ports, memory, and disk space
2. creates or reuses the installation directory
3. generates authentication, encryption, internal API, and scheduler secrets, and
   pins `SIM_VERSION` to the newest release
4. optionally connects Sim Chat and model providers
5. writes `.env` and the managed production Compose file
6. starts PostgreSQL, Redis, the Sim application, realtime, and scheduled jobs
7. runs migrations and waits for the health checks to pass

Choose **Quick** for defaults and the fewest questions. Choose
**Custom** to configure additional options such as object storage, email,
sign-in providers, security settings, and self-hosted feature flags. Skip the
prompt with:

```bash
npx sim-setup --quick
```

The wizard detects an existing installation. Re-running it lets you keep and
check the current configuration, or review and update it. To start over, run
`npx sim-setup reset` first. If setup fails partway through, fix the
reported problem and run the same command again; completed configuration is
preserved.

## Chat and model access

Sim can run without the optional Chat API key. Without it, Sim hides the Chat
module instead of leaving it enabled but unusable. Connect or replace the key
later with:

```bash
npx sim-setup add chat
npx sim-setup restart
```

Agent blocks also need access to a model provider. Save provider keys for a
workspace under **Settings → BYOK** in Sim, or run them on AWS Bedrock with the
deployment's own credentials:

```bash
npx sim-setup add llm
npx sim-setup restart
```

Choose **AWS Bedrock only** there to send every model call to Bedrock. It sets the
default model, knowledge-base embeddings, and the provider allowlist, so every other
model provider is hidden. Existing knowledge bases that use another
provider's embeddings stop working. The deployment needs an AWS role or keys with
Bedrock access.

For Docker Compose installations, `add` updates `.env` but does not recreate the
application container. Run `npx sim-setup restart` afterward to apply it.

## Manage the installation

Run commands from the installation directory, or pass `--dir <path>` to target a
specific installation:

```bash
npx sim-setup status     # detected installations and their health
npx sim-setup restart    # apply changes to .env
npx sim-setup update     # upgrade to the pinned SIM_VERSION, or the newest release
npx sim-setup doctor     # check configuration and live dependencies
npx sim-setup add email  # configure one capability, then run restart
npx sim-setup desktop    # find the desktop installer for your deployment
```

`update`, `down`, and `reset` ask before acting; pass `--yes` to confirm up
front. Every command and option is described in
[The sim-setup CLI](https://docs.sim.ai/platform/self-hosting/docker#the-sim-setup-cli).
Versions, backups, and what `update` changes are in
[Upgrades and backups](https://docs.sim.ai/platform/self-hosting/upgrades).

## Files, secrets, and data

The generated `.env` contains credentials and encryption keys. It is written
with owner-only permissions and must not be committed to source control.

Back up `.env` securely outside the server before using the deployment for real
data. In particular, `ENCRYPTION_KEY` and `API_ENCRYPTION_KEY` protect stored
credentials and API keys. A database backup restored without the matching keys
contains data that Sim cannot decrypt.

PostgreSQL data and, without object storage, uploaded files live in Docker
volumes. These commands preserve them:

- `start`
- `stop`
- `restart`
- `update`
- `down`

`reset` deletes managed volumes first, then archives `.env` beside the
installation. If Docker is not running, `reset` stops without changing anything.
The local archive is not a substitute for an off-machine backup.

Without object storage, uploaded files live in the `<project>_sim_uploads`
volume, where `<project>` is the installation's Compose project name. Back it
up with the database (the
[backup guide](https://docs.sim.ai/platform/self-hosting/upgrades#back-up) has the
commands), or configure object storage. Installations from before that volume
kept uploads inside the application container; `update` warns and asks before
recreating such a container.

## Production deployments

The generated Compose installation is suitable for local evaluation and a
single-node deployment. Before exposing it publicly, configure at least:

- a public application URL and TLS reverse proxy (with `--url`, the wizard can
  publish Sim on loopback for a proxy on the same host)
- who can sign up: anyone who reaches the URL can, until you set `REGISTRATION_MODE`
- database and `.env` backups
- durable object storage for uploaded files
- email delivery for invitations and email-based authentication
- OAuth applications for integrations you plan to use
- an upgrade procedure

Work through [Go to production](https://docs.sim.ai/platform/self-hosting/production)
for the full checklist.

## Working from the Sim source repository

Inside a cloned Sim repository, use:

```bash
bun run sim-setup
```

The source checkout adds local development and Kubernetes modes:

```bash
bun run sim-setup --mode dev
bun run sim-setup --mode k8s
```

Standalone npm use supports Docker Compose mode only. Development and Kubernetes
modes need source-only files and are rejected outside a complete checkout.

Dev mode publishes the managed PostgreSQL and Redis containers on `127.0.0.1`
only. Containers created by an earlier version publish on every network
interface; run `bun run sim-setup down` and then re-run setup to rebind them.
Your data is kept.

## Help

```bash
npx sim-setup --help
npx sim-setup --version
```

Further documentation:

- [Self-hosting overview](https://docs.sim.ai/platform/self-hosting)
- [Docker Compose](https://docs.sim.ai/platform/self-hosting/docker)
- [Models, Chat, and knowledge bases](https://docs.sim.ai/platform/self-hosting/chat)
- [Go to production](https://docs.sim.ai/platform/self-hosting/production)
- [Environment variables](https://docs.sim.ai/platform/self-hosting/environment-variables)
- [Troubleshooting](https://docs.sim.ai/platform/self-hosting/troubleshooting)

## License

Apache-2.0
