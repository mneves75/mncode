import assert from "node:assert/strict";
import { test } from "node:test";

import { orderTotal } from "../src/order.js";

test("adds items and shipping", () => {
  const total = orderTotal({
    items: [{ name: "Camiseta Aurora", kind: "product", price: 8000, quantity: 2 }],
    shipping: 1500,
  });

  assert.deepEqual(total, { subtotal: 16000, discount: 0, shipping: 1500, total: 17500 });
});
