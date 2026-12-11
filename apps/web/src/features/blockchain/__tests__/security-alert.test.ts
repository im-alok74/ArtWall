import { describe, expect, it } from "vitest";
import { keccak256, toBytes } from "viem";

import { alertableSecurityEvents, describeSecurityEvent, roleName, securityAlert } from "../security-alert";
import type { SecurityEvent } from "../indexer-core";

const e = (name: SecurityEvent["name"], args: Record<string, string> = {}, logIndex = 0): SecurityEvent => ({
  name, contract: "ArtworkRegistry", address: "0x1111111111111111111111111111111111111111", txHash: "0xaa", logIndex, blockNumber: 42, args,
});

describe("security alerts", () => {
  it("names our roles and leaves unknown hashes as they are", () => {
    expect(roleName(`0x${"0".repeat(64)}`)).toBe("DEFAULT_ADMIN_ROLE");
    expect(roleName(keccak256(toBytes("OPERATOR_ROLE")))).toBe("OPERATOR_ROLE");
    expect(roleName("0xdead")).toBe("0xdead");
  });

  it("describes a role grant with who, to whom and where", () => {
    const line = describeSecurityEvent(e("RoleGranted", { role: keccak256(toBytes("PAUSER_ROLE")), account: "0xacc", sender: "0xsafe" }));
    expect(line).toBe("PAUSER_ROLE granted to 0xacc by 0xsafe on ArtworkRegistry (block 42, tx 0xaa)");
    expect(describeSecurityEvent(e("UpgradeScheduled", { implementation: "0ximpl", readyAt: "0" }))).toContain("1970-01-01T00:00:00.000Z");
  });

  it("raises nothing for no events and one alert keyed by the first event otherwise", () => {
    expect(securityAlert([])).toBeNull();
    const a = securityAlert([e("Paused", { account: "0xp" }, 3), e("Unpaused", { account: "0xp" }, 4)])!;
    expect(a.key).toBe("chain-indexer.security:0xaa:3");
    expect(a.subject).toBe("Contract control changed on chain (2)");
    expect(a.body).toContain("- Paused by 0xp");
    expect(a.body).toContain("- Unpaused by 0xp");
  });

  it("lists at most 20 lines and counts the rest", () => {
    const many = Array.from({ length: 25 }, (_, i) => e("DailyWriteCapUpdated", { cap: String(i) }, i));
    const body = securityAlert(many)!.body;
    expect(body.split("\n").filter((l) => l.startsWith("- Daily write cap"))).toHaveLength(20);
    expect(body).toContain("and 5 more in chain_security_events");
  });

  it("alerts on a Merkle root the app did not post, and on wall payee changes", () => {
    const ours = `0x${"aa".repeat(32)}`;
    const theirs = `0x${"bb".repeat(32)}`;
    const events = [
      e("RootPosted", { root: ours.toUpperCase().replace("0X", "0x"), dayIndex: "1", leafCount: "3" }, 1),
      e("RootPosted", { root: theirs, dayIndex: "1", leafCount: "1" }, 2),
      e("RootCommitted", { root: ours }, 3),
      e("SlotOwnerUpdated", { slotId: "7", from: "0xa", to: "0xb" }, 4),
      e("SlotRevenueShareUpdated", { slotId: "7", revenueShareBps: "5000" }, 5),
    ];
    const left = alertableSecurityEvents(events, new Set([ours]));
    expect(left.map((x) => x.logIndex)).toEqual([2, 4, 5]);
    const body = securityAlert(left)!.body;
    expect(body).toContain(`Merkle root ${theirs}`);
    expect(body).toContain("Wall slot 7 owner changed from 0xa to 0xb");
    expect(body).toContain("revenue share set to 5000 bps");
  });
});
