/**
 * Loads every module that registers payment-purpose handlers with the orchestrator
 * (order payments, booking deposits, invoices, advertising, card setup).
 * Required once by the payments routes and the billing job.
 */
require('./orderPayments');
for (const mod of ['../finance/billing', '../revenue/bookingFees', '../revenue/advertising']) {
  try { require(mod); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND' || !String(e.message).includes(mod.split('/').pop())) throw e; }
}
