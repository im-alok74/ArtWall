import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";

import BuyerWalletPage from "@/app/orders/wallet/page";
import { actAs } from "@/test/db-setup";
import { makeUser, purgeTestData, q } from "@/test/fixtures";

// wagmi.ts throws at import without a project id; any value does for server rendering.
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ??= "test-project-id";
});
vi.mock("next/navigation", async (orig) => ({ ...(await orig<Record<string, unknown>>()), useRouter: () => ({ refresh: () => {} }) }));

/** The buyer's wallet screen against a real database: who sees it, and what it shows. */
describe("buyer wallet page", () => {
  afterAll(purgeTestData);

  it("shows the linked wallet shortened, or none; and a signed-out visitor is sent to sign in", async () => {
    const buyer = await makeUser(); // a plain buyer, no artist profile
    actAs(buyer);
    const none = renderToStaticMarkup(await BuyerWalletPage());
    expect(none).toContain("No wallet linked yet");
    expect(none).toContain("Optional.");

    const wallet = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
    await q(`update "user" set wallet_address = $2 where id = $1`, [buyer.id, wallet]);
    const linked = renderToStaticMarkup(await BuyerWalletPage());
    expect(linked).toContain("0xf39F...2266");
    expect(linked).not.toContain("No wallet linked yet");

    actAs(null);
    await expect(BuyerWalletPage()).rejects.toThrow(/NEXT_REDIRECT|sign-in/);
  });

  it("only the signed-in buyer's own wallet is shown", async () => {
    const others = await Promise.all([makeUser(), makeUser(), makeUser()]);
    const mine = await makeUser();
    await Promise.all(others.map((u, i) => q(`update "user" set wallet_address = $2 where id = $1`, [u.id, `0x70997970C51812dc3A010C7d01b50e0d17dc79C${i}`])));
    await q(`update "user" set wallet_address = $2 where id = $1`, [mine.id, "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]);
    actAs(mine);
    const html = renderToStaticMarkup(await BuyerWalletPage());
    expect(html).toContain("0x3C44...93BC"); // mine, by id: not whichever row sorts first
    expect(html).not.toContain("0x7099");
  });
});
