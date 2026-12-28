# marekvs-ui

Live fleet status, metrics and a keyspace explorer for
[marekvs](https://github.com/yannick/marekvs), in one binary.

- **Fleet:** every node's throughput, latency, clients, traffic, replication,
  storage and anti-entropy, live, with 15 minutes of history. Node phases
  (joining, active, leaving), versions, and a map of all 4096 partitions by
  owner, with under-replicated ones marked.
- **Node pages:** every series for one node, its busiest commands, and drain
  or undrain.
- **Explorer:** walks the whole cluster's keyspace once, sizes every key with
  `MEMORY USAGE`, and shows it as a treemap by prefix. Drill down to a single
  key and watch its value change live. ID-like segments (`user:42`, uuids,
  dates) collapse into one `*` level.
- **Editing and console**, behind a token: change strings, hash fields, set
  and sorted-set members, list elements, JSON documents and expiry; delete
  keys; run commands.

![Fleet: live metrics per node, the nodes table](docs/screenshots/fleet.png)

| | |
|---|---|
| ![Explorer: the keyspace as a treemap by prefix and size](docs/screenshots/explorer.png) | ![A key, live: its value updates as it changes](docs/screenshots/key.png) |
| ![Partitions by owner, traffic and replication, dark theme](docs/screenshots/fleet-dark.png) | ![A node: its busiest commands and every series](docs/screenshots/node-dark.png) |

The browser talks to the server over gRPC-Web. Every live view is a server
stream: metrics arrive as the server polls them (each second by default),
keys as soon as they change.

## Run it

```bash
docker run -p 8080:8080 -e MAREKVS_UI_SEEDS=marekvs:6379 ghcr.io/yannick/marekvs-ui
```

Open http://localhost:8080. The UI finds the other nodes from the seed with
`CLUSTER MEMBERS` and reads each node's `/metrics` on port 9121.

For editing, the console and draining, start it with an admin token and enter
it in the browser (top right):

```bash
docker run -p 8080:8080 -e MAREKVS_UI_SEEDS=marekvs:6379 \
  -e MAREKVS_UI_ADMIN_TOKEN="$(openssl rand -hex 16)" ghcr.io/yannick/marekvs-ui
```

On Kubernetes, see [`k8s/deployment.yaml`](k8s/deployment.yaml).

| Variable | Default | Meaning |
|---|---|---|
| `MAREKVS_UI_LISTEN` | `0.0.0.0:8080` | Address to serve on |
| `MAREKVS_UI_SEEDS` | `127.0.0.1:6379` | Comma-separated RESP addresses to discover the cluster from |
| `MAREKVS_UI_METRICS_PORT` | `9121` | Each node's metrics port, on its RESP host |
| `MAREKVS_UI_METRICS_PORT_OFFSET` | *(unset)* | Instead: metrics port = RESP port + this, for several nodes on one host |
| `MAREKVS_UI_INTERVAL_MS` | `1000` | Poll interval |
| `MAREKVS_UI_HISTORY_SECONDS` | `900` | History kept in memory |
| `MAREKVS_UI_USERNAME`, `MAREKVS_UI_PASSWORD` | *(unset)* | RESP credentials (`requirepass`) |
| `MAREKVS_UI_ADMIN_TOKEN` | *(unset)* | Enables editing, the console and draining |
| `MAREKVS_UI_NODE_ADMIN_TOKEN` | *(unset)* | marekvs's `MAREKVS_ADMIN_TOKEN`, sent when draining |
| `MAREKVS_UI_SCAN_MAX_KEYS` | `1000000` | Default key limit of an explorer scan |
| `MAREKVS_UI_COMMAND_TIMEOUT_MS` | `10000` | Timeout of one command |

**Needs marekvs 0.7.1** for exact key sizes (`MEMORY USAGE`) and node phases
(`CLUSTER MEMBERS`). With 0.7.0 it still works: the explorer sizes by key count
and every node shows as active.

**Security:** without an admin token the UI is read-only, but it still shows
every key and value to anyone who can reach it. Put it behind your usual
access control. The console refuses commands that would block or take over
its shared connections (`SUBSCRIBE`, `MONITOR`, `BLPOP`, `MULTI`, …).

## Develop

```bash
just web      # frontend: design tokens, generated API, bundle
just build    # the binary, with the frontend inside
just check    # fmt, clippy, tests, type check, frontend tests
just dev      # frontend with hot reload, against a server on :8080
```

Layout:

| Path | What |
|---|---|
| `proto/marekvs/ui/v1/ui.proto` | The API: `Fleet`, `Explorer` and `Admin` services |
| `src/` | The server: polling (`fleet.rs`), metrics (`metrics.rs`), topology (`cluster.rs`), the scan tree (`trie.rs`, `explorer.rs`), admin (`admin.rs`), the embedded site (`web.rs`) |
| `design/` | The design system: tokens and their build script, see [design/README.md](design/README.md) |
| `web/src/ui` | Components |
| `web/src/charts` | Time series (uPlot), sparklines, the partition map, the treemap (d3-hierarchy) |
| `web/src/views` | Pages |

The server compiles the proto with protox, so no `protoc` is needed; the
frontend generates its client with `buf` and `protoc-gen-es` from npm.
