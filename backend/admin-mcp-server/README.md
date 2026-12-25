# Olentra admin MCP server

A stateless [Model Context Protocol](https://modelcontextprotocol.io) server, written in Rust with
the official `rmcp` SDK. It lets an AI tool look things up in the internship portal on a staff
member's behalf, with that person's own role and permissions. One tool, `prepare_change`, can prepare a
change for the assistant in the dashboard; a person approves it there, and nothing here can. With every
other key it is refused.

It holds **no secrets** and no business rules. Each caller sends their own staff key
(`Authorization: Bearer osk_…`), which is passed through to the staff API inside
`backend/realtime-server`. The staff API checks the key, the role and every read. This server
offers the tools, shapes each answer, and removes what must never leave (links to meetings,
phone numbers in free text, and anything named like a secret).

What the tools are, who can use them, how keys work and how to connect Claude Code, Cursor and
other tools is in [docs/admin-mcp-server.md](../../docs/admin-mcp-server.md).

```bash
cargo run --release --locked                         # 127.0.0.1:3005, staff API expected on 127.0.0.1:3014
cargo test --locked                                  # the real router against a stand-in staff API
cargo test --locked --features spike                 # also the probe tools (protocol, panic guard)
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
```

| Path | |
|---|---|
| `POST /mcp` | The MCP endpoint (Streamable HTTP, plain JSON replies, no sessions). A staff key is required; only the hosts in `ADMIN_MCP_ALLOWED_HOSTS`; no requests from a web page |
| `GET /healthz` | `200 {"ok":true}` when the server is up. No key needed |
| anything else | `404` |

Without a well-formed key every request to `/mcp` is answered `401`. With one: `GET` is `405`, a
foreign `Origin` or `Host` is `403`, a missing `Accept` type is `406`, a wrong `Content-Type` is
`415`, a body over 64 KiB is `413`, too many requests in a minute is `429`.

Settings are in [.env.example](.env.example). The server reads them from its environment.

| File | What it does |
|---|---|
| `src/main.rs` | Reads the settings, sets up logging, serves until it is told to stop |
| `src/lib.rs` | `build_app(config)`: the routes, so tests can start the real router |
| `src/config.rs` | The settings and their checks |
| `src/auth.rs` | The gate in front of `/mcp`: key shape, request limit, time limit |
| `src/server.rs` | The MCP handler: tool list, the guard around every tool call, the log line |
| `src/staff_api.rs` | The client for the staff API |
| `src/ctx.rs`, `src/cache.rs` | What a tool call carries (key, time left, counters) and the short-lived cache |
| `src/shape.rs` | Reading replies into keep-lists, paging, dates |
| `src/scrub.rs` | Removing links and phone numbers from text, and the tripwire for forbidden field names |
| `src/tools/` | One file per tool group; `mod.rs` explains how to add a tool, `common.rs` holds what tools share |
| `tests/it/` | One test binary: protocol, plain HTTP, limits, shaping, and one module per tool |
| `tests/fixtures/` | Hand-written staff API replies with invented people |

The `spike` feature adds a few probe tools for tests. Never enable it in a build that serves real
data.
