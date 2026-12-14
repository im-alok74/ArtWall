import { describe, expect, it } from "vitest";

import { formatRang, payoutStatusLabel, rangToPaise, withdrawSchema } from "@/features/rang/rang";

describe("Rang amounts (1 Rang = ₹1, kept in paise)", () => {
  it("formats paise as Rang with two decimals and Indian grouping", () => {
    expect(formatRang(0)).toBe("0.00 Rang");
    expect(formatRang(5)).toBe("0.05 Rang");
    expect(formatRang(123_456_78)).toBe("1,23,456.78 Rang");
    expect(formatRang(-150)).toBe("-1.50 Rang");
  });
  it("reads what a person types, exactly", () => {
    expect(rangToPaise("500")).toBe(50_000);
    expect(rangToPaise("500.5")).toBe(50_050);
    expect(rangToPaise(" 1,234.56 ")).toBe(123_456);
    for (const bad of ["", "-5", "1.234", "abc", "1e3"]) expect(() => rangToPaise(bad)).toThrow();
  });
  it("the smallest withdrawal is 1 Rang", () => {
    expect(withdrawSchema.safeParse({ amountPaise: 99 }).success).toBe(false);
    expect(withdrawSchema.safeParse({ amountPaise: 100 }).success).toBe(true);
    expect(withdrawSchema.safeParse({ amountPaise: 100.5 }).success).toBe(false);
  });
});

describe("payoutStatusLabel", () => {
  it("tells Rang credits apart from bank payments", () => {
    expect(payoutStatusLabel("paid", "rang", null)).toBe("Credited as Rang");
    expect(payoutStatusLabel("paid", "bank", "UTR1")).toBe("Paid by bank · UTR1");
    expect(payoutStatusLabel("paid", null, "UTR2")).toBe("Paid by bank · UTR2");
    expect(payoutStatusLabel("owed", null, null)).toBe("Owed");
  });
});
