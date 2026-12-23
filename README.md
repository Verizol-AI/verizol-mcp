# Verizol MCP server

[![CI](https://github.com/Verizol-AI/verizol-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/Verizol-AI/verizol-mcp/actions/workflows/ci.yml)

The official [Verizol](https://verizol.ai) server for the Model Context Protocol. It lets Claude, Cursor and other AI assistants look up Indian companies, LLPs and directors from MCA records, using your own Verizol API key.

Ask your assistant things like:

- "Who are the directors of Infosys, and what other companies does the first one run?"
- "Is FALCON ACCESS LLP still active? When was it registered?"
- "Show me some of the newest companies registered with the MCA."

## Tools

| Tool | Input | Returns | Cost |
| --- | --- | --- | --- |
| `lookup_company` | `identifier`: a CIN or an LLPIN | The registry record: status, capital, ROC, activity, address, contact, and directors or partners, with a `source_url` | 1 credit |
| `search_companies` | `query`, `limit` (max 10) | Candidates with CIN or LLPIN, name, kind and `source_url` | 2 credits when something matches; no match is free |
| `lookup_director` | `din` (8 digits) | DIN status and the companies the director is linked to | 1 credit |
| `recent_incorporations_sample` | `kind`, `limit` (max 20) | The newest companies and LLPs registered with the MCA | Free, no key needed |

Failed calls are free. Director personal contact details are never returned.

Not covered yet: foreign companies (FCRNs), director disqualification, and MCA21 portal status.

## Get an API key

1. Sign in at [verizol.ai](https://verizol.ai) and open **API keys** in your dashboard.
2. Create a key. Sandbox keys (`vz_test_…`) are free and return sample data with contact details masked, 10 calls a day. Live keys (`vz_live_…`) spend API credits.
3. Buy credits on the [MCA Data API page](https://verizol.ai/mca-data-api) if you need more. No plan is required.

## Set it up

You need Node.js 20 or later.

### Claude Code

```bash
claude mcp add verizol --env VERIZOL_API_KEY=vz_live_your_key -- npx -y @verizol/mcp
```

### Claude Desktop

Open **Settings → Developer → Edit Config** and add:

```json
{
  "mcpServers": {
    "verizol": {
      "command": "npx",
      "args": ["-y", "@verizol/mcp"],
      "env": { "VERIZOL_API_KEY": "vz_live_your_key" }
    }
  }
}
```

Restart Claude Desktop.

### Cursor

Add the same `verizol` entry to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project).

### Other assistants

Any MCP client that runs local servers over stdio works: run `npx -y @verizol/mcp` with `VERIZOL_API_KEY` set.

## Settings

| Variable | Required | What it does |
| --- | --- | --- |
| `VERIZOL_API_KEY` | Yes | Your Verizol API key |
| `VERIZOL_API_URL` | No | API base URL; defaults to `https://api.verizol.ai/v1` |

Without a key the server still starts: `recent_incorporations_sample` works, and the other tools reply with how to add one.

## Limits

Calls count against your key's rate limit: 50 calls a minute with credits alone, or your plan's rate. Coverage is Indian companies and LLPs; foreign companies (FCRNs) are not included.

## Development

```bash
bun install
bun test
bun run build     # compiles to dist/
VERIZOL_API_KEY=vz_test_… node dist/cli.js
```

Issues and pull requests are welcome. For questions about your account, credits or data, write to support@verizol.ai.

## License

MIT
