// Read-only release check. Requires Node 18+.
const { AD_SPACES } = require('../backend/services/adSpaceRegistry');

async function get(endpoint) {
  const response = await fetch('https://itiyum.com/api/ads/' + endpoint, {
    headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(endpoint + ' returned HTTP ' + response.status);
  return response.json();
}

async function check() {
  const [{ tiers }, { placements }] = await Promise.all([get('tiers'), get('placements')]);
  const errors = [];
  for (const name of ['basic', 'standard', 'premium', 'featured']) {
    const tier = tiers.find(t => t.name === name);
    if (!tier) {
      errors.push('Missing tier ' + name);
      continue;
    }
    const rows = placements.filter(row => row.tier_id === tier.id);
    console.log(name, rows.length, 'placements');
    if (rows.length !== 11 || Number(tier.placement_count) !== 11) errors.push(name + ' requires 11 placements');
    for (const [key, space] of Object.entries(AD_SPACES)) {
      const matches = rows.filter(row => space.positions.includes(row.position) &&
        (space.pageLocation === 'any' || row.page_location === space.pageLocation));
      const slot = matches[0];
      if (matches.length !== 1 || slot.width !== space.width || slot.height !== space.height) {
        errors.push(name + ' needs one ' + key + ' at ' + space.width + 'x' + space.height);
        continue;
      }
      for (const period of ['daily', 'weekly', 'monthly']) {
        const price = Number(slot['price_' + period]);
        if (!Number.isFinite(price) || price <= 0 ||
            (key === 'header_banner' && price !== 1.5 * tier['base_price_' + period])) {
          errors.push([name, key, period, 'invalid price'].join(' '));
        }
      }
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('All 44 live catalogue entries passed');
}

check().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
