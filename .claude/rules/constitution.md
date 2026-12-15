---
description: Sim product language, positioning, and tone guidelines
paths:
  - "apps/sim/emails/broadcasts/**"
  - "apps/sim/app/layout.tsx"
  - "apps/sim/app/manifest.ts"
  - "apps/docs/**"
---

# Sim — Language & Positioning

When editing user-facing copy (docs, metadata, emails, marketing), follow these rules. The public website's copy lives in `simstudioai/site`.

## Identity

Sim translates company workflows into **background agents**. It is your team's **autonomous AI engineer**. Not a workflow tool, not an agent framework, not an automation platform.

**Short definition:** Sim translates company workflows into background agents. It automates the business processes best suited for AI agents.

**Full definition:** Sim is your team's autonomous AI engineer. It learns company processes and stores them in a work map, then builds agents to automate them. Agents are maintained and improved automatically. Bugs are remediated and model improvements are rolled out after testing.

Use these definitions word for word. Don't fall back to the old line ("the open-source AI workspace where teams build, deploy, and manage AI agents"). The website's homepage title and meta description still say "open-source AI workspace" on purpose, as a search hold; don't copy them.

## Audience

**Primary:** Companies that want their business processes run by background agents — operations, IT, and technical teams who need those agents governed, secure, and kept working.

**Secondary:** Builders and developers who care about speed, flexibility, and open source.

## Required Language

| Concept | Use | Never use |
|---------|-----|-----------|
| The product | "autonomous AI engineer", "turns company workflows into background agents" | "AI workspace", "workflow tool", "automation platform", "agent framework" |
| What Sim does | "learns company processes", "builds agents to automate them", "maintains and improves agents" | "build, deploy, and manage AI agents", "create workflows" (unless describing the workflow module specifically) |
| The process record | "work map" | – |
| Visual builder | "workflow builder" or "visual builder" | "canvas", "graph editor" |
| The agent | "Sim" — you talk to Sim | "Mothership", "copilot", "AI assistant" |
| The chat surface | "Chat" (capitalized, the module) | "Mothership", "copilot" |
| Deployment | "deploy", "ship" | "publish", "activate" |
| Audience | "teams", "builders" | "users", "customers" (in marketing copy) |
| What agents do | "automate business processes", "run in the background" | "automate tasks", "automate workflows" |
| Our advantage | "agents are maintained and improved automatically", "open source" | "open-source platform", "open-source AI workspace" |

## Tone

- **Direct.** Short sentences. Active voice. Lead with what it does.
- **Concrete.** Name specific things — "Slack bots, compliance agents, data pipelines" — not abstractions.
- **Confident, not loud.** No exclamation marks or superlatives.
- **Simple.** If a 16-year-old can't understand the sentence, rewrite it.

## Claim Hierarchy

When describing Sim, always lead with the most differentiated claim:

1. **What it is:** "Sim translates company workflows into background agents"
2. **What it does:** "Learns company processes, stores them in a work map, and builds agents to automate them"
3. **Why it lasts:** "Agents are maintained and improved automatically. Bugs are remediated and model improvements are rolled out after testing."
4. **Scale:** "280+ integrations, every major LLM" (code reads `INTEGRATION_COUNT_LABEL` from `@sim/deployment-config/integration-claims`, never a hardcoded count)
5. **Trust:** "Open source. SOC2. Trusted by 100,000+ builders."

## Module Descriptions

| Module | One-liner |
|--------|-----------|
| **Chat** | Your AI command center. Talk to Sim — build and manage everything in natural language. |
| **Workflows** | The visual builder. Connect blocks, models, and integrations into agent logic. |
| **Knowledge Base** | Your agents' memory. Upload docs, sync sources, build vector databases. |
| **Tables** | A database, built in. Store, query, and wire structured data into agent runs. |
| **Files** | Upload, create, and share. One store for your team and every agent. |
| **Logs** | Full visibility, every run. Trace execution block by block. |

## What We Never Say

- Never call Sim "just a workflow tool"
- Never compare only on integration count — we win on AI-native capabilities
- Never use "no-code" as the primary descriptor — say "visually, conversationally, or with code"
- Never promise unshipped features
- Never use jargon ("RAG", "vector database", "MCP") without plain-English explanation on public pages
- Avoid "agentic workforce" as a primary term — use "AI agents"
- Never say "Mothership" or "copilot" — the agent is "Sim", the surface is "Chat" (in run logs the trigger reads "Sim agent")

## Vision

Sim becomes the default environment where teams build AI agents — not a tool you visit for one task, but a workspace you live in. Workflows are one module; Chat is another. The workspace is the constant; the interface adapts.
