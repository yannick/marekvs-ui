# Changelog

All notable changes to marekvs-ui, newest first. Images are published as
`ghcr.io/yannick/marekvs-ui:vX.Y.Z`.

## 0.1.0 — 2026-12-28

The first release: one binary that watches a marekvs cluster.

- **Fleet:** live throughput, latency, clients, traffic, replication, storage
  and anti-entropy per node, with 15 minutes of history; node phases and
  versions; a map of all 4096 partitions by owner with under-replicated ones
  marked.
- **Node pages:** every series for one node, its busiest commands, drain and
  undrain.
- **Explorer:** a cluster-wide scan that sizes every key with `MEMORY USAGE`
  and shows the keyspace as a treemap by prefix; id-like segments collapse into
  `*`. A key's value updates live.
- **Editing and console** behind `MAREKVS_UI_ADMIN_TOKEN`.
- **Design system:** tokens in `design/tokens.json`, light and dark themes, a
  `/design` page with every component.
- Needs marekvs 0.7.1 for key sizes and node phases; works with 0.7.0 without
  them.
