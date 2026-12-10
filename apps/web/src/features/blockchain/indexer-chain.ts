import "server-only";

import { parseAbi, type Address } from "viem";

import { publicClientFor, DEFAULT_CHAIN_ID } from "@/lib/blockchain/chain";
import type { ChainEvent, ChainEventName, IndexerChain } from "@/features/blockchain/indexer-core";

const registryEvents = parseAbi([
  "event ArtworkRegistered(uint256 indexed tokenId, address indexed owner, bytes32 metadataHash, bytes32 nfcTagUidHash)",
  "event OwnershipTransferred(uint256 indexed tokenId, address indexed from, address indexed to)",
  "event MetadataUpdated(uint256 indexed tokenId, uint256 version, bytes32 metadataHash)",
  "event StatusUpdated(uint256 indexed tokenId, uint8 status)",
]);
const distributorEvents = parseAbi([
  "event SettlementRecorded(bytes32 indexed saleId, uint256 indexed artworkTokenId, uint256 amountMinor, uint8 saleType, uint256 wallSlotId)",
]);

export interface IndexerAddresses {
  artworkRegistry: Address;
  revenueDistributor: Address;
}

/** Same env as the outbox worker (ARTWORK_REGISTRY_ADDRESS, REVENUE_DISTRIBUTOR_ADDRESS) plus the deploy block. */
export function indexerConfig(): { addresses: IndexerAddresses; startBlock: number } | null {
  const artworkRegistry = process.env.ARTWORK_REGISTRY_ADDRESS as Address | undefined;
  const revenueDistributor = process.env.REVENUE_DISTRIBUTOR_ADDRESS as Address | undefined;
  const start = Number(process.env.CHAIN_INDEX_START_BLOCK);
  if (!artworkRegistry || !revenueDistributor || !Number.isInteger(start) || start < 0) return null;
  return { addresses: { artworkRegistry, revenueDistributor }, startBlock: start };
}

type Log = { eventName?: string; args?: Record<string, unknown>; transactionHash: string | null; logIndex: number | null; blockNumber: bigint | null };

export function viemIndexerChain(addresses: IndexerAddresses, chainId: number = DEFAULT_CHAIN_ID): IndexerChain {
  const client = publicClientFor(chainId);
  const toEvents = (logs: Log[]): ChainEvent[] =>
    logs
      .filter((l) => l.transactionHash && l.logIndex !== null && l.blockNumber !== null)
      .map((l) => {
        const a = l.args ?? {};
        const tokenId = (a.tokenId ?? a.artworkTokenId) as bigint;
        const args: Record<string, string> = {};
        for (const [k, v] of Object.entries(a)) args[k] = String(v);
        return {
          name: l.eventName as ChainEventName,
          tokenId: tokenId.toString(),
          txHash: l.transactionHash as string,
          logIndex: l.logIndex as number,
          blockNumber: Number(l.blockNumber),
          args,
        };
      });

  return {
    async blockNumber() {
      return Number(await client.getBlockNumber());
    },
    async blockHash(block) {
      return (await client.getBlock({ blockNumber: BigInt(block) })).hash as string;
    },
    async events(from, to) {
      const range = { fromBlock: BigInt(from), toBlock: BigInt(to) };
      const [reg, dist] = await Promise.all([
        client.getLogs({ address: addresses.artworkRegistry, events: registryEvents, ...range }),
        client.getLogs({ address: addresses.revenueDistributor, events: distributorEvents, ...range }),
      ]);
      return toEvents([...reg, ...dist] as Log[]);
    },
  };
}
