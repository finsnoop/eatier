/**
 * Delivery providers (management proposal slide 13: asset-light, partner-ready).
 *
 * Phase 1 ships 'merchant': the restaurant's own drivers, tracked through driver links.
 * A courier partner (Uber Direct, Picup, Pargo, ...) is added as one more entry with the
 * same shape, once Itiyum has a business account and API keys with that partner:
 *
 *   {
 *     id, label,
 *     isConfigured()                         → boolean (keys present)
 *     quote({ pickup, dropoff, orderValue }) → { fee, etaMinutes, quoteId }   courier cost in ZAR
 *     create({ delivery, order, quoteId })   → { providerReference, trackingUrl }
 *     cancel(providerReference)
 *     parseWebhook(req)                      → { providerReference, status, lat, lng } | null
 *   }
 *
 * fees.quote() uses the partner's quote as the courier fee (Itiyum's margin is added the
 * same way), tracking.open() records provider + provider_reference, and the partner's
 * webhook calls tracking.setStatus(..., { actor: 'provider' }).
 */
const PROVIDERS = {
  merchant: { id: 'merchant', label: 'Restaurant driver', isConfigured: () => true }
};

function available() {
  return Object.values(PROVIDERS).filter((p) => p.isConfigured()).map(({ id, label }) => ({ id, label }));
}

module.exports = { PROVIDERS, available };
