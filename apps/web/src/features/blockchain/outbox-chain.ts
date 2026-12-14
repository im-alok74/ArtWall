import "server-only";

import { createWalletClient, keccak256, parseAbi, toBytes, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { LocalAccount } from "viem";
import { TransactionReceiptNotFoundError } from "viem";

import { chainFor, publicClientFor, resilientTransport, DEFAULT_CHAIN_ID } from "@/lib/blockchain/chain";
import { AlreadyAppliedError, DailyCapReachedError, type OutboxChain } from "@/features/blockchain/outbox-core";
import { artworkRegisterProofRef, isAlreadyApplied, isDailyCapReached, prepareCall, supportedKinds, type ContractAddresses } from "@/features/blockchain/outbox-calls";
import { assertWriteAllowed, checkAllowlist } from "@/features/blockchain/contract-allowlist";
import { kmsAccount } from "@/features/blockchain/kms-signer";
import { registeredMismatch, resolveRegisterProof } from "@/features/blockchain/lazy-mint-register";
import { awsKmsSigner } from "@/features/blockchain/kms-signer-aws";

export type OperatorSigner = { kind: "kms"; keyId: string } | { kind: "key"; privateKey: Hex };

/**
 * Env:
 *   ARTWORK_REGISTRY_ADDRESS, REVENUE_DISTRIBUTOR_ADDRESS  (from deployments/<chainid>.json)
 *   WALL_REGISTRY_ADDRESS, EXHIBITION_MANAGER_ADDRESS      optional; wall/exhibition rows wait until both are set
 *   CHAIN_ALLOWED_CONTRACTS      comma list of the deployed proxies; required on Base mainnet (contract-allowlist.ts)
 *   CHAIN_OPERATOR_KMS_KEY_ID    AWS KMS key (ECC_SECG_P256K1) holding the operator role; preferred.
 *   CHAIN_OPERATOR_PRIVATE_KEY   raw key, testnet only; ignored when the KMS key id is set.
 *
 * The raw-key path is the same trust boundary the mint signer uses today and is refused on
 * Base mainnet (see operatorAccount): a mainnet operator must be KMS-held (Phase 0 D-6).
 */
export type OutboxChainConfig = { addresses: ContractAddresses; signer: OperatorSigner; allowed: ReadonlySet<string> };

/** The allowlist rejected the configuration: nothing may be signed until it is fixed. */
export class ChainConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`chain contracts misconfigured: ${problems.join("; ")}`);
    this.name = "ChainConfigError";
  }
}

export function outboxChainConfig(chainId: number = DEFAULT_CHAIN_ID): OutboxChainConfig | null {
  const verdict = checkAllowlist(process.env, chainId);
  if (!verdict.ok) throw new ChainConfigError(verdict.errors);
  const { artworkRegistry, revenueDistributor, wallRegistry, exhibitionManager } = verdict.addresses;
  if (!artworkRegistry || !revenueDistributor) return null;
  const keyId = process.env.CHAIN_OPERATOR_KMS_KEY_ID;
  const privateKey = process.env.CHAIN_OPERATOR_PRIVATE_KEY as Hex | undefined;
  const signer: OperatorSigner | null = keyId ? { kind: "kms", keyId } : privateKey ? { kind: "key", privateKey } : null;
  if (!signer) return null;
  return { addresses: { artworkRegistry, revenueDistributor, wallRegistry, exhibitionManager }, signer, allowed: verdict.allowed };
}

const roleAbi = parseAbi(["function hasRole(bytes32 role, address account) view returns (bool)"]);
const wiringAbi = parseAbi([
  "function artworkRegistry() view returns (address)",
  "function wallRegistry() view returns (address)",
]);
const OPERATOR_ROLE = keccak256(toBytes("OPERATOR_ROLE"));
const ATTESTOR_ROLE = keccak256(toBytes("ATTESTOR_ROLE"));

/**
 * The on-chain half of the allowlist, run before each drain: every configured
 * address holds contract code and grants this operator the role its writes
 * need. A wrong address (an EOA, another project's contract, a stale proxy)
 * fails here instead of eating attempts or, worse, succeeding somewhere else.
 * Returns the problems found; empty means safe to submit.
 */
export async function verifyOutboxContracts(cfg: OutboxChainConfig, chainId: number = DEFAULT_CHAIN_ID): Promise<string[]> {
  const publicClient = publicClientFor(chainId);
  const account = await operatorAccount(cfg.signer, chainId);
  const checks: [string, Address | undefined, Hex[]][] = [
    ["ArtworkRegistry", cfg.addresses.artworkRegistry, [OPERATOR_ROLE]],
    ["RevenueDistributor", cfg.addresses.revenueDistributor, [OPERATOR_ROLE]],
    ["WallRegistry", cfg.addresses.wallRegistry, [OPERATOR_ROLE]],
    ["ExhibitionManager", cfg.addresses.exhibitionManager, [OPERATOR_ROLE, ATTESTOR_ROLE]],
  ];
  const problems: string[] = [];
  for (const [name, address, roles] of checks) {
    if (!address) continue;
    const code = await publicClient.getCode({ address });
    if (!code || code === "0x") {
      problems.push(`${name} at ${address} has no contract code`);
      continue;
    }
    for (const role of roles) {
      const ok = await publicClient.readContract({ address, abi: roleAbi, functionName: "hasRole", args: [role, account.address] });
      if (!ok) problems.push(`${name} at ${address} does not grant the operator ${role === OPERATOR_ROLE ? "OPERATOR_ROLE" : "ATTESTOR_ROLE"}`);
    }
  }
  // The contracts must point at each other as configured: a distributor or
  // exhibition manager wired to some other registry would record sales and
  // exhibitions against tokens and slots the app never wrote.
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const wiring: [string, Address | undefined, "artworkRegistry" | "wallRegistry", Address | undefined][] = [
    ["RevenueDistributor", cfg.addresses.revenueDistributor, "artworkRegistry", cfg.addresses.artworkRegistry],
    ["RevenueDistributor", cfg.addresses.revenueDistributor, "wallRegistry", cfg.addresses.wallRegistry],
    ["ExhibitionManager", cfg.addresses.exhibitionManager, "artworkRegistry", cfg.addresses.artworkRegistry],
    ["ExhibitionManager", cfg.addresses.exhibitionManager, "wallRegistry", cfg.addresses.wallRegistry],
  ];
  for (const [name, address, getter, expected] of wiring) {
    if (!address || !expected || problems.some((p) => p.startsWith(`${name} at`))) continue;
    const actual = await publicClient.readContract({ address, abi: wiringAbi, functionName: getter });
    if (!same(actual, expected)) problems.push(`${name}.${getter}() is ${actual}, not the configured ${expected}`);
  }
  return problems;
}

