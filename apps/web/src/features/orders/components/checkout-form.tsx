"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { formatRang } from "@/features/rang/rang";

import {
  cancelCheckout,
  getCheckoutStatus,
  placeCheckout,
  resumeCheckout,
  verifyCheckoutPayment,
  type CheckoutStart,
} from "@/features/orders/actions/checkout";

type RazorpayResponse = { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string };
type RazorpayCtor = new (options: Record<string, unknown>) => {
  open(): void;
  on(event: "payment.failed", cb: (r: { error?: { description?: string } }) => void): void;
};
const razorpay = () => (window as unknown as { Razorpay?: RazorpayCtor }).Razorpay;

function loadCheckout(): Promise<void> {
  if (razorpay()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Could not load Razorpay Checkout."));
    document.body.appendChild(s);
  });
}

type Phase =
  | { kind: "idle" }
  | { kind: "busy"; message: string }
  | { kind: "retry"; message: string }
  | { kind: "confirming"; message: string }
  /** The order itself is over (expired, cancelled): paying again here is impossible. */
  | { kind: "closed"; message: string };

const FIELD = "studio-input w-full";

/** The Razorpay window for an order the server has already created, and the wait for "paid". */
function useRazorpayPayment() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const inFlightRef = useRef(false);

  async function waitForPaid(orderId: string, orderNumber: string) {
    setPhase({ kind: "confirming", message: "Payment received. Confirming your order. Don't pay again; this updates by itself." });
    for (let i = 0; i < 40; i++) {
      const s = await getCheckoutStatus({ orderId }).catch(() => null);
      if (s?.ok && s.data.status === "paid") return router.push(`/orders/${orderNumber}`);
      if (s?.ok && s.data.status !== "pending_payment") {
        setPhase({ kind: "closed", message: `This order is ${s.data.status} and was not confirmed. If money left your account it is refunded automatically.` });
        return;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    setPhase({ kind: "confirming", message: "Your payment is still being confirmed. You don't need to pay again. Check your orders page in a few minutes; if it isn't confirmed it is refunded automatically." });
  }

  async function collect(o: CheckoutStart, prefill: { name: string; email: string; contact: string }) {
    if (o.status === "paid") return router.push(`/orders/${o.orderNumber}`);
    if (!o.keyId || !o.providerOrderId) throw new Error("Payments are misconfigured.");

    await loadCheckout();
    setPhase({ kind: "busy", message: "Complete the payment in the Razorpay window…" });
    let handled = false;
    const Rz = razorpay()!;
    const rzp = new Rz({
      key: o.keyId,
      order_id: o.providerOrderId,
      amount: o.amountPaise,
      currency: o.currency,
      name: "ArtWall",
      description: `Order ${o.orderNumber}`,
      prefill,
      handler: async (response: RazorpayResponse) => {
        handled = true;
        setPhase({ kind: "busy", message: "Confirming your payment…" });
        const v = await verifyCheckoutPayment(response).catch(() => null);
        if (v?.ok && v.data.status === "paid") return router.push(`/orders/${o.orderNumber}`);
        await waitForPaid(o.orderId, o.orderNumber);
      },
      modal: {
        ondismiss: () => {
          if (handled) return;
          inFlightRef.current = false;
          setPhase({ kind: "retry", message: "Payment cancelled. Your works are held for a short while; you can try again." });
        },
      },
    });
    rzp.on("payment.failed", (r) =>
      setPhase({ kind: "busy", message: `Payment failed${r.error?.description ? `: ${r.error.description}` : ""}. Try another method in the Razorpay window, or close it.` })
    );
    rzp.open();
  }

  /** Cancel the unpaid order; stays put and says why if the server refuses. */
  async function cancel(orderId: string, then: () => void) {
    const r = await cancelCheckout({ orderId }).catch(() => null);
    if (r?.ok) return then();
    setPhase({ kind: "retry", message: r ? r.error : "We couldn't cancel that just now. Please try again." });
  }

  const locked = phase.kind === "busy" || phase.kind === "confirming" || phase.kind === "closed";
  return { phase, setPhase, inFlightRef, collect, cancel, locked };
}

function PhaseMessage({ phase }: { phase: Phase }) {
  const bad = phase.kind === "retry" || phase.kind === "closed";
  return (
    <p
      role={bad ? "alert" : "status"}
      aria-live={bad ? "assertive" : "polite"}
      className={`mt-3 text-sm ${phase.kind === "idle" ? "sr-only" : ""} ${bad ? "text-destructive" : "text-ink-muted"}`}
    >
      {phase.kind === "idle" ? "" : phase.message}
    </p>
  );
}

/**
 * Address + pay. The server creates the order and prices it from the database;
 * this form sends only the address and a per-page idempotency key. The order
 * only reads "paid" after the server says so (verify, or the webhook).
 */
export function CheckoutForm({
  prefillName,
  prefillEmail,
  onlyArtworkId = null,
  offerId = null,
  rangBalancePaise = 0,
  totalPaise = 0,
}: {
  prefillName: string;
  prefillEmail: string;
  /** 0115: the buyer's Rang balance; when it covers the total they can pay with Rang (1 Rang = ₹1). */
  rangBalancePaise?: number;
  totalPaise?: number;
  onlyArtworkId?: string | null;
  /** Pay for an accepted offer; the server takes the price from the offer. */
  offerId?: string | null;
}) {
  const router = useRouter();
  const { phase, setPhase, inFlightRef, collect, cancel, locked } = useRazorpayPayment();
  const idempotencyKey = useRef(crypto.randomUUID());
  const [openOrderId, setOpenOrderId] = useState<string | null>(null);

  const canPayWithRang = !offerId && totalPaise > 0 && rangBalancePaise >= totalPaise;

  async function pay(form: HTMLFormElement, payWith: "razorpay" | "rang" = "razorpay") {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const f = new FormData(form);
    const address = Object.fromEntries(["name", "phone", "line1", "line2", "city", "state", "pincode"].map((k) => [k, String(f.get(k) ?? "")]));
    setPhase({ kind: "busy", message: "Creating your order…" });
    let created = false;
    try {
      const started = await placeCheckout({ address, idempotencyKey: idempotencyKey.current, onlyArtworkId, offerId, payWith });
      if (!started.ok) {
        setPhase({ kind: "retry", message: started.error });
        idempotencyKey.current = crypto.randomUUID(); // a failed attempt must not pin the next one to it
        inFlightRef.current = false;
        return;
      }
      created = true;
      if (started.data.status === "paid") return router.push(`/orders/${started.data.orderNumber}`);
      setOpenOrderId(started.data.orderId);
      await collect(started.data, { name: prefillName, email: prefillEmail, contact: address.phone });
    } catch (error) {
      inFlightRef.current = false;
      // Once the order exists it holds the works, so a retry must reuse it: a
      // new key would collide with our own hold.
      if (!created) idempotencyKey.current = crypto.randomUUID();
      setPhase({ kind: "retry", message: error instanceof Error ? error.message : "Could not start payment." });
    }
  }

  return (
    <form
      className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void pay(e.currentTarget);
      }}
    >
      <h2 className="font-heading text-card sm:col-span-2">Shipping address (India)</h2>
      <label className="text-sm">
        Full name
        <input name="name" required defaultValue={prefillName} className={FIELD} autoComplete="name" />
      </label>
      <label className="text-sm">
        Mobile number
        <input name="phone" required inputMode="tel" className={FIELD} autoComplete="tel" placeholder="98765 43210" />
      </label>
      <label className="text-sm sm:col-span-2">
        Address line 1
        <input name="line1" required className={FIELD} autoComplete="address-line1" />
      </label>
      <label className="text-sm sm:col-span-2">
        Address line 2 (optional)
        <input name="line2" className={FIELD} autoComplete="address-line2" />
      </label>
      <label className="text-sm">
        City
        <input name="city" required className={FIELD} autoComplete="address-level2" />
      </label>
      <label className="text-sm">
        State
        <input name="state" required className={FIELD} autoComplete="address-level1" />
      </label>
      <label className="text-sm">
        PIN code
        <input name="pincode" required inputMode="numeric" maxLength={6} className={FIELD} autoComplete="postal-code" />
      </label>
      <div className="sm:col-span-2">
        <button type="submit" disabled={locked} aria-busy={locked} className="studio-button" data-testid="pay-button">
          {phase.kind === "retry" ? "Try again · Pay now" : "Pay now"}
        </button>
        {canPayWithRang && (
          <button
            type="button"
            disabled={locked}
            className="studio-button ml-3"
            data-testid="pay-with-rang"
            onClick={(e) => {
              const form = e.currentTarget.form;
              if (form && form.reportValidity()) void pay(form, "rang");
            }}
          >
            Pay with Rang ({formatRang(totalPaise)})
          </button>
        )}
        {phase.kind === "retry" && openOrderId && (
          <button
            type="button"
            className="text-ink-muted ml-4 text-sm underline"
            onClick={() => cancel(openOrderId, () => router.push("/cart"))}
          >
            Cancel this checkout
          </button>
        )}
        <PhaseMessage phase={phase} />
      </div>
    </form>
  );
}

