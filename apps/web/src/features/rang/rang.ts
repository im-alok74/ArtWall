import { z } from "zod";

/**
 * Rang (रंग, "colour"): ArtWall's in-app token. 1 Rang = ₹1, kept in paise so a
 * balance like 1,234.56 Rang is exact. Earners get their earnings as Rang and
 * can withdraw them to a bank or spend them on ArtWall (Alok, 2026-12-11).
 * Pure: names, formatting, schemas.
 */
export const RANG_NAME = "Rang";
export const PAISE_PER_RANG = 100;

/** "1,234.56 Rang". Display only: amounts are always integer paise underneath. */
export function formatRang(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(paise);
  const whole = Math.floor(abs / PAISE_PER_RANG);
  const frac = String(abs % PAISE_PER_RANG).padStart(2, "0");
  return `${sign}${new Intl.NumberFormat("en-IN").format(whole)}.${frac} ${RANG_NAME}`;
}

/** Whole or two-decimal Rang typed by a person, to paise. Refuses anything else. */
export function rangToPaise(input: string): number {
  const t = input.trim().replace(/,/g, "");
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) throw new RangeError("Enter an amount like 500 or 500.50.");
  return Number(m[1]) * PAISE_PER_RANG + Number((m[2] ?? "").padEnd(2, "0"));
}

export const ENTRY_LABEL: Record<string, string> = {
  earning: "Earned",
  withdrawal: "Withdrawal to bank",
  withdrawal_reversed: "Withdrawal returned",
  spend: "Spent on ArtWall",
  spend_refunded: "Refund",
};

const id = z.string().trim().min(1).max(64);
export const withdrawSchema = z.object({ amountPaise: z.number().int().min(PAISE_PER_RANG, "The smallest withdrawal is 1 Rang.") });
export const payWithdrawalSchema = z.object({ withdrawalId: id, utr: z.string().trim().min(6, "Enter the bank reference (UTR).").max(64) });
export const rejectWithdrawalSchema = z.object({ withdrawalId: id, note: z.string().trim().min(5, "Say why, in a few words.").max(500) });

/** How Finance's payouts list describes a payout's state. */
export function payoutStatusLabel(status: string, settledVia: string | null, utr: string | null): string {
  if (status === "paid" && settledVia === "rang") return "Credited as Rang";
  if (status === "paid") return utr ? `Paid by bank · ${utr}` : "Paid by bank";
  if (status === "owed") return "Owed";
  if (status === "held") return "Held";
  return status;
}
