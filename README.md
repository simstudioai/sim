<p align="center">
  <a href="https://sim.ai">
    <img src="apps/sim/public/static/readme-banner.png" alt="Sim: Translate company workflows into background agents. 280+ integrations, durable execution, and observability." width="100%">
  </a>
</p>

<p align="center">
  <a href="https://sim.ai"><img src="https://img.shields.io/badge/Sim-sim.ai-3B3B3B?labelColor=1A1A1A" alt="sim.ai"></a>
  <a href="https://docs.sim.ai"><img src="https://img.shields.io/badge/Docs-docs.sim.ai-3B3B3B?labelColor=1A1A1A" alt="Docs"></a>
  <a href="https://join.slack.com/t/sim-ott9864/shared_invite/zt-43lp8tc5v-0qrrqHGBKUsvQlpoouH~TA"><img src="https://img.shields.io/badge/Slack-Join-3B3B3B?labelColor=1A1A1A" alt="Slack"></a>
  <a href="https://x.com/simdotai"><img src="https://img.shields.io/badge/X-%40simdotai-3B3B3B?labelColor=1A1A1A" alt="X"></a>
  <a href="https://deepwiki.com/simstudioai/sim"><img src="https://img.shields.io/badge/DeepWiki-Ask-3B3B3B?labelColor=1A1A1A" alt="Ask DeepWiki"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-3B3B3B?labelColor=1A1A1A" alt="Apache 2.0"></a>
</p>

## Knowledge graph

