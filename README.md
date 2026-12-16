# AIAS Workflow Builder Platform

[![CI](https://github.com/mitchellkunar-cmd/aias-workflow-builder/actions/workflows/ci.yml/badge.svg)](https://github.com/mitchellkunar-cmd/aias-workflow-builder/actions/workflows/ci.yml)

A Next.js, TypeScript and React product on the Claude API that turns a plain-English description of a business process into an AI agent that can be imported into Oracle Fusion Cloud's AI Agent Studio. It can also debug an agent that won't import or run, and help scope ideas before anyone builds anything.

## The problem

Building an agent in AI Agent Studio by hand takes hours to days, and most of the failures are silent. A hand-written workflow file imports as an empty canvas. Two return steps under one branch break the import with no error message. A code step that uses `if`/`else` won't save. A prompt with line breaks fails to save, again with no explanation. On top of that, a general-purpose model makes up the REST API field names it calls.

I hit all of these building agents against real systems. This app captures those lessons so the next agent starts from what's known to work.

## What it does

| Tab | What it's for |
|---|---|
| **Build** | Describe the process. The app generates the complete workflow file: nodes, branches, loops, approval steps and business-object calls, ready to import. It also generates a checklist of the manual steps after import, such as variables, triggers and the full prompt text. |
| **Debug** | Paste a workflow file or an error message. The app finds the cause, such as a broken reference, a disallowed code pattern or a structure that won't import, and returns a corrected file. |
| **Ideate** | Talk through a business problem. The app suggests which agent pattern fits and what data it would need. |
| **Chat** | Ask questions about AI Agent Studio itself. |

Each generated file passes through an automatic fixer and a validator before you see it. Both are covered by a 148-test Vitest suite in `tests/`. The fixer corrects common mistakes, such as missing node codes or wrong output schemas. The validator checks the structure: start and end nodes, duplicate codes, every branch wired up, loop and approval settings.

## How it stays grounded

The model doesn't work from memory. Every request is built on a curated knowledge base, all of it tested against a live AI Agent Studio environment. Retrieval is vectorless and structured: the app looks up exact resources and field names in an index instead of running a similarity search over embeddings. A field name either exists or it doesn't, so an exact lookup is more reliable here than "close enough" matches.

- **A field index of 2,632 Fusion REST resources and about 77,000 field names**, taken from Fusion's REST API metadata. The model can only reference fields that actually exist.
- **Six known-good example agents** from real exports. Together they cover branching, approvals, loops, parallel steps and retrieval.
- **14 wrong-and-right pairs** showing mistakes the model tends to make.
- **8 import rules and the save and runtime constraints** found through testing, such as which code syntax is blocked and how loop containers must be nested.
- **Agentic-apps guidance that loads only when it's needed.** It adds about 14,000 tokens, so it's included only when the request mentions agentic apps.

The system prompt is cached, so the large knowledge base doesn't get billed in full on every message.

## Stack

- Next.js 15, TypeScript, React 19 and Tailwind, deployed on Vercel
- Claude API through the Anthropic SDK, with streaming responses and prompt caching. Tasks are routed across models: Haiku handles debugging and ideation, Sonnet handles chat, and builds run on Sonnet by default with Opus or Haiku selectable. Each response shows its token cost.
- Redis for saved sessions and build history
- Password-protected workspace

## Run it locally

```
npm install
npm run dev
```

Set these environment variables in `.env.local`:

| Variable | Purpose |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API key |
| `APP_PASSWORD` | Password for the workspace login |
| `REDIS_URL` | Redis connection for sessions. `KV_URL` and `UPSTASH_REDIS_URL` from Vercel's integrations also work. |

## Layout

```
src/app/api/          generate, debug, ideate, chat, fields, sessions and auth endpoints
src/lib/knowledge/    the knowledge base: node types, examples, rules, field index
src/lib/              system prompts, workflow fixer and validator, Redis store
src/components/       chat, JSON viewer, workflow visualizer, history
test-imports/         real AI Agent Studio exports used as reference
```

## Limitations and what I'd change

- **No public demo.** The workspace is password-protected because every request spends Claude API credits. A rate-limited demo account would make it easier to evaluate.
- **The validator checks structure, not behavior.** A file that passes is structurally sound, including the steps nested inside loops, but whether the agent gives good answers still has to be tested in AI Agent Studio.
- **Some setup can't be imported.** Variables, triggers, the model choice and security roles don't come across in AI Agent Studio's import format, so the app generates a checklist for those steps instead.
- **The knowledge base is tied to Oracle's releases.** The field index and import rules reflect the releases they were tested on and need refreshing as AI Agent Studio changes.

## License

[MIT](LICENSE)

## Related

- [enterprise-ai-agents](https://github.com/mitchellkunar-cmd/enterprise-ai-agents): agents built as source code with Claude Code and tested with replay suites
- [erp-agents-v1](https://github.com/mitchellkunar-cmd/erp-agents-v1): my earlier agents, built in the web designer
