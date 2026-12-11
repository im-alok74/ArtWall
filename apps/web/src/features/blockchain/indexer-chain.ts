import "server-only";

import { parseAbi, type Address } from "viem";

import { publicClientFor, DEFAULT_CHAIN_ID } from "@/lib/blockchain/chain";
import {
  SECURITY_EVENTS,
  type ChainEvent,
  type ChainEventName,
  type IndexerChain,
  type SecurityEvent,
  type SecurityEventName,
} from "@/features/blockchain/indexer-core";

const registryEvents = parseAbi([
  "event ArtworkRegistered(uint256 indexed tokenId, address indexed owner, bytes32 metadataHash, bytes32 nfcTagUidHash)",
  "event OwnershipTransferred(uint256 indexed tokenId, address indexed from, address indexed to)",
  "event MetadataUpdated(uint256 indexed tokenId, uint256 version, bytes32 metadataHash)",
  "event StatusUpdated(uint256 indexed tokenId, uint8 status)",
  "event RoyaltyUpdated(uint256 indexed tokenId, address receiver, uint96 bps)",
  "event NfcTagBound(uint256 indexed tokenId, bytes32 nfcTagUidHash)",
  "event NfcTagReplaced(uint256 indexed tokenId, bytes32 indexed oldHash, bytes32 indexed newHash, uint8 reason)",
]);
const distributorEvents = parseAbi([
  "event SettlementRecorded(bytes32 indexed saleId, uint256 indexed artworkTokenId, uint256 amountMinor, uint8 saleType, uint256 wallSlotId)",
]);
const exhibitionEvents = parseAbi([
  "event ExhibitionScheduled(uint256 indexed exhibitionId, uint256 indexed slotId, uint256 indexed artworkTokenId, uint64 startAt, uint64 endAt)",
  "event ExhibitionStatusChanged(uint256 indexed exhibitionId, uint8 status)",
]);
// Every contract shares the OpenZeppelin role, pause and proxy events; the rest exist only on
// some contracts, and getLogs simply returns none for an event a contract never emits.
const securityAbi = parseAbi([
  "event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender)",
  "event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender)",
  "event RoleAdminChanged(bytes32 indexed role, bytes32 indexed previousAdminRole, bytes32 indexed newAdminRole)",
  "event Paused(address account)",
  "event Unpaused(address account)",
  "event UpgradeScheduled(address indexed implementation, uint256 readyAt)",
  "event UpgradeCancelled(address indexed implementation)",
  "event Upgraded(address indexed implementation)",
  "event DailyWriteCapUpdated(uint256 cap)",
  "event RegistriesUpdated(address indexed artworkRegistry, address indexed wallRegistry)",
  "event MerkleVerifierUpdated(address indexed merkleVerifier)",
  "event AllowedCoaUpdated(address indexed coa)",
  "event MaxSaleValueUpdated(uint256 maxSaleValue)",
  "event MintCapUpdated(uint256 period, uint256 capPerPeriod)",
  "event SlotOwnerUpdated(uint256 indexed slotId, address indexed from, address indexed to)",
  "event SlotRevenueShareUpdated(uint256 indexed slotId, uint16 revenueShareBps)",
  "event RootPosted(bytes32 indexed root, uint64 indexed dayIndex, uint32 leafCount)",
  "event RootCommitted(bytes32 indexed root)",
]);