Sim connects your systems and teams into a [knowledge graph](https://sim.ai/knowledge-graph) of every process, kept current for your agents.

<p align="center">
  <a href="https://sim.ai/knowledge-graph"><img src="apps/sim/public/static/readme-knowledge-graph.png" alt="Sim's knowledge graph: a customer onboarding process mapped step by step, with its owner, systems and agents" width="100%"></a>
</p>

## Workspaces

Sim gives each team a [workspace](https://sim.ai/workspaces) for its agents, tables and files, with a live dashboard of their work.

<p align="center">
  <a href="https://sim.ai/workspaces"><img src="apps/sim/public/static/readme-workspaces.png" alt="A Sim workspace for an IT service desk: requests handled, resolution rate, resolution time and cost per resolution" width="100%"></a>
</p>

## Observability

Sim [traces every run](https://docs.sim.ai/logs-debugging) through its model calls, tool calls, inputs and outputs, and [alerts](https://docs.sim.ai/logs-debugging/alerts) you when a workflow fails, slows down, costs more than it should, or goes quiet.

<p align="center">
  <a href="https://sim.ai/monitor"><img src="apps/sim/public/static/readme-monitor.png" alt="A trace of one run in Sim: each step, model call and tool call with its duration, input and output" width="100%"></a>
</p>

## Quickstart

### Sim Cloud

Open [sim.ai](https://sim.ai) and sign up. Nothing to install.

### Self-hosted

```bash
npx sim-setup
```

Needs [Node.js 20+](https://nodejs.org/) and [Docker](https://www.docker.com/). See [Self-hosting](#self-hosting) for what it sets up.

### Desktop app

[Download Sim for macOS](https://sim.ai/api/desktop/update/download): macOS 12+, Apple Silicon and Intel. To use it with a self-hosted Sim, see the [desktop docs](https://docs.sim.ai/desktop).

### Your first agent

Open Chat and say what should run on its own:

- "When a new lead signs up, enrich it with company data and post it to #sales."
- "Every Monday, summarize last week's Zendesk tickets by theme in #support."
- "When a deal closes in Salesforce, create its onboarding project in Linear."

Sim builds each one as a workflow that you can change in the visual builder or in code.

## 280+ integrations

5,900+ actions and 550+ triggers across Slack, Salesforce, HubSpot, Notion, Gmail, Linear, databases and more, plus [MCP](https://docs.sim.ai/mcp/overview) and HTTP for anything else. Agents use every major model, or your own local models when you self-host.

## Durable execution

- A [Human](https://docs.sim.ai/workflows/blocks/human-in-the-loop) block pauses a run until a person approves or corrects it, with no timeout, then resumes where it stopped.
- A [Wait](https://docs.sim.ai/workflows/blocks/wait) block suspends a run for up to 30 days and resumes it on schedule.
- With [durable tool history](https://docs.sim.ai/workflows/blocks/agent#memory) on, a retry or fallback model continues from the recorded tool results instead of calling the tools again.

## Desktop

[Sim Desktop](https://sim.ai/desktop) gives your agents a browser, a terminal and the folders you approve, for systems that have no API.

<p align="center">
  <a href="https://sim.ai/desktop"><img src="apps/sim/public/static/readme-desktop.png" alt="Sim Desktop: a chat with an agent on the left, the browser it works in on the right" width="100%"></a>
</p>

## CLI

The [Sim CLI](https://sim.ai/cli) runs workflows, queries tables and reads logs, with JSON output for scripts and agents.

```bash
bun add --global sim
sim login
```

<p align="center">
  <a href="https://sim.ai/cli"><img src="apps/sim/public/static/readme-cli.png" alt="The Sim CLI running a workflow and printing run stats in a terminal" width="100%"></a>
</p>

## MCP

Connect Claude Code, Codex, Claude or any MCP client to Sim Cloud at `https://mcp.sim.ai/mcp`. Your agent can run and deploy workflows and work with tables, knowledge bases, files and logs.

```bash
# Claude Code, then open /mcp to sign in
claude mcp add --transport http sim https://mcp.sim.ai/mcp

# Codex
codex mcp add sim --url https://mcp.sim.ai/mcp
```

In Claude, add `https://mcp.sim.ai/mcp` as a custom connector under **Customize → Connectors**. The [MCP docs](https://docs.sim.ai/mcp/overview) cover other clients and self-hosted URLs.

## Security and governance

- SOC 2 Type II (Security criterion), GDPR, and ISO 27001 certification in progress: reports and policies are in the [Trust Center](https://trust.sim.ai/).
- [Single sign-on](https://docs.sim.ai/platform/enterprise/sso) with SAML 2.0 or OIDC, and [SCIM provisioning](https://docs.sim.ai/platform/enterprise/scim) from Microsoft Entra ID or Okta.
- [Audit logs](https://docs.sim.ai/platform/enterprise/audit-logs) and [permission groups](https://docs.sim.ai/platform/enterprise/access-control) that restrict models, blocks and tools by workspace and member.

These controls are part of the Enterprise plan on Sim Cloud. See the [enterprise docs](https://docs.sim.ai/platform/enterprise) for self-hosted setup.

## Self-hosting

`npx sim-setup` writes a `sim/` directory with the Compose file and a generated `.env`, optionally connects a Chat API key, and starts Sim at [http://localhost:3000](http://localhost:3000). The [self-hosting guide](https://docs.sim.ai/platform/self-hosting) covers Kubernetes, configuration, local models and upgrades, or [let Cursor set it up](https://cursor.com/link/prompt?text=Help%20me%20self-host%20Sim.%20Run%20npx%20sim-setup%2C%20and%20use%20https%3A%2F%2Fdocs.sim.ai%2Fplatform%2Fself-hosting%2Fdocker%20to%20fix%20anything%20that%20fails.).

## Contribute

Read the [contributing guide](.github/CONTRIBUTING.md), then open a pull request against `staging`. [Ask DeepWiki](https://deepwiki.com/simstudioai/sim) about the codebase, and find the team on [Slack](https://join.slack.com/t/sim-ott9864/shared_invite/zt-43lp8tc5v-0qrrqHGBKUsvQlpoouH~TA) and [X](https://x.com/simdotai).

<details>
<summary>Tech stack</summary>

- **Framework**: [Next.js](https://nextjs.org/) (App Router)
- **Runtime**: [Bun](https://bun.sh/)
- **Database**: PostgreSQL with [Drizzle ORM](https://orm.drizzle.team)
- **Authentication**: [Better Auth](https://better-auth.com)
- **Schema Validation**: [Zod](https://zod.dev)
- **UI**: [Shadcn](https://ui.shadcn.com/), [Tailwind CSS](https://tailwindcss.com)
- **Streaming Markdown**: [Streamdown](https://github.com/vercel/streamdown)
- **State Management**: [Zustand](https://zustand-demo.pmnd.rs/), [TanStack Query](https://tanstack.com/query)
- **Flow Editor**: [ReactFlow](https://reactflow.dev/)
- **Docs**: [Fumadocs](https://fumadocs.vercel.app/)
- **Monorepo**: [Turborepo](https://turborepo.org/)
- **Realtime**: [Socket.io](https://socket.io/)
- **Background Jobs**: [Trigger.dev](https://trigger.dev/)
- **Remote Code Execution**: [E2B](https://www.e2b.dev/)
- **Isolated Code Execution**: [isolated-vm](https://github.com/laverdet/isolated-vm)

</details>

## License

[Apache License 2.0](LICENSE).
