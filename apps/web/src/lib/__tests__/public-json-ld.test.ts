import { expect, test } from "vitest";

import { collectionJsonLd, exhibitionJsonLd } from "@/lib/public-json-ld";

const secret = { userId: "user_secret", ownerId: "owner_secret", wallSlotId: "slot_secret", pricePaise: 987654 };

test("exhibition JSON-LD carries public fields only", () => {
  const data = exhibitionJsonLd("exh_1", {
    ...secret,
    title: "Monsoon",
    description: "New work",
    artistName: "Asha",
    venue: "City Hall",
    startDate: "2026-12-01",
    endDate: null,
    artworks: [{ ...secret, imageUrl: "https://img.example/a.jpg" }],
  } as Parameters<typeof exhibitionJsonLd>[1]);
  expect(data).toMatchObject({ "@type": "ExhibitionEvent", name: "Monsoon", startDate: "2026-12-01", image: "https://img.example/a.jpg" });
  expect(data.url.endsWith("/exhibitions/exh_1")).toBe(true);
  expect(JSON.stringify(data)).not.toMatch(/secret|987654/);
});

test("collection JSON-LD carries public fields only", () => {
  const data = collectionJsonLd({ ...secret, slug: "blue", title: "Blue", description: null, thesis: "On blue", artworks: [] } as Parameters<typeof collectionJsonLd>[0]);
  expect(data).toMatchObject({ "@type": "CollectionPage", name: "Blue", description: "On blue" });
  expect(data.url.endsWith("/collections/blue")).toBe(true);
  expect(JSON.stringify(data)).not.toMatch(/secret|987654/);
});