/** Kinds the drain may claim with this configuration. */
export const kindsFor = (cfg: OutboxChainConfig) => supportedKinds(cfg.addresses);

export async function operatorAccount(signer: OperatorSigner, chainId: number = DEFAULT_CHAIN_ID): Promise<LocalAccount> {
  if (signer.kind === "kms") return kmsAccount(awsKmsSigner(signer.keyId));
  if (chainId === 8453) throw new Error("Base mainnet requires CHAIN_OPERATOR_KMS_KEY_ID; a raw operator key is not allowed there");
  return privateKeyToAccount(signer.privateKey);
}

const registeredReadAbi = parseAbi([
  "struct Artwork { address owner; address royaltyReceiver; uint96 royaltyBps; bytes32 metadataHash; bytes32 nfcTagUidHash; uint64 registeredAt; bool exists; }",
  "struct OwnershipRecord { address owner; uint64 at; }",
  "function getArtwork(uint256 tokenId) view returns (Artwork)",
  "function ownershipHistory(uint256 tokenId) view returns (OwnershipRecord[])",
  "function metadataHistory(uint256 tokenId) view returns (bytes32[])",
]);

export async function viemOutboxChain(
  cfg: OutboxChainConfig,
  chainId: number = DEFAULT_CHAIN_ID,
): Promise<OutboxChain> {
  const publicClient = publicClientFor(chainId);
  const account = await operatorAccount(cfg.signer, chainId);
  const wallet = createWalletClient({ account, chain: chainFor(chainId), transport: resilientTransport(chainId) });

  return {
    async submit(row) {
      // §14: a lazy-mint registration is queued as a reference; its proof is read now
      // (NotReadyError until the day's root is anchored, which costs no attempt).
      const payload = row.kind === "artwork_register_proof" ? await resolveRegisterProof(row.payload) : row.payload;
      const call = prepareCall(row.kind, payload, cfg.addresses);
      assertWriteAllowed(call.address, cfg.allowed);
      try {
        // Simulate first: a contract that already has this id answers with its own
        // custom error, which is how a re-submission after a crash becomes a success.
        const { request } = await publicClient.simulateContract({
          account,
          address: call.address,
          abi: call.abi,
          functionName: call.functionName,
          args: call.args,
        } as never);
        return await wallet.writeContract(request as never);
      } catch (err) {
        if (isAlreadyApplied(err, call.alreadyAppliedErrors, call.alreadyAppliedWhen) || call.appliedByRevert?.(err)) {
          if (row.kind !== "artwork_register_proof") throw new AlreadyAppliedError();
          // Registered the plain way before this commitment existed: say how it differs.
          const p = payload as { tokenId: string; owner: string; metadataHash: string; royaltyReceiver: string; royaltyBps: number };
          const tokenId = BigInt(p.tokenId);
          const read = <T,>(functionName: string) =>
            publicClient.readContract({ address: call.address, abi: registeredReadAbi, functionName, args: [tokenId] } as never) as Promise<T>;
          const commitmentId = artworkRegisterProofRef.parse(row.payload).commitmentId;
          let mismatch: string | null;
          try {
            const [art, owners, metadata] = await Promise.all([
              read<{ royaltyReceiver: string; royaltyBps: bigint }>("getArtwork"),
              read<readonly { owner: string }[]>("ownershipHistory"),
              read<readonly string[]>("metadataHistory"),
            ]);
            mismatch = registeredMismatch(commitmentId, p, {
              firstOwner: owners[0]?.owner ?? "",
              firstMetadataHash: metadata[0] ?? "",
              royaltyReceiver: art.royaltyReceiver,
              royaltyBps: Number(art.royaltyBps),
            });
          } catch (readErr) {
            mismatch = `mint commitment ${commitmentId}: the token was already registered, and reading its record failed (${readErr instanceof Error ? readErr.message : String(readErr)}); compare it by hand`;
          }
          throw new AlreadyAppliedError(undefined, mismatch ?? undefined);
        }
        if (isDailyCapReached(err)) throw new DailyCapReachedError();
        throw err;
      }
    },
    async receipt(txHash) {
      try {
        const r = await publicClient.getTransactionReceipt({ hash: txHash as Hex });
        return { status: r.status, blockNumber: Number(r.blockNumber) };
      } catch (err) {
        if (err instanceof TransactionReceiptNotFoundError) return null;
        throw err;
      }
    },
    async blockNumber() {
      return Number(await publicClient.getBlockNumber());
    },
  };
}
