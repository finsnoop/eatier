/**
 * Loads every module that registers payment-purpose handlers with the orchestrator
 * (order payments, booking deposits, invoices, advertising).
 * Required once by the payments routes and the billing job.
 */
require('./orderPayments');
require('../finance/billing');
require('../revenue/bookingFees');
require('../revenue/advertising');