/** Resume or cancel an unpaid order from its own page. */
export function PendingOrderActions({
  orderId,
  payable,
  prefillName,
  prefillEmail,
}: {
  orderId: string;
  payable: boolean;
  prefillName: string;
  prefillEmail: string;
}) {
  const router = useRouter();
  const { phase, setPhase, inFlightRef, collect, cancel, locked } = useRazorpayPayment();

  async function resume() {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setPhase({ kind: "busy", message: "Reopening payment…" });
    try {
      const r = await resumeCheckout({ orderId });
      if (!r.ok) throw new Error(r.error);
      await collect(r.data, { name: prefillName, email: prefillEmail, contact: r.data.phone });
    } catch (error) {
      inFlightRef.current = false;
      setPhase({ kind: "retry", message: error instanceof Error ? error.message : "Could not start payment." });
    }
  }

  return (
    <div className="mt-6" data-testid="pending-order">
      <p className="text-sm">
        {payable
          ? "This order is not paid yet. The works are held for you for a short while."
          : "The payment window for this order has closed. Cancel it to put the works back on sale."}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        {payable && (
          <button type="button" disabled={locked} className="studio-button" onClick={resume}>
            Resume payment
          </button>
        )}
        <button
          type="button"
          disabled={locked}
          className="text-ink-muted text-sm underline"
          onClick={() => {
            if (window.confirm("Cancel this unpaid order?")) void cancel(orderId, () => router.refresh());
          }}
        >
          Cancel order
        </button>
      </div>
      <PhaseMessage phase={phase} />
    </div>
  );
}
