// Amounts are integers, in cents.
export function orderTotal({ items, shipping = 0 }) {
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  return { subtotal, discount: 0, shipping, total: subtotal + shipping };
}
