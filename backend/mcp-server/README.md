# Olentra MCP server

A stateless [Model Context Protocol](https://modelcontextprotocol.io) server. It lets any AI tool
read who can take work in an internship program and propose projects for staff to approve. It
runs on Bun with the official MCP TypeScript SDK (Streamable HTTP, JSON responses).

It holds **no secrets**. Each caller sends its own program key (`Authorization: Bearer olk_…`),
which is passed through to the portal's private agent API. The portal checks the key, the limits
and every proposal. How it fits together, and how to connect Paperclip or other tools, is in
[docs/agent-portal-connection.md](../../docs/agent-portal-connection.md).

```bash
bun install
bun run dev        # watch mode on 127.0.0.1:3004
bun run test       # a real MCP client against a stand-in agent API
bun run typecheck
bun run build      # dist/mcp-server.js, which production runs
```

| Path | |
|---|---|
| `POST /mcp` | MCP endpoint (program key required; only the hosts in `MCP_ALLOWED_HOSTS`; no browser requests) |
| `GET /health` | Always 200 when the server is up; `upstream` says whether the agent API answers |

Settings are in [.env.example](.env.example).

| File | What it does |
|---|---|
| `src/server.ts` | The tools and the instructions agents read |
| `src/http.ts` | Auth, host check, limits and the transport |
| `src/portal.ts` | The agent API client |
