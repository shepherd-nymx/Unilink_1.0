type Coordinate = number | string | null;
export type ReportShop = { name: string; latitude: Coordinate; longitude: Coordinate };
export type ReportProduct = { id: string; name: string; stock: number; category: string | null };
export type ReportOrder = {
  customer_id: string | null;
  total_amount: number;
  delivery_fee: number;
  ecocash_fee_amount: number | null;
  delivery_latitude: Coordinate;
  delivery_longitude: Coordinate;
  products: unknown;
};

const DAY = 86_400_000;
const dateLabel = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Africa/Harare' });
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const htmlEscape = (input: string) => input.replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]!);

export const analyticsUrl = 'https://unilinkbase.com/shop/dashboard?tab=analytics';
export const reportDate = (week: string, days = 0) =>
  new Date(new Date(week + 'T00:00:00+02:00').getTime() + days * DAY);

function productSales(orders: ReportOrder[]) {
  const sold = new Map<string, { name: string; units: number }>();
  for (const { products } of orders) {
    if (!Array.isArray(products)) continue;
    for (const item of products) {
      if (!item || typeof item !== 'object') continue;
      const { id, name, qty } = item;
      if (typeof id !== 'string' || typeof name !== 'string') continue;
      const units = Number(qty);
      if (!Number.isSafeInteger(units) || units <= 0) continue;
      sold.set(id, { name, units: (sold.get(id)?.units ?? 0) + units });
    }
  }
  return sold;
}

function coverageSuggestion(shop: ReportShop, orders: ReportOrder[]) {
  const areas = new Map<string, { count: number; customers: Set<string>; lat: number; lng: number }>();
  for (const order of orders) {
    if (!order.customer_id || order.delivery_latitude == null || order.delivery_longitude == null) continue;
    const lat = Number(order.delivery_latitude);
    const lng = Number(order.delivery_longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    // Round down to a roughly 2 km grid, and only show results shared by at least three buyers.
    const row = Math.floor(lat * 50), column = Math.floor(lng * 50);
    const key = row + ':' + column;
    const area = areas.get(key) ?? { count: 0, customers: new Set(), lat: (row + 0.5) / 50, lng: (column + 0.5) / 50 };
    area.count++;
    area.customers.add(order.customer_id);
    areas.set(key, area);
  }
  const area = [...areas.values()].filter(a => a.customers.size >= 3).sort((a, b) => b.count - a.count)[0];
  if (!area) return 'There were too few deliveries to distinct customers in the same area to suggest expanding coverage this week.';
  if (shop.latitude == null || shop.longitude == null) {
    return 'Add your shop map pin so UniLink can compare delivery demand with your shop location.';
  }
  const dy = (area.lat - Number(shop.latitude)) * 111;
  const dx = (area.lng - Number(shop.longitude)) * 111 * Math.cos(Number(shop.latitude) * Math.PI / 180);
  const distance = Math.hypot(dx, dy);
  if (!Number.isFinite(distance) || distance < 2) {
    return `${area.count} deliveries went to a nearby area. Prioritise reliable stock and delivery there before expanding further.`;
  }
  const directions = ['east', 'northeast', 'north', 'northwest', 'west', 'southwest', 'south', 'southeast'];
  const angle = Math.round(Math.atan2(dy, dx) * 4 / Math.PI);
  const direction = directions[(angle + 8) % 8];
  return `${area.count} deliveries clustered roughly ${Math.round(distance)} km ${direction} of your shop. Consider testing a larger delivery window or a pickup point in that area before committing to a new location.`;
}

export function renderReport(shop: ReportShop, week: string, orders: ReportOrder[], previous: ReportOrder[], products: ReportProduct[]) {
  const sales = (rows: ReportOrder[]) => rows.reduce((sum, order) => sum + Math.max(0,
    Number(order.total_amount) - Number(order.delivery_fee) - Number(order.ecocash_fee_amount ?? 0),
  ), 0);
  const sold = productSales(orders);
  const top = [...sold.values()].sort((a, b) => b.units - a.units || a.name.localeCompare(b.name)).slice(0, 5);
  const stock = products
    .map(product => ({ ...product, units: sold.get(product.id)?.units ?? 0 }))
    .filter(product => product.units > 0 && product.stock <= product.units)
    .sort((a, b) => a.stock - b.stock || b.units - a.units).slice(0, 5);
  const categorySales = new Map<string, number>();
  for (const product of products) {
    const category = product.category?.trim();
    const units = sold.get(product.id)?.units ?? 0;
    if (category && units) categorySales.set(category, (categorySales.get(category) ?? 0) + units);
  }
  const category = [...categorySales].sort((a, b) => b[1] - a[1])[0]?.[0];
  const period = `${dateLabel.format(reportDate(week))} – ${dateLabel.format(reportDate(week, 6))}`;
  const sections = [
    { title: 'Sales', lines: [
      `${orders.length} delivered orders and ${money.format(sales(orders))} in product sales, excluding delivery and EcoCash fees.`,
      `Previous week: ${previous.length} delivered orders and ${money.format(sales(previous))} in product sales.`,
    ] },
    { title: 'Best sellers', lines: top.length ? top.map(p => `${p.name} · ${p.units} sold`) : ['No delivered product sales recorded this week.'] },
    { title: 'Stock and product suggestions', lines: [
      ...(stock.length ? stock.map(p => `${p.name} · ${p.stock} in stock, ${p.units} sold. Check whether to restock.`)
        : ['No tracked best sellers are running low based on this week’s recorded sales.']),
      category ? `Consider testing one new size, variant or complementary item in ${category}, your best-selling category by units.`
        : 'Keep listings, prices and stock counts current so future reports can identify products to add.',
    ] },
    { title: 'Delivery coverage', lines: [coverageSuggestion(shop, orders)] },
  ];
  const title = 'Your UniLink weekly shop report';
  const intro = `${shop.name} · ${period}`;
  const text = [title, intro, ...sections.map(s => [s.title, ...s.lines].join('\n')), `Open shop analytics: ${analyticsUrl}`].join('\n\n');
  const html = `<main style="font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#16304a;line-height:1.5"><h1 style="font-size:24px">${title}</h1><p>${htmlEscape(intro)}</p>${sections.map(s => `<h2 style="font-size:18px">${s.title}</h2><ul>${s.lines.map(line => `<li>${htmlEscape(line)}</li>`).join('')}</ul>`).join('')}<p><a href="${analyticsUrl}">Open shop analytics</a></p></main>`;
  return { subject: title, text, html };
}
