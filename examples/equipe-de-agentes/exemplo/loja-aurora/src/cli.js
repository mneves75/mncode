// npm run total -- A-1041 [CUPOM]
import { readFileSync } from "node:fs";

import { orderTotal } from "./order.js";

const [id, coupon] = process.argv.slice(2);
const orders = JSON.parse(readFileSync(new URL("../data/orders.json", import.meta.url), "utf8"));
const order = orders.find((candidate) => candidate.id === id);
if (order === undefined) {
  console.error(`Pedido não encontrado: ${id ?? "(vazio)"}`);
  process.exit(1);
}
console.log(orderTotal({ ...order, coupon }));
