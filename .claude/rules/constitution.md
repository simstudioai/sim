---
description: Sim product language, positioning, and tone guidelines
paths:
  - "apps/sim/app/(landing)/**"
  - "apps/sim/lib/landing/**"
  - "apps/sim/content/**"
  - "apps/sim/emails/broadcasts/**"
  - "apps/sim/app/layout.tsx"
  - "apps/sim/app/manifest.ts"
  - "apps/sim/app/llms*.txt/**"
  - "apps/sim/app/changelog.xml/**"
  - "apps/docs/**"
---

# Sim Language and Positioning

For user-facing copy: landing pages, docs, metadata, marketing.

Sim is the open-source **AI workspace** where teams build, deploy, and manage AI agents. Not a workflow tool, agent framework, or automation platform. Full definition: "Sim is the open-source AI workspace where teams build, deploy, and manage AI agents. Connect 280+ integrations and every major LLM to create agents that automate real work — visually, conversationally, or with code." In code, the count comes from `INTEGRATION_COUNT_LABEL` (`@sim/deployment-config/integration-claims`), never a literal.

Primary audience: teams building agents for their organization (IT, operations, technical teams) who need governance, security, lifecycle management, and collaboration. Secondary: individual builders who care about speed, flexibility, and open source.

## Language

| Concept | Use | Never |
|---|---|---|
| The product | "AI workspace", "open-source AI workspace" | "workflow tool", "automation platform", "agent framework", "open-source platform" |
| Building | "build agents" | "create workflows" (except for the workflow module) |
| Visual builder | "workflow builder", "visual builder" | "canvas", "graph editor" |
| The agent | "Sim" (you talk to Sim; run logs read "Sim agent") | "Mothership", "copilot", "AI assistant" |
| The chat surface | "Chat" | "Mothership", "copilot" |
| Deployment | "deploy", "ship" | "publish", "activate" |
| Audience | "teams", "builders" | "users", "customers" (in marketing) |
| What agents do | "automate real work" | "automate tasks/workflows" |

- Tone: direct, concrete (name specific things: "Slack bots, compliance agents, data pipelines"), confident not loud (no exclamation marks or superlatives). If a 16-year-old can't follow the sentence, rewrite it.
- Lead with the most differentiated claim, in order: what it is (the AI workspace for teams) → what you do (build, deploy, manage agents) → how (visually, conversationally, or with code) → scale (integrations, every major LLM) → trust (open source, SOC2, 100,000+ builders).
- Never compare only on integration count (we win on AI-native capabilities), lead with "no-code", promise unshipped features, use jargon (RAG, vector database, MCP) unexplained on public pages, or make "agentic workforce" a primary term.

## Modules

| Module | One-liner |
|---|---|
| Chat | Your AI command center. Talk to Sim — build and manage everything in natural language. |
| Workflows | The visual builder. Connect blocks, models, and integrations into agent logic. |
| Knowledge Base | Your agents' memory. Upload docs, sync sources, build vector databases. |
| Tables | A database, built in. Store, query, and wire structured data into agent runs. |
| Files | Upload, create, and share. One store for your team and every agent. |
| Logs | Full visibility, every run. Trace execution block by block. |

Vision: the default environment where teams build agents, a workspace you live in rather than a tool you visit. Workflows and Chat are modules; the workspace is the constant.
