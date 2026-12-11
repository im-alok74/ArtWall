import "server-only";

import { parseAbi, type Address } from "viem";

import { publicClientFor, DEFAULT_CHAIN_ID } from "@/lib/blockchain/chain";
import { CONTRACT_ENV, type ContractName } from "@/features/blockchain/contract-allowlist";

const statusAbi = parseAbi(["function paused() view returns (bool)", "function dailyWriteCap() view returns (uint256)"]);

export interface ContractStatus {
  name: ContractName;
  address: string;
  paused: boolean | null; // null = could not read
  dailyWriteCap: string | null;
}

/**
 * Read-only: is each configured contract paused on chain, and what is its
 * §118 daily write cap. Shown next to the app's own pause switch; changing
 * either is the Safe's job (pause(), setDailyWriteCap()).
 */
export async function readContractStatuses(env: Readonly<Record<string, string | undefined>> = process.env): Promise<ContractStatus[]> {
  const entries = (Object.entries(CONTRACT_ENV) as [ContractName, string][]).filter(([, key]) => /^0x[0-9a-fA-F]{40}$/.test(env[key] ?? ""));
  if (entries.length === 0) return [];
  const client = publicClientFor(DEFAULT_CHAIN_ID);
  return Promise.all(
    entries.map(async ([name, key]) => {
      const address = env[key] as Address;
      const read = async <T,>(fn: () => Promise<T>) => {
        try {
          return await fn();
        } catch {
          return null;
        }
      };
      const paused = await read(() => client.readContract({ address, abi: statusAbi, functionName: "paused" }));
      const cap = await read(() => client.readContract({ address, abi: statusAbi, functionName: "dailyWriteCap" }));
      return { name, address, paused, dailyWriteCap: cap === null ? null : cap.toString() };
    }),
  );
}