export interface IndexerAddresses {
  artworkRegistry: Address;
  revenueDistributor: Address;
  wallRegistry?: Address;
  exhibitionManager?: Address;
  merkleVerifier?: Address;
  coa?: Address;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const optional = (v: string | undefined) => (v && ADDRESS.test(v) ? (v as Address) : undefined);

/**
 * Same env as the outbox worker plus the deploy block. ARTWORK_REGISTRY_ADDRESS and
 * REVENUE_DISTRIBUTOR_ADDRESS are required; WALL_REGISTRY_ADDRESS, EXHIBITION_MANAGER_ADDRESS,
 * MERKLE_VERIFIER_ADDRESS and NEXT_PUBLIC_NFT_CONTRACT_ADDRESS (the COA) are read when set.
 */
export function indexerConfig(env: Readonly<Record<string, string | undefined>> = process.env): { addresses: IndexerAddresses; startBlock: number } | null {
  const artworkRegistry = optional(env.ARTWORK_REGISTRY_ADDRESS);
  const revenueDistributor = optional(env.REVENUE_DISTRIBUTOR_ADDRESS);
  const start = Number(env.CHAIN_INDEX_START_BLOCK);
  if (!artworkRegistry || !revenueDistributor || !env.CHAIN_INDEX_START_BLOCK || !Number.isInteger(start) || start < 0) return null;
  return {
    addresses: {
      artworkRegistry,
      revenueDistributor,
      wallRegistry: optional(env.WALL_REGISTRY_ADDRESS),
      exhibitionManager: optional(env.EXHIBITION_MANAGER_ADDRESS),
      merkleVerifier: optional(env.MERKLE_VERIFIER_ADDRESS),
      coa: optional(env.NEXT_PUBLIC_NFT_CONTRACT_ADDRESS),
    },
    startBlock: start,
  };
}

/** The configured contracts, by name, for the security scan. */
export function securityTargets(a: IndexerAddresses): [string, Address][] {
  const named: [string, Address | undefined][] = [
    ["ArtworkRegistry", a.artworkRegistry],
    ["RevenueDistributor", a.revenueDistributor],
    ["WallRegistry", a.wallRegistry],
    ["ExhibitionManager", a.exhibitionManager],
    ["MerkleVerifier", a.merkleVerifier],
    ["ArtwallCOA", a.coa],
  ];
  return named.filter((n): n is [string, Address] => !!n[1]);
}

type Log = { eventName?: string; args?: Record<string, unknown>; transactionHash: string | null; logIndex: number | null; blockNumber: bigint | null };

export function viemIndexerChain(addresses: IndexerAddresses, chainId: number = DEFAULT_CHAIN_ID): IndexerChain {
  const client = publicClientFor(chainId);
  const toEvents = (logs: Log[]): ChainEvent[] =>
    logs
      .filter((l) => l.transactionHash && l.logIndex !== null && l.blockNumber !== null)
      .map((l) => {
        const a = l.args ?? {};
        const tokenId = (a.tokenId ?? a.artworkTokenId) as bigint | undefined;
        const exhibitionId = a.exhibitionId as bigint | undefined;
        const args: Record<string, string> = {};
        for (const [k, v] of Object.entries(a)) args[k] = String(v);
        return {
          name: l.eventName as ChainEventName,
          tokenId: tokenId === undefined ? "" : tokenId.toString(),
          ...(exhibitionId === undefined ? {} : { exhibitionId: exhibitionId.toString() }),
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
      const [reg, dist, exm] = await Promise.all([
        client.getLogs({ address: addresses.artworkRegistry, events: registryEvents, ...range }),
        client.getLogs({ address: addresses.revenueDistributor, events: distributorEvents, ...range }),
        addresses.exhibitionManager
          ? client.getLogs({ address: addresses.exhibitionManager, events: exhibitionEvents, ...range })
          : Promise.resolve([]),
      ]);
      return toEvents([...reg, ...dist, ...exm] as Log[]);
    },
    async securityEvents(from, to) {
      const range = { fromBlock: BigInt(from), toBlock: BigInt(to) };
      const targets = securityTargets(addresses);
      const perContract = await Promise.all(
        targets.map(async ([contract, address]) => {
          const logs = (await client.getLogs({ address, events: securityAbi, ...range })) as (Log & { address: string })[];
          return logs
            .filter((l) => l.transactionHash && l.logIndex !== null && l.blockNumber !== null && SECURITY_EVENTS.includes(l.eventName as SecurityEventName))
            .map((l): SecurityEvent => {
              const args: Record<string, string> = {};
              for (const [k, v] of Object.entries(l.args ?? {})) args[k] = String(v);
              return {
                name: l.eventName as SecurityEventName,
                contract,
                address: address.toLowerCase(),
                txHash: l.transactionHash as string,
                logIndex: l.logIndex as number,
                blockNumber: Number(l.blockNumber),
                args,
              };
            });
        }),
      );
      return perContract.flat();
    },
  };
}
