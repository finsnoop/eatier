import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import { apiError } from '../../../core/services/plan-features.service';
import { money, openHtml } from '../../../core/services/merchant-money.service';

type Tab = 'overview' | 'accounts' | 'invoices' | 'payments' | 'promotions' | 'requests' | 'prices' | 'settings' | 'health';

const STREAM_LABEL: Record<string, string> = {
  commission: 'Commission', subscription: 'Plans', booking_fees: 'Booking fees', advertising: 'Promotions', leads: 'Event requests',
  delivery: 'Delivery', white_label: 'Branded sites', payments: 'Payments', analytics: 'Analytics'
};

/** Admin oversight of Itiyum's money: revenue, merchant accounts, invoices, payments, promotions, prices, settings. */
@Component({
  selector: 'app-admin-finance',
  standalone: true,
  imports: [CommonModule, FormsModule],
  styleUrl: '../../business/plan-features/plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Finance</h1>
        <p>Revenue, merchant payment accounts, invoices, payments, promotions and settings.</p>
      </div>
      <button type="button" class="btn-secondary" (click)="open(tab())">Refresh</button>
    </header>

    @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
    @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

    <div class="tabs" role="tablist">
      @for (t of tabs; track t.key) {
        <button type="button" role="tab" [class.active]="tab() === t.key" (click)="open(t.key)">{{ t.label }}
          @if (t.key === 'accounts' && pendingAccounts()) { ({{ pendingAccounts() }}) }</button>
      }
    </div>

    <!-- merchant terms drawer -->
    @if (merchant(); as m) {
      <section class="card">
        <div class="row"><h2>{{ m.business.business_name }}</h2><span class="spacer"></span><button type="button" class="btn-link" (click)="merchant.set(null)">Close</button></div>
        <p class="hint">Commission {{ m.commission.rate }}% ({{ m.commission.source === 'negotiated' ? 'negotiated' : m.commission.plan + ' plan' }}) ·
          owes {{ fmt(m.balanceOwed) }} · diners can pay with {{ m.dinerPaymentMethods.join(', ') }}</p>
        <div class="grid">
          <label class="field">Negotiated commission (%) <span class="sub">Empty = plan rate</span>
            <input type="number" [(ngModel)]="mt.commissionRateOverride" min="0" max="50" step="0.05"></label>
          <label class="field">Notes <input [(ngModel)]="mt.commissionNotes" maxlength="500"></label>
          <label class="field">How money settles
            <select [(ngModel)]="mt.settlementStrategy">
              <option value="AUTO">Automatic (split when card, invoice otherwise)</option>
              <option value="GATEWAY_SPLIT">Card split only</option>
              <option value="DEFERRED_COMMISSION">Invoice commission</option>
              <option value="MERCHANT_DIRECT">Restaurant's own gateway, invoiced</option>
              <option value="SUBSCRIPTION_ONLY">Plan fee only, no commission</option>
            </select></label>
          <label class="field">Credit limit (R) <input type="number" [(ngModel)]="mt.creditLimit" min="0"></label>
        </div>
        <div class="row">
          <button type="button" class="btn-primary" (click)="saveMerchant()" [disabled]="busy()">Save terms</button>
          @if (m.business.orders_restricted_at) {
            <span class="badge cancelled">Orders paused: {{ m.business.orders_restricted_reason }}</span>
            <button type="button" class="btn-secondary" (click)="restrict(false)" [disabled]="busy()">Resume orders</button>
          } @else {
            <button type="button" class="btn-danger" (click)="restrict(true)" [disabled]="busy()">Pause online orders</button>
          }
          <button type="button" class="btn-link" (click)="invoiceFilter.businessId = m.business.id; open('invoices')">Invoices</button>
          <button type="button" class="btn-link" (click)="paymentFilter.businessId = m.business.id; open('payments')">Payments</button>
        </div>
      </section>
    }

    @switch (tab()) {
      @case ('overview') {
        @if (overview(); as o) {
          <div class="stats">
            <div class="stat"><div class="value">{{ fmt(total(o.revenueThisMonth)) }}</div><div class="label">Revenue this month (last month {{ fmt(total(o.revenueLastMonth)) }})</div></div>
            <div class="stat"><div class="value">{{ fmt(o.ordersThisMonth.gmv) }}</div><div class="label">Order value through Itiyum ({{ o.ordersThisMonth.completed }} orders)</div></div>
            <div class="stat" [class.warn]="o.receivablesOutstanding > 0"><div class="value">{{ fmt(o.receivablesOutstanding) }}</div><div class="label">Owed by restaurants</div></div>
            <div class="stat" [class.warn]="o.eventErrors > 0"><div class="value">{{ o.eventErrors }}</div><div class="label">Gateway messages that failed</div></div>
          </div>
          <section class="card">
            <h2>Revenue by stream</h2>
            <table>
              <thead><tr><th>Stream</th><th style="text-align:right">This month</th><th style="text-align:right">Last month</th></tr></thead>
              <tbody>
                @for (k of streams(o.revenueThisMonth, o.revenueLastMonth); track k) {
                  <tr><td>{{ label(k) }}</td><td style="text-align:right">{{ fmt(o.revenueThisMonth[k]) }}</td><td style="text-align:right">{{ fmt(o.revenueLastMonth[k]) }}</td></tr>
                }
              </tbody>
            </table>
          </section>
          @if (aging(); as a) {
            <section class="card">
              <h2>Unpaid invoices by age</h2>
              <div class="stats">
                <div class="stat"><div class="value">{{ fmt(a.buckets.current) }}</div><div class="label">Not yet due</div></div>
                <div class="stat"><div class="value">{{ fmt(a.buckets.d1_30) }}</div><div class="label">1–30 days late</div></div>
                <div class="stat warn"><div class="value">{{ fmt(a.buckets.d31_60) }}</div><div class="label">31–60 days</div></div>
                <div class="stat warn"><div class="value">{{ fmt(a.buckets.d61_90) }}</div><div class="label">61–90 days</div></div>
                <div class="stat warn"><div class="value">{{ fmt(a.buckets.d90_plus) }}</div><div class="label">Over 90 days</div></div>
              </div>
            </section>
          }
        }
      }

      @case ('accounts') {
        <div class="tabs">
          @for (s of ['pending', 'active', 'rejected', 'disabled']; track s) {
            <button type="button" [class.active]="accountStatus === s" (click)="accountStatus = s; loadAccounts()">{{ s | titlecase }}</button>
          }
        </div>
        @if (!accounts().length) { <div class="card empty">Nothing here.</div> } @else {
          <section class="card table-wrap">
            <table>
              <thead><tr><th>Restaurant</th><th>Gateway</th><th>Account</th><th>Business details</th><th>Status</th><th></th></tr></thead>
              <tbody>
                @for (a of accounts(); track a.id) {
                  <tr>
                    <td><button type="button" class="btn-link" (click)="openMerchant(a.business_id)">{{ a.business_name }}</button></td>
                    <td>{{ a.provider | titlecase }}</td>
                    <td>@if (a.provider === 'zapper') { Merchant {{ a.external_merchant_id }} } @else { {{ a.bank_name }} ·•••{{ a.account_last4 }}<div class="meta">{{ a.account_name }}</div> }</td>
                    <td>{{ a.legal_name || '—' }}@if (a.registration_number) { <div class="meta">{{ a.registration_number }}</div> }</td>
                    <td><span class="badge" [class]="a.status">{{ a.status }}</span>@if (a.status_reason) { <div class="meta">{{ a.status_reason }}</div> }</td>
                    <td class="row">
                      @if (a.status !== 'active') { <button type="button" class="btn-primary" (click)="decide(a, 'approve')" [disabled]="busy()">Approve</button> }
                      @if (a.status === 'pending') { <button type="button" class="btn-secondary" (click)="decide(a, 'reject')" [disabled]="busy()">Reject</button> }
                      @if (a.status === 'active') { <button type="button" class="btn-danger" (click)="decide(a, 'disable')" [disabled]="busy()">Switch off</button> }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </section>
        }
      }

      @case ('invoices') {
        <section class="card">
          <div class="row">
            <label class="field" style="margin:0">Status
              <select [(ngModel)]="invoiceFilter.status" (change)="loadInvoices()">
                <option value="">All</option><option value="issued">Due</option><option value="overdue">Overdue</option>
                <option value="partially_paid">Part paid</option><option value="paid">Paid</option><option value="void">Void</option><option value="written_off">Written off</option>
              </select></label>
            @if (invoiceFilter.businessId) { <button type="button" class="btn-link" (click)="invoiceFilter.businessId = ''; loadInvoices()">Show all restaurants</button> }
            <span class="spacer"></span>
            <button type="button" class="btn-secondary" (click)="runInvoices()" [disabled]="busy()">Issue last month's invoices now</button>
          </div>
        </section>
        @if (!invoices().length) { <div class="card empty">No invoices.</div> } @else {
          <section class="card table-wrap">
            <table>
              <thead><tr><th>Invoice</th><th>Restaurant</th><th>Period</th><th>Due</th><th>Total</th><th>Paid</th><th>Status</th><th></th></tr></thead>
              <tbody>
                @for (i of invoices(); track i.id) {
                  <tr>
                    <td><button type="button" class="btn-link" (click)="viewInvoice(i)">{{ i.invoice_number }}</button></td>
                    <td><button type="button" class="btn-link" (click)="openMerchant(i.business_id)">{{ i.business_name }}</button></td>
                    <td>{{ i.period_start | date:'MMM yyyy' }}</td>
                    <td>{{ i.due_date | date:'d MMM' }}</td>
                    <td>{{ fmt(i.total) }}</td>
                    <td>{{ fmt(i.amount_paid) }}</td>
                    <td><span class="badge" [class]="i.status">{{ i.status }}</span>@if (i.auto_charge_error) { <div class="meta">Card: {{ i.auto_charge_error }}</div> }</td>
                    <td class="row">
                      @if (['issued', 'overdue', 'partially_paid'].includes(i.status)) {
                        <button type="button" class="btn-secondary" (click)="markPaid(i)" [disabled]="busy()">EFT received</button>
                        <button type="button" class="btn-link" (click)="invoiceAction(i, 'void')">Void</button>
                        <button type="button" class="btn-link" (click)="invoiceAction(i, 'write-off')">Write off</button>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </section>
        }
      }

      @case ('payments') {
        <section class="card">
          <div class="row">
            <label class="field" style="margin:0">Type
              <select [(ngModel)]="paymentFilter.purpose" (change)="loadPayments()">
                <option value="">All</option><option value="order">Orders</option><option value="booking_deposit">Deposits</option>
                <option value="invoice">Invoices</option><option value="ad_purchase">Promotions</option>
              </select></label>
            <label class="field" style="margin:0">Status
              <select [(ngModel)]="paymentFilter.status" (change)="loadPayments()">
                <option value="">All</option><option value="pending">Pending</option><option value="succeeded">Paid</option>
                <option value="failed">Failed</option><option value="refunded">Refunded</option><option value="partially_refunded">Part refunded</option>
              </select></label>
            @if (paymentFilter.businessId) { <button type="button" class="btn-link" (click)="paymentFilter.businessId = ''; loadPayments()">Show all restaurants</button> }
          </div>
        </section>
        @if (!payments().length) { <div class="card empty">No payments.</div> } @else {
          <section class="card table-wrap">
            <table>
              <thead><tr><th>Reference</th><th>For</th><th>Restaurant</th><th>Gateway</th><th>Amount</th><th>Itiyum fee</th><th>Status</th><th></th></tr></thead>
              <tbody>
                @for (p of payments(); track p.id) {
                  <tr>
                    <td>{{ p.reference }}<div class="meta">{{ p.created_at | date:'d MMM HH:mm' }}</div></td>
                    <td>{{ purpose(p.purpose) }}</td>
                    <td>{{ p.business_name || 'Itiyum' }}</td>
                    <td>{{ p.provider }}<div class="meta">{{ p.settlement_mode }}</div></td>
                    <td>{{ fmt(p.amount) }}@if (+p.amount_refunded > 0) { <div class="meta">refunded {{ fmt(p.amount_refunded) }}</div> }</td>
                    <td>{{ fmt(p.platform_fee) }}</td>
                    <td><span class="badge" [class]="p.status === 'succeeded' ? 'success' : p.status">{{ p.status }}</span></td>
                    <td>@if (p.status === 'succeeded' || p.status === 'partially_refunded') { <button type="button" class="btn-link" (click)="refund(p)">Refund</button> }</td>
                  </tr>
                }
              </tbody>
            </table>
          </section>
        }
      }

      @case ('promotions') {
        @if (!promotions().length) { <div class="card empty">No promotions yet.</div> } @else {
          <section class="card table-wrap">
            <table>
              <thead><tr><th>Restaurant</th><th>Promotion</th><th>When</th><th>Content</th><th>Paid</th><th>Status</th><th></th></tr></thead>
              <tbody>
                @for (p of promotions(); track p.id) {
                  <tr>
                    <td>{{ p.business_name }}</td>
                    <td>{{ p.product_name }}<div class="meta">{{ targetText(p) }}</div></td>
                    <td>{{ p.start_date | date:'d MMM' }}@if (p.end_date) { – {{ p.end_date | date:'d MMM' }} }</td>
                    <td>@if (p.creative?.headline) { <strong>{{ p.creative.headline }}</strong><div class="meta">{{ p.creative.body }}</div> } @else { — }</td>
                    <td>{{ fmt(p.price_total) }}<div class="meta">{{ p.payment_mode }}</div></td>
                    <td><span class="badge" [class]="p.status">{{ p.status }}</span></td>
                    <td class="row">
                      @if (p.status === 'active') { <button type="button" class="btn-link" (click)="moderate(p, 'pause')">Pause</button> }
                      @if (p.status === 'paused') { <button type="button" class="btn-link" (click)="moderate(p, 'resume')">Resume</button> }
                      @if (['active', 'paused', 'scheduled'].includes(p.status)) { <button type="button" class="btn-link" (click)="moderate(p, 'reject')">Reject</button> }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </section>
        }
      }

      @case ('requests') {
        @if (!leads().length) { <div class="card empty">No requests yet.</div> } @else {
          <section class="card table-wrap">
            <table>
              <thead><tr><th>Request</th><th>From</th><th>Details</th><th>Venues</th><th>Status</th><th></th></tr></thead>
              <tbody>
                @for (l of leads(); track l.id) {
                  <tr>
                    <td>{{ l.kind }}<div class="meta">{{ l.created_at | date:'d MMM' }} · {{ l.city }}</div></td>
                    <td>{{ l.contact_name }}<div class="meta">{{ l.contact_email }}</div></td>
                    <td>@if (l.guests) { {{ l.guests }} guests } @if (l.event_date) { · {{ l.event_date | date:'d MMM' }} }<div class="meta">{{ l.details }}</div></td>
                    <td>@for (m of (l.matches || []); track m.business_id) { <div>{{ m.business_name }} <span class="meta">{{ m.status }}</span></div> } @empty { none }</td>
                    <td><span class="badge" [class]="l.status === 'spam' ? 'rejected' : l.status">{{ l.status }}</span></td>
                    <td>@if (l.status !== 'spam') { <button type="button" class="btn-link" (click)="spam(l)">Mark as spam</button> }</td>
                  </tr>
                }
              </tbody>
            </table>
          </section>
        }
      }

      @case ('prices') {
        <section class="card table-wrap">
          <p class="hint">Promotion prices restaurants see. Changes apply to new purchases only.</p>
          <table>
            <thead><tr><th>Product</th><th>Charged</th><th>Price (R)</th><th>Extra per 1,000 (R)</th><th>Slots</th><th>On sale</th><th></th></tr></thead>
            <tbody>
              @for (p of products(); track p.code) {
                <tr>
                  <td>{{ p.name }}</td>
                  <td>{{ model(p.pricing_model) }}</td>
                  <td><input type="number" [(ngModel)]="p.price" min="0" step="0.1" style="width:6rem"></td>
                  <td>@if (p.pricing_model === 'per_send') { <input type="number" [(ngModel)]="p.extra_unit_price" min="0" style="width:6rem"> } @else { — }</td>
                  <td><input type="number" [(ngModel)]="p.max_concurrent" min="1" style="width:5rem" placeholder="∞"></td>
                  <td><input type="checkbox" [(ngModel)]="p.is_active"></td>
                  <td><button type="button" class="btn-secondary" (click)="saveProduct(p)" [disabled]="busy()">Save</button></td>
                </tr>
              }
            </tbody>
          </table>
        </section>
      }

      @case ('settings') {
        <section class="card">
          <h2>Invoicing and VAT</h2>
          <div class="grid">
            <label class="check"><input type="checkbox" [(ngModel)]="s.vat_enabled"> <span>Itiyum is VAT registered (adds VAT to fees; invoices become tax invoices)</span></label>
            <label class="field">VAT rate (%) <input type="number" [(ngModel)]="s.vat_rate" min="0" max="30"></label>
            <label class="field">VAT number <input [(ngModel)]="s.vat_number" maxlength="30"></label>
            <label class="field">Legal name on invoices <input [(ngModel)]="s.legal_name" maxlength="200"></label>
            <label class="field" style="grid-column:1/-1">Legal address <input [(ngModel)]="s.legal_address" maxlength="300"></label>
            <label class="field" style="grid-column:1/-1">Bank details for EFT <span class="sub">Shown on unpaid invoices</span>
              <textarea [(ngModel)]="s.bank_details" maxlength="300" placeholder="Bank, account name, account number, branch code"></textarea></label>
            <label class="field">Invoice day of month <input type="number" [(ngModel)]="s.invoice_day" min="1" max="28"></label>
            <label class="field">Days to pay <input type="number" [(ngModel)]="s.payment_terms_days" min="0" max="60"></label>
            <label class="field">Pause orders after (days overdue) <input type="number" [(ngModel)]="s.overdue_restrict_days" min="1" max="120"></label>
            <label class="field">Default credit limit (R) <input type="number" [(ngModel)]="s.default_credit_limit" min="0"></label>
          </div>
          <h2>Fees</h2>
          <div class="grid">
            <label class="field">Delivery service fee (%) <input type="number" [(ngModel)]="s.delivery_margin_percent" min="0" max="50" step="0.5"></label>
            <label class="field">Delivery service fee at least (R) <input type="number" [(ngModel)]="s.delivery_margin_min" min="0"></label>
            <label class="field">Delivery service fee at most (R) <input type="number" [(ngModel)]="s.delivery_margin_max" min="0"></label>
            <label class="field">Event request fee (R) <input type="number" [(ngModel)]="s.lead_fee" min="0"></label>
            <label class="field">Group booking from (guests) <input type="number" [(ngModel)]="s.group_booking_size" min="2"></label>
          </div>
          <p class="hint">Plan prices, commission rates and booking fees are set per plan in Plans &amp; Billing.</p>
          <button type="button" class="btn-primary" (click)="saveSettings()" [disabled]="busy()">Save settings</button>
        </section>
      }

      @case ('health') {
        @if (health(); as hh) {
          <section class="card">
            <div class="row"><h2>Payment checks</h2><span class="spacer"></span>
              <button type="button" class="btn-secondary" (click)="runReconcile()" [disabled]="busy()">Check with gateways now</button></div>
            <p class="hint">Runs automatically every hour. Everything below should normally be empty.</p>
            <table>
              <tbody>
                <tr><td>Payments still pending after an hour</td><td>{{ hh.stalePendingPayments.length }}</td></tr>
                <tr><td>Paid online, order not marked paid</td><td>{{ hh.paidButOrderNotMarked.length }}</td></tr>
                <tr><td>Completed online orders with no payment</td><td>{{ hh.completedOnlineOrdersWithoutPayment.length }}</td></tr>
                <tr><td>Completed orders with commission not booked</td><td>{{ hh.completedOrdersWithoutCommission.length }}</td></tr>
              </tbody>
            </table>
          </section>
        }
      }
    }
  </div>
  `
})
export class AdminFinanceComponent implements OnInit {
  private http = inject(HttpClient);
  private api = `${environment.apiUrl}/admin/finance`;
  readonly tabs: { key: Tab; label: string }[] = [
    { key: 'overview', label: 'Overview' }, { key: 'accounts', label: 'Payment accounts' }, { key: 'invoices', label: 'Invoices' },
    { key: 'payments', label: 'Payments' }, { key: 'promotions', label: 'Promotions' }, { key: 'requests', label: 'Event requests' },
    { key: 'prices', label: 'Promotion prices' }, { key: 'settings', label: 'Settings' }, { key: 'health', label: 'Checks' }
  ];
  tab = signal<Tab>('overview');
  overview = signal<any>(null);
  aging = signal<any>(null);
  accounts = signal<any[]>([]);
  pendingAccounts = signal(0);
  invoices = signal<any[]>([]);
  payments = signal<any[]>([]);
  promotions = signal<any[]>([]);
  leads = signal<any[]>([]);
  products = signal<any[]>([]);
  health = signal<any>(null);
  merchant = signal<any>(null);
  busy = signal(false);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  accountStatus = 'pending';
  invoiceFilter: any = { status: '', businessId: '' };
  paymentFilter: any = { status: '', purpose: '', businessId: '' };
  s: any = {};
  mt: any = {};
  fmt = money;

  ngOnInit(): void { this.open('overview'); }

  private get<T = any>(path: string, params: any = {}): Observable<T> {
    const clean: any = {};
    for (const [k, v] of Object.entries(params)) if (v) clean[k] = v;
    return this.http.get<T>(`${this.api}${path}`, { params: clean });
  }
  private act(obs: Observable<any>, ok: string | ((r: any) => string), after?: () => void): void {
    this.busy.set(true);
    this.error.set(null);
    this.message.set(null);
    obs.subscribe({
      next: (r) => { this.busy.set(false); this.message.set(typeof ok === 'function' ? ok(r) : ok); after?.(); },
      error: (e) => { this.busy.set(false); this.error.set(apiError(e)); }
    });
  }
  private fail = (e: any) => this.error.set(apiError(e, 'Could not load.'));

  open(t: Tab): void {
    this.tab.set(t);
    this.error.set(null);
    this.get('/merchant-accounts', { status: 'pending' }).subscribe({ next: (r) => this.pendingAccounts.set(r.accounts.length), error: () => {} });
    if (t === 'overview') {
      this.get('/overview').subscribe({ next: (r) => this.overview.set(r), error: this.fail });
      this.get('/aging').subscribe({ next: (r) => this.aging.set(r), error: () => {} });
    }
    if (t === 'accounts') this.loadAccounts();
    if (t === 'invoices') this.loadInvoices();
    if (t === 'payments') this.loadPayments();
    if (t === 'promotions') this.get('/promotions').subscribe({ next: (r) => this.promotions.set(r.promotions), error: this.fail });
    if (t === 'requests') this.get('/leads').subscribe({ next: (r) => this.leads.set(r.leads), error: this.fail });
    if (t === 'prices') this.get('/products').subscribe({ next: (r) => this.products.set(r.products), error: this.fail });
    if (t === 'settings') this.get('/settings').subscribe({ next: (r) => this.s = { ...r.settings }, error: this.fail });
    if (t === 'health') this.get('/reconciliation').subscribe({ next: (r) => this.health.set(r), error: this.fail });
  }

  loadAccounts(): void { this.get('/merchant-accounts', { status: this.accountStatus }).subscribe({ next: (r) => this.accounts.set(r.accounts), error: this.fail }); }
  loadInvoices(): void { this.get('/invoices', this.invoiceFilter).subscribe({ next: (r) => this.invoices.set(r.invoices), error: this.fail }); }
  loadPayments(): void { this.get('/payments', this.paymentFilter).subscribe({ next: (r) => this.payments.set(r.payments), error: this.fail }); }

  total(r: Record<string, number>): number { return Object.values(r || {}).reduce((a, b) => a + (Number(b) || 0), 0); }
  streams(a: any, b: any): string[] { return Object.keys({ ...a, ...b }).filter((k) => a[k] || b[k] || STREAM_LABEL[k]); }
  label(k: string): string { return STREAM_LABEL[k] || k; }
  purpose(p: string): string { return ({ order: 'Order', booking_deposit: 'Deposit', invoice: 'Invoice', ad_purchase: 'Promotion' } as any)[p] || p; }
  model(m: string): string { return ({ per_day: 'per day', per_week: 'per week', per_month: 'per month', cpc: 'per click (minimum)', per_send: 'per campaign' } as any)[m] || m; }
  targetText(p: any): string { const t = p.target || {}; return [t.city, t.category, (t.keywords || []).join(', ')].filter(Boolean).join(' · '); }

  openMerchant(id: string): void {
    this.get(`/merchants/${id}`).subscribe({
      next: (m) => {
        this.merchant.set(m);
        this.mt = { commissionRateOverride: m.business.commission_rate_override, commissionNotes: m.business.commission_notes,
          settlementStrategy: m.business.settlement_strategy || 'AUTO', creditLimit: m.business.credit_limit };
        if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
      },
      error: this.fail
    });
  }
  saveMerchant(): void {
    const m = this.merchant();
    const body = { ...this.mt, commissionRateOverride: this.mt.commissionRateOverride === '' || this.mt.commissionRateOverride == null ? null : Number(this.mt.commissionRateOverride),
      creditLimit: this.mt.creditLimit === '' || this.mt.creditLimit == null ? null : Number(this.mt.creditLimit) };
    this.act(this.http.patch(`${this.api}/merchants/${m.business.id}`, body), 'Terms saved.', () => this.openMerchant(m.business.id));
  }
  restrict(on: boolean): void {
    const m = this.merchant();
    const reason = on ? prompt('Reason the restaurant will see') : null;
    if (on && !reason) return;
    this.act(this.http.patch(`${this.api}/merchants/${m.business.id}`, { restricted: on, restrictionReason: reason }), on ? 'Online orders paused.' : 'Online orders resumed.', () => this.openMerchant(m.business.id));
  }

  decide(a: any, decision: string): void {
    const reason = decision === 'approve' ? null : prompt(decision === 'reject' ? 'Why is it not accepted? The restaurant sees this.' : 'Why switch it off? The restaurant sees this.');
    if (decision !== 'approve' && !reason) return;
    this.act(this.http.post(`${this.api}/merchant-accounts/${a.id}/${decision}`, { reason }), 'Saved.', () => this.loadAccounts());
  }

  viewInvoice(i: any): void {
    this.http.get(`${this.api}/invoices/${i.id}`, { params: { format: 'html' }, responseType: 'text' }).subscribe({ next: openHtml, error: this.fail });
  }
  runInvoices(): void {
    if (!confirm('Issue invoices for last month now? Restaurants with a saved card are charged straight away.')) return;
    this.act(this.http.post(`${this.api}/invoices/run`, {}), (r) => r.skipped ? 'Last month was already invoiced.' : `${r.invoices || 0} invoices issued, ${r.autoCharged || 0} paid by card.`, () => this.loadInvoices());
  }
  markPaid(i: any): void {
    const outstanding = Math.round((Number(i.total) - Number(i.amount_paid)) * 100) / 100;
    const amount = prompt(`Amount received for ${i.invoice_number} (R)`, String(outstanding));
    if (!amount) return;
    const reference = prompt('Bank reference of the payment');
    if (!reference) return;
    this.act(this.http.post(`${this.api}/invoices/${i.id}/mark-paid`, { amount: Number(amount), reference }), (r) => r.duplicate ? 'That bank payment was already recorded.' : 'Payment recorded.', () => this.loadInvoices());
  }
  invoiceAction(i: any, action: 'void' | 'write-off'): void {
    const reason = prompt(action === 'void' ? `Why cancel ${i.invoice_number}? Its charges go back on the next invoice.` : `Why write off ${i.invoice_number}?`);
    if (!reason) return;
    this.act(this.http.post(`${this.api}/invoices/${i.id}/${action}`, { reason }), action === 'void' ? 'Invoice cancelled.' : 'Invoice written off.', () => this.loadInvoices());
  }

  refund(p: any): void {
    const max = Number(p.amount) - Number(p.amount_refunded || 0);
    const amount = prompt(`Refund how much of ${p.reference}? (R, up to ${max.toFixed(2)})`, max.toFixed(2));
    if (!amount) return;
    const reason = prompt('Reason for the refund');
    if (!reason) return;
    this.act(this.http.post(`${this.api}/payments/${p.id}/refund`, { amount: Number(amount), reason }), 'Refund sent to the gateway.', () => this.loadPayments());
  }

  moderate(p: any, action: 'pause' | 'resume' | 'reject'): void {
    const note = action === 'resume' ? null : prompt(action === 'reject' ? 'Why is it rejected? The restaurant sees this; unspent value is returned.' : 'Note for the restaurant (optional)') ?? undefined;
    if (action === 'reject' && !note) return;
    this.act(this.http.post(`${this.api}/promotions/${p.id}/${action}`, { note }), 'Saved.', () => this.open('promotions'));
  }
  spam(l: any): void {
    if (!confirm('Mark this request as spam? Venues that accepted it get their fee back.')) return;
    this.act(this.http.post(`${this.api}/leads/${l.id}/spam`, {}), (r) => `Marked as spam. ${r.credited} venue fee(s) credited.`, () => this.open('requests'));
  }

  saveProduct(p: any): void {
    this.act(this.http.put(`${this.api}/products/${p.code}`, { price: p.price, extraUnitPrice: p.extra_unit_price,
      maxConcurrent: p.max_concurrent === '' || p.max_concurrent == null ? null : p.max_concurrent, isActive: p.is_active }), `${p.name} saved.`);
  }
  saveSettings(): void {
    this.act(this.http.put(`${this.api}/settings`, this.s), 'Settings saved.', () => this.open('settings'));
  }
  runReconcile(): void {
    this.act(this.http.post(`${this.api}/reconciliation/run`, {}), (r) => `Checked ${r.checked} payments; ${r.settled || 0} settled.`, () => this.open('health'));
  }
}
