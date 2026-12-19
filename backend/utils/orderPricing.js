/**
 * Server-side order pricing.
 *
 * MONEY/SECURITY: prices, names and totals are always taken from the database.
 * Client-supplied unitPrice / subtotal / totalAmount values are ignored, so an
 * order cannot be placed (and paid for) at a price the customer made up.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LINES = 50;
const MAX_QTY = 100;
const VAT_RATE = 0.15; // South Africa

class PricingError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * @param db       pg client or pool
 * @param businessId
 * @param items    [{ menuItemId, quantity, customizations?, specialInstructions? }]
 * @returns { lines, subtotal }
 */
async function priceItemsFromMenu(db, businessId, items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new PricingError('Business ID and items are required');
  }
  if (items.length > MAX_LINES) {
    throw new PricingError(`An order can contain at most ${MAX_LINES} different items`);
  }

  const ids = [];
  for (const item of items) {
    const id = String(item?.menuItemId || '');
    const qty = Number(item?.quantity);
    if (!UUID_RE.test(id)) throw new PricingError('One of the items is not on this menu');
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      throw new PricingError(`Quantities must be whole numbers between 1 and ${MAX_QTY}`);
    }
    ids.push(id);
  }

  const result = await db.query(
    `SELECT id, title, description, price
       FROM menus
      WHERE id = ANY($1::uuid[]) AND business_id = $2 AND COALESCE(is_active, true) = true`,
    [ids, businessId]
  );
  const menu = new Map(result.rows.map(r => [r.id, r]));

  let subtotal = 0;
  const lines = items.map((item) => {
    const row = menu.get(String(item.menuItemId));
    if (!row) throw new PricingError('One of the items is no longer available. Please refresh your cart.');
    const unitPrice = round2(parseFloat(row.price) || 0);
    const quantity = Number(item.quantity);
    const totalPrice = round2(unitPrice * quantity);
    subtotal += totalPrice;
    return {
      menuItemId: row.id,
      itemName: row.title,
      name: row.title,
      description: row.description || null,
      quantity,
      unitPrice,
      totalPrice,
      customizations: Array.isArray(item.customizations) ? item.customizations.slice(0, 20) : [],
      specialInstructions: typeof item.specialInstructions === 'string' ? item.specialInstructions.slice(0, 500) : ''
    };
  });

  return { lines, subtotal: round2(subtotal) };
}

module.exports = { priceItemsFromMenu, PricingError, VAT_RATE, round2, UUID_RE };
