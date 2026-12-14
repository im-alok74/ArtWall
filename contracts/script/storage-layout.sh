#!/usr/bin/env bash
# Storage layout of every proxied contract, one line per variable:
#   <contract> <slot> <offset> <label> <type>
# with AST ids stripped from the types, so the output only changes when the
# layout does. CI diffs it against contracts/storage-layout.txt (see SLITHER.md,
# "Upgrade storage layout"). Needs forge and jq.
set -euo pipefail
cd "$(dirname "$0")/.."
for c in ArtworkRegistry WallRegistry RevenueDistributor ExhibitionManager MerkleVerifier; do
  json=$(forge inspect "$c" storageLayout --json 2>/dev/null || forge inspect "$c" storageLayout)
  jq -r --arg c "$c" '.storage[] | "\($c) \(.slot) \(.offset) \(.label) \(.type)"' <<<"$json" | sed -E 's/(t_struct|t_enum|t_contract)\(([A-Za-z0-9_]+)\)[0-9]+/\1(\2)/g'
done
