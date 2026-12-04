import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import {
  createWalletLinkChallenge,
  verifyWalletLinkSignature,
} from "@/lib/blockchain/wallet-link";

/**
 * BC-2.11: SIWE-style wallet linking. These tests sign the real challenge
 * message with a real secp256k1 key (viem's local account signer) and
 * verify end-to-end — not mocked — that only a signature from the actual
 * wallet, over the exact issued challenge, within its validity window,
 * succeeds.
 */
describe("wallet-link (BC-2.11)", () => {
  // The nonce signer fails closed with no server secret set, so these tests
  // supply one rather than relying on a built-in default.
  beforeAll(() => {
    process.env.SERVER_SECRET = "test-server-secret-32-characters!";
  });
  afterAll(() => {
    delete process.env.SERVER_SECRET;
  });

  const account = privateKeyToAccount(generatePrivateKey());
  const impostor = privateKeyToAccount(generatePrivateKey());
  const userId = "user_123";

  it("accepts a real signature from the claimed wallet over its own challenge", async () => {
    const challenge = createWalletLinkChallenge(userId, account.address);
    const signature = await account.signMessage({ message: challenge.message });

    const verdict = await verifyWalletLinkSignature({
      userId,
      walletAddress: account.address,
      nonce: challenge.nonce,
      expiresAt: challenge.expiresAt,
      signature,
    });
    expect(verdict.ok).toBe(true);
  });

  it("rejects a signature from a different wallet than the one claimed", async () => {
    const challenge = createWalletLinkChallenge(userId, account.address);
    // The impostor signs the exact same challenge text, but is not the
    // wallet the challenge (and the DB write) claims to be proving.
    const signature = await impostor.signMessage({ message: challenge.message });

    const verdict = await verifyWalletLinkSignature({
      userId,
      walletAddress: account.address,
      nonce: challenge.nonce,
      expiresAt: challenge.expiresAt,
      signature,
    });
    expect(verdict.ok).toBe(false);
  });

  it("rejects an expired challenge even with a valid signature", async () => {
    const challenge = createWalletLinkChallenge(userId, account.address);
    const signature = await account.signMessage({ message: challenge.message });

    const verdict = await verifyWalletLinkSignature({
      userId,
      walletAddress: account.address,
      nonce: challenge.nonce,
      expiresAt: Date.now() - 1, // already expired
      signature,
    });
    expect(verdict.ok).toBe(false);
  });

  it("rejects a nonce replayed against a different wallet address", async () => {
    const challenge = createWalletLinkChallenge(userId, account.address);
    const signature = await account.signMessage({ message: challenge.message });

    // Same nonce/signature, but claiming it proves ownership of a
    // DIFFERENT wallet address than the one the challenge was issued for.
    const verdict = await verifyWalletLinkSignature({
      userId,
      walletAddress: impostor.address,
      nonce: challenge.nonce,
      expiresAt: challenge.expiresAt,
      signature,
    });
    expect(verdict.ok).toBe(false);
  });

  it("rejects a nonce replayed against a different user id", async () => {
    const challenge = createWalletLinkChallenge(userId, account.address);
    const signature = await account.signMessage({ message: challenge.message });

    const verdict = await verifyWalletLinkSignature({
      userId: "user_456", // a different account trying to reuse the same challenge
      walletAddress: account.address,
      nonce: challenge.nonce,
      expiresAt: challenge.expiresAt,
      signature,
    });
    expect(verdict.ok).toBe(false);
  });

  it("rejects a tampered expiresAt (nonce no longer matches)", async () => {
    const challenge = createWalletLinkChallenge(userId, account.address);
    const signature = await account.signMessage({ message: challenge.message });

    const verdict = await verifyWalletLinkSignature({
      userId,
      walletAddress: account.address,
      nonce: challenge.nonce,
      expiresAt: challenge.expiresAt + 60_000, // tries to extend validity
      signature,
    });
    expect(verdict.ok).toBe(false);
  });
});

/**
 * The nonce is only unforgeable while its signing key is secret. The previous
 * implementation resolved that key as SERVER_SECRET ?? BETTER_AUTH_SECRET ?? a
 * string literal, so a deployment with neither variable set signed nonces with
 * a constant published in this repo - enough for anyone to issue a valid
 * challenge and link a wallet to a stranger's account.
 */
describe("wallet-link nonce signing key", () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const saved = {
    server: process.env.SERVER_SECRET,
    legacy: process.env.BETTER_AUTH_SECRET,
  };

  afterAll(() => {
    if (saved.server === undefined) delete process.env.SERVER_SECRET;
    else process.env.SERVER_SECRET = saved.server;
    if (saved.legacy === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = saved.legacy;
  });

  it("refuses to issue a challenge when no server secret is set", () => {
    delete process.env.SERVER_SECRET;
    delete process.env.BETTER_AUTH_SECRET;
    expect(() => createWalletLinkChallenge("user_1", account.address)).toThrow(
      /SERVER_SECRET/
    );
  });

  it("still honours the legacy BETTER_AUTH_SECRET, so existing deployments keep working", () => {
    delete process.env.SERVER_SECRET;
    process.env.BETTER_AUTH_SECRET = "l".repeat(32);
    expect(createWalletLinkChallenge("user_1", account.address).nonce).toMatch(
      /^[0-9a-f]{64}$/
    );
  });

  it("derives a different nonce from a different secret", () => {
    delete process.env.BETTER_AUTH_SECRET;
    process.env.SERVER_SECRET = "secret-one-32-characters-long!!!!";
    const first = createWalletLinkChallenge("user_1", account.address);
    process.env.SERVER_SECRET = "secret-two-32-characters-long!!!!";
    const second = createWalletLinkChallenge("user_1", account.address);
    // Same user and wallet; only the key changed. Equal nonces would mean the
    // key is not actually keying the HMAC.
    expect(first.nonce).not.toBe(second.nonce);
  });
});
