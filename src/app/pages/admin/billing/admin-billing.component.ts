import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { AdminBillingService, apiError } from '../../../core/services/plan-features.service';
import { PLAN_FEATURE_CATALOG } from '../../../shared/subscription-features';

type Tab = 'overview' | 'plans' | 'subscriptions' | 'payments' | 'support' | 'integrations' | 'events';

@Component({
  selector: 'app-admin-billing',
  standalone: true,
  imports: [CommonModule, FormsModule],
  styleUrl: '../../business/plan-features/plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Plans &amp; Billing</h1>
        <p>Every plan, subscription, payment, support request and integration on the platform.</p>
      </div>
      <button type="button" class="btn-secondary" (click)="runLifecycle()">Run renewals &amp; downgrades now</button>
    </header>

    <div class="tabs" role="tablist">
      @for (t of tabs; track t.key) {
        <button type="button" role="tab" [class.active]="tab() === t.key" [attr.aria-selected]="tab() === t.key" (click)="open(t.key)">{{ t.label }}</button>
      }
    </div>

    @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
    @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

    <!-- OVERVIEW -->
    @if (tab() === 'overview' && ov(); as o) {
      <div class="stats">
        <div class="stat"><div class="value">R{{ o.mrr | number:'1.0-0' }}</div><div class="label">Monthly recurring revenue</div></div>
        <div class="stat"><div class="value">{{ o.trials }}</div><div class="label">Owners on free trial</div></div>
        <div class="stat" [class.warn]="o.pending_bank_transfers.n > 0"><div class="value">{{ o.pending_bank_transfers.n }}</div><div class="label">Bank transfers to confirm (R{{ o.pending_bank_transfers.amount | number:'1.0-0' }})</div></div>
        <div class="stat" [class.warn]="o.support.overdue > 0"><div class="value">{{ o.support.open }}</div><div class="label">Open support ({{ o.support.priority_open }} priority, {{ o.support.overdue }} overdue)</div></div>
        <div class="stat"><div class="value">{{ o.scheduled_changes }}</div><div class="label">Scheduled downgrades</div></div>
      </div>
      <section class="card">
        <h2>Subscribers by plan</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Plan</th><th>Audience</th><th>Price / month</th><th>Active</th><th>Lapsed</th></tr></thead>
          <tbody>@for (p of o.plans; track p.plan_id) {
            <tr><td>{{ p.name }} @if (!p.is_active) { <span class="badge cancelled">hidden</span> }</td><td>{{ p.user_type.replace('_', ' ') }}</td><td>R{{ p.monthly_price }}</td><td>{{ p.active }}</td><td>{{ p.lapsed }}</td></tr>
          }</tbody>
        </table></div>
      </section>
      <section class="card">
        <h2>Feature usage</h2>
        <div class="stats">
          <div class="stat"><div class="value">{{ o.feature_usage.orders_30d }}</div><div class="label">Online orders (30 days)</div></div>
          <div class="stat"><div class="value">{{ o.feature_usage.bookings_30d }}</div><div class="label">Bookings (30 days)</div></div>
          <div class="stat"><div class="value">{{ o.feature_usage.loyalty_programs }}</div><div class="label">Loyalty programs ({{ o.feature_usage.loyalty_members }} members)</div></div>
          <div class="stat"><div class="value">{{ o.feature_usage.emails_this_month }}</div><div class="label">Marketing emails this month</div></div>
          <div class="stat"><div class="value">{{ o.feature_usage.multi_location_owners }}</div><div class="label">Multi-location owners</div></div>
          <div class="stat"><div class="value">{{ o.feature_usage.active_api_keys }} / {{ o.feature_usage.active_webhooks }}</div><div class="label">API keys / webhooks</div></div>
        </div>
      </section>
    }

    <!-- PLANS -->
    @if (tab() === 'plans') {
      <p class="hint">Changes apply immediately to the pricing page, the Grow page, account pages and to what every subscriber can use.</p>
      @for (p of plans(); track p.id) {
        <section class="card">
          <div class="row">
            <h2>{{ p.name }}</h2>
            <span class="badge">{{ p.user_type.replace('_', ' ') }}</span>
            @if (p.is_popular) { <span class="badge priority">most popular</span> }
            @if (!p.is_active) { <span class="badge cancelled">hidden</span> }
            <span class="spacer"></span><span class="hint">{{ p.subscribers }} active subscribers · {{ p.plan_code }}</span>
          </div>
          <div class="grid">
            <label class="field">Name <input type="text" [(ngModel)]="p.name" /></label>
            <label class="field">Monthly price (R) <input type="number" min="0" step="1" [(ngModel)]="p.monthly_price" /></label>
            <label class="field">Yearly price (R) <input type="number" min="0" step="1" [(ngModel)]="p.yearly_price" /></label>
            <label class="field">Locations <span class="sub">-1 = unlimited</span><input type="number" min="-1" [(ngModel)]="p.max_locations" /></label>
            <label class="field">Menu items <span class="sub">-1 = unlimited</span><input type="number" min="-1" [(ngModel)]="p.max_menu_items" /></label>
            <label class="field">Display order <input type="number" [(ngModel)]="p.display_order" /></label>
          </div>
          <div class="row">
            <label class="check"><input type="checkbox" [(ngModel)]="p.is_active" /> Visible and purchasable</label>
            <label class="check"><input type="checkbox" [(ngModel)]="p.is_popular" /> Most popular</label>
          </div>
          <h3>Features</h3>
          <div class="row">
            @for (k of featureKeys(); track k) {
              <label class="check"><input type="checkbox" [(ngModel)]="p.features[k]" /> {{ label(k) }}</label>
            }
          </div>
          <button type="button" class="btn-primary" (click)="savePlan(p)">Save {{ p.name }}</button>
        </section>
      }
    }

    <!-- SUBSCRIPTIONS -->
    @if (tab() === 'subscriptions') {
      <section class="card">
        <div class="row">
          <input type="search" placeholder="Search owner, email or restaurant" [(ngModel)]="subQ" (keyup.enter)="loadSubs()" aria-label="Search subscriptions" style="flex:1;min-width:220px;padding:.55rem .7rem;border:1px solid #ccd5dc;border-radius:.5rem" />
          <select [(ngModel)]="subStatus" (change)="loadSubs()" aria-label="Status" style="padding:.55rem;border-radius:.5rem;border:1px solid #ccd5dc">
            <option value="">All</option><option value="active">Active</option><option value="expired">Expired</option><option value="scheduled">Downgrade scheduled</option><option value="cancelled">Cancelled</option>
          </select>
          <button type="button" class="btn-secondary" (click)="loadSubs()">Search</button>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Customer</th><th>Plan</th><th>Status</th><th>Paid until</th><th>Scheduled</th><th></th></tr></thead>
          <tbody>@for (s of subs(); track s.user_id) {
            <tr>
              <td>{{ s.name || '—' }}<br /><span class="hint">{{ s.email }}</span>@if (s.businesses) {<br /><span class="hint">{{ s.businesses }}</span>}</td>
              <td>{{ s.plan_name }} <span class="hint">({{ s.billing_cycle }}, R{{ s.current_price }})</span></td>
              <td><span class="badge" [class]="s.status">{{ s.status }}</span></td>
              <td>{{ s.end_date ? (s.end_date | date:'d MMM yyyy') : '—' }}</td>
              <td>@if (s.pending_plan_name) { {{ s.pending_plan_name }} on {{ s.pending_change_at | date:'d MMM' }} }</td>
              <td><button type="button" class="btn-secondary" (click)="openUser(s.user_id)">Manage</button></td>
            </tr>
          } @empty { <tr><td colspan="6" class="empty">No subscriptions match.</td></tr> }</tbody>
        </table></div>
      </section>

      @if (detail(); as d) {
        <section class="card">
          <div class="row"><h2>{{ d.user.first_name }} {{ d.user.last_name }} · {{ d.user.email }}</h2><span class="spacer"></span><button type="button" class="btn-link" (click)="detail.set(null)">Close</button></div>
          <p class="hint">Now: <strong>{{ d.entitlements.plan_name }}</strong> ({{ d.entitlements.status }})
            @if (d.entitlements.pending_change) { · changes to {{ d.entitlements.pending_change.plan_name }} on {{ d.entitlements.pending_change.effective_at | date:'d MMM yyyy' }}
              <button type="button" class="btn-link" (click)="cancelPending(d.user.id)">cancel change</button> }</p>
          <h3>Set plan</h3>
          <div class="grid">
            <label class="field">Plan <select [(ngModel)]="override.planId">@for (p of plans(); track p.id) { <option [value]="p.id">{{ p.name }} ({{ p.user_type.replace('_', ' ') }})</option> }</select></label>
            <label class="field">Status <select [(ngModel)]="override.status"><option value="active">Active</option><option value="expired">Expired (pause features)</option><option value="suspended">Suspended</option><option value="cancelled">Cancelled</option></select></label>
            <label class="field">Billing cycle <select [(ngModel)]="override.billingCycle"><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></label>
            <label class="field">Ends on <span class="sub">Empty = one billing period</span><input type="date" [(ngModel)]="override.endDate" /></label>
          </div>
          <label class="field">Note for the audit log <input type="text" maxlength="500" [(ngModel)]="override.note" placeholder="e.g. Complimentary month for launch partner" /></label>
          <button type="button" class="btn-primary" (click)="applyOverride(d.user.id)" [disabled]="!override.planId">Apply</button>

          <h3 style="margin-top:1.25rem">History</h3>
          <div class="table-wrap"><table>
            <thead><tr><th>When</th><th>Event</th><th>From → to</th><th>By</th></tr></thead>
            <tbody>@for (e of d.events; track $index) {
              <tr><td>{{ e.created_at | date:'d MMM yyyy, HH:mm' }}</td><td>{{ e.event.replace('_', ' ') }}</td><td>{{ e.from_plan || '—' }} → {{ e.to_plan || '—' }}</td><td>{{ e.actor || 'system' }}</td></tr>
            }</tbody>
          </table></div>
          <h3 style="margin-top:1.25rem">Payments</h3>
          <div class="table-wrap"><table>
            <thead><tr><th>Reference</th><th>Amount</th><th>Method</th><th>Status</th><th>Date</th></tr></thead>
            <tbody>@for (p of d.payments; track p.reference) {
              <tr><td>{{ p.reference }}</td><td>R{{ p.amount }}</td><td>{{ p.method || p.channel || '—' }}</td><td><span class="badge" [class]="p.status">{{ p.status }}</span></td><td>{{ p.created_at | date:'d MMM yyyy' }}</td></tr>
            } @empty { <tr><td colspan="5" class="hint">No payments.</td></tr> }</tbody>
          </table></div>
        </section>
      }
    }

    <!-- PAYMENTS -->
    @if (tab() === 'payments') {
      <section class="card">
        <div class="row">
          <select [(ngModel)]="payFilter" (change)="loadPayments()" aria-label="Filter payments" style="padding:.55rem;border-radius:.5rem;border:1px solid #ccd5dc">
            <option value="awaiting">Bank transfers to confirm</option><option value="success">Successful</option><option value="failed">Failed</option><option value="rejected">Rejected</option><option value="">All</option>
          </select>
          <input type="search" placeholder="Reference or email" [(ngModel)]="payQ" (keyup.enter)="loadPayments()" aria-label="Search payments" style="flex:1;min-width:200px;padding:.55rem .7rem;border:1px solid #ccd5dc;border-radius:.5rem" />
        </div>
        @if (payFilter === 'awaiting') { <p class="hint">Confirm a transfer only once it shows in the bank account with the same reference. Confirming switches on what was bought immediately.</p> }
        <div class="table-wrap"><table>
          <thead><tr><th>Reference</th><th>Customer</th><th>For</th><th>Amount</th><th>Status</th><th>Created</th><th></th></tr></thead>
          <tbody>@for (p of payments(); track p.reference) {
            <tr>
              <td>{{ p.reference }}</td><td>{{ p.name || '—' }}<br /><span class="hint">{{ p.email }}</span></td>
              <td>{{ p.type }} @if (p.plan_name) { · {{ p.plan_name }} ({{ p.billing_cycle }}) }</td>
              <td>R{{ p.amount | number:'1.2-2' }}</td>
              <td><span class="badge" [class]="p.status">{{ p.status }}</span> <span class="hint">{{ p.method || p.channel }}</span></td>
              <td>{{ p.created_at | date:'d MMM yyyy, HH:mm' }}</td>
              <td class="row">@if ((p.status === 'pending' || p.status === 'processing') && p.method === 'bank_transfer') {
                <button type="button" class="btn-primary" (click)="confirmPayment(p)">Confirm received</button>
                <button type="button" class="btn-danger" (click)="rejectPayment(p)">Reject</button> }</td>
            </tr>
          } @empty { <tr><td colspan="7" class="empty">Nothing here.</td></tr> }</tbody>
        </table></div>
      </section>
    }

    <!-- SUPPORT -->
    @if (tab() === 'support') {
      <section class="card">
        <div class="row">
          <select [(ngModel)]="ticketFilter" (change)="loadTickets()" aria-label="Filter tickets" style="padding:.55rem;border-radius:.5rem;border:1px solid #ccd5dc">
            <option value="">Open</option><option value="resolved">Resolved</option><option value="closed">Closed</option><option value="all">All</option>
          </select>
          <span class="hint">Priority (Professional/Enterprise) first, then by due time.</span>
        </div>
        @for (t of tickets(); track t.id) {
          <article class="order-card" style="margin-top:.75rem">
            <div class="row">
              <strong>{{ t.subject }}</strong>
              <span class="badge" [class]="t.priority">{{ t.priority }}</span>
              <span class="badge" [class]="t.status">{{ t.status.replace('_', ' ') }}</span>
              @if (t.overdue) { <span class="badge cancelled">overdue</span> }
              <span class="spacer"></span><span class="meta">due {{ t.due_at | date:'d MMM HH:mm' }}</span>
            </div>
            <p class="meta">{{ t.name }} · {{ t.email }} @if (t.business_name) { · {{ t.business_name }} } · {{ t.plan_name }} · {{ t.category }}</p>
            <p style="white-space:pre-wrap">{{ t.message }}</p>
            @if (t.admin_response) { <div class="alert ok" style="white-space:pre-wrap">{{ t.admin_response }}</div> }
            <label class="field">Reply <textarea [(ngModel)]="replies[t.id]" style="min-height:80px"></textarea></label>
            <div class="row">
              <button type="button" class="btn-primary" (click)="reply(t, 'resolved')" [disabled]="!replies[t.id]">Reply &amp; resolve</button>
              <button type="button" class="btn-secondary" (click)="reply(t, 'in_progress')">{{ replies[t.id] ? 'Reply, keep open' : 'Mark in progress' }}</button>
              <button type="button" class="btn-link" (click)="setTicket(t, 'closed')">Close</button>
            </div>
          </article>
        } @empty { <p class="empty">No tickets.</p> }
      </section>
    }

    <!-- INTEGRATIONS -->
    @if (tab() === 'integrations' && integ(); as i) {
      <section class="card">
        <h2>API keys</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Owner</th><th>Key</th><th>Created</th><th>Last used</th><th></th></tr></thead>
          <tbody>@for (k of i.api_keys; track k.user_id) {
            <tr><td>{{ k.email }}</td><td><code>{{ k.key_prefix }}…</code></td><td>{{ k.created_at | date:'d MMM yyyy' }}</td><td>{{ k.last_used_at ? (k.last_used_at | date:'d MMM, HH:mm') : 'never' }}</td>
              <td>@if (!k.revoked_at) { <button type="button" class="btn-danger" (click)="revokeKey(k)">Revoke</button> } @else { <span class="badge cancelled">revoked</span> }</td></tr>
          } @empty { <tr><td colspan="5" class="hint">No API keys.</td></tr> }</tbody>
        </table></div>
      </section>
      <section class="card">
        <h2>Webhooks</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Owner</th><th>Endpoint</th><th>Events</th><th>Health</th><th></th></tr></thead>
          <tbody>@for (w of i.webhooks; track w.id) {
            <tr><td>{{ w.email }}</td><td style="word-break:break-all">{{ w.url }}</td><td>{{ (w.events || []).join(', ') }}</td>
              <td>{{ w.consecutive_failures }} recent failures · last {{ w.last_delivery_at ? (w.last_delivery_at | date:'d MMM HH:mm') : 'never' }}</td>
              <td>@if (w.is_active) { <button type="button" class="btn-danger" (click)="disableHook(w)">Disable</button> } @else { <span class="badge cancelled">disabled</span> }</td></tr>
          } @empty { <tr><td colspan="5" class="hint">No webhooks.</td></tr> }</tbody>
        </table></div>
      </section>
      <section class="card">
        <h2>Email campaigns</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Restaurant</th><th>Subject</th><th>Status</th><th>Delivered</th><th>Sent</th></tr></thead>
          <tbody>@for (c of i.campaigns; track c.id) {
            <tr><td>{{ c.business_name }}</td><td>{{ c.subject }}</td><td><span class="badge" [class]="c.status">{{ c.status }}</span></td><td>{{ c.sent_count }}/{{ c.recipients }} ({{ c.failed_count }} failed)</td><td>{{ (c.sent_at || c.created_at) | date:'d MMM yyyy' }}</td></tr>
          } @empty { <tr><td colspan="5" class="hint">No campaigns.</td></tr> }</tbody>
        </table></div>
      </section>
    }

    <!-- AUDIT -->
    @if (tab() === 'events') {
      <section class="card">
        <div class="table-wrap"><table>
          <thead><tr><th>When</th><th>Customer</th><th>Event</th><th>From → to</th><th>By</th></tr></thead>
          <tbody>@for (e of events(); track e.id) {
            <tr><td>{{ e.created_at | date:'d MMM yyyy, HH:mm' }}</td><td>{{ e.user_email }}</td><td>{{ e.event.replace('_', ' ') }}</td><td>{{ e.from_plan || '—' }} → {{ e.to_plan || '—' }}</td><td>{{ e.actor_email || 'system' }}</td></tr>
          } @empty { <tr><td colspan="5" class="hint">No events yet.</td></tr> }</tbody>
        </table></div>
      </section>
    }
  </div>
  `
})
export class AdminBillingComponent implements OnInit {
  private svc = inject(AdminBillingService);
  private route = inject(ActivatedRoute);
  readonly tabs: { key: Tab; label: string }[] = [
    { key: 'overview', label: 'Overview' }, { key: 'plans', label: 'Plans' }, { key: 'subscriptions', label: 'Subscriptions' },
    { key: 'payments', label: 'Payments' }, { key: 'support', label: 'Support' }, { key: 'integrations', label: 'Integrations' },
    { key: 'events', label: 'Audit log' }
  ];
  tab = signal<Tab>('overview');
  ov = signal<any>(null);
  plans = signal<any[]>([]);
  featureKeys = signal<string[]>([]);
  subs = signal<any[]>([]);
  detail = signal<any>(null);
  payments = signal<any[]>([]);
  tickets = signal<any[]>([]);
  integ = signal<any>(null);
  events = signal<any[]>([]);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  subQ = ''; subStatus = ''; payFilter = 'awaiting'; payQ = ''; ticketFilter = '';
  replies: Record<string, string> = {};
  override: any = { planId: '', status: 'active', billingCycle: 'monthly', endDate: '', note: '' };

  ngOnInit(): void {
    const t = this.route.snapshot.queryParamMap.get('tab') as Tab | null;
    this.loadPlans();
    this.open(t && this.tabs.some((x) => x.key === t) ? t : 'overview');
  }

  private fail = (e: any) => this.error.set(apiError(e));
  private flash(msg: string): void { this.error.set(null); this.message.set(msg); setTimeout(() => this.message.set(null), 5000); }

  label(key: string): string {
    if (key === 'multiLocation') return 'Multi-location support';
    const entry = PLAN_FEATURE_CATALOG.find((c) => c.key === key);
    return entry ? entry.label({}) : key;
  }

  open(t: Tab): void {
    this.tab.set(t); this.error.set(null);
    if (t === 'overview') this.svc.overview().subscribe({ next: (o) => this.ov.set(o), error: this.fail });
    if (t === 'subscriptions') this.loadSubs();
    if (t === 'payments') this.loadPayments();
    if (t === 'support') this.loadTickets();
    if (t === 'integrations') this.svc.integrations().subscribe({ next: (i) => this.integ.set(i), error: this.fail });
    if (t === 'events') this.svc.events().subscribe({ next: (r) => this.events.set(r.events || []), error: this.fail });
  }

  loadPlans(): void {
    this.svc.plans().subscribe({
      next: (r) => {
        this.featureKeys.set(r.feature_keys || []);
        this.plans.set((r.plans || []).map((p: any) => ({ ...p, features: { ...(p.features || {}) }, monthly_price: Number(p.monthly_price), yearly_price: Number(p.yearly_price) })));
      },
      error: this.fail
    });
  }

  savePlan(p: any): void {
    const features: Record<string, boolean> = {};
    for (const k of this.featureKeys()) features[k] = !!p.features[k];
    this.svc.updatePlan(p.id, {
      name: p.name, monthly_price: Number(p.monthly_price), yearly_price: Number(p.yearly_price),
      max_locations: Number(p.max_locations), max_menu_items: Number(p.max_menu_items), display_order: Number(p.display_order),
      is_active: !!p.is_active, is_popular: !!p.is_popular, features
    }).subscribe({ next: () => { this.flash(`${p.name} saved.`); this.loadPlans(); }, error: this.fail });
  }

  loadSubs(): void {
    const params: Record<string, string> = {};
    if (this.subQ.trim()) params['q'] = this.subQ.trim();
    if (this.subStatus) params['status'] = this.subStatus;
    this.svc.subscriptions(params).subscribe({ next: (r) => this.subs.set(r.subscriptions || []), error: this.fail });
  }

  openUser(userId: string): void {
    this.svc.userDetail(userId).subscribe({
      next: (d) => { this.detail.set(d); this.override = { planId: d.entitlements.plan_id || '', status: 'active', billingCycle: 'monthly', endDate: '', note: '' }; },
      error: this.fail
    });
  }

  applyOverride(userId: string): void {
    if (!confirm('Change this customer\'s plan now? They are notified and the change is logged.')) return;
    const body = { ...this.override, endDate: this.override.endDate || null };
    this.svc.setSubscription(userId, body).subscribe({ next: () => { this.flash('Plan updated.'); this.openUser(userId); this.loadSubs(); }, error: this.fail });
  }

  cancelPending(userId: string): void {
    this.svc.cancelPending(userId).subscribe({ next: () => { this.flash('Scheduled change cancelled.'); this.openUser(userId); }, error: this.fail });
  }

  loadPayments(): void {
    const params: Record<string, string> = {};
    if (this.payFilter) params['status'] = this.payFilter;
    if (this.payFilter === 'awaiting') params['method'] = 'bank_transfer';
    if (this.payQ.trim()) params['q'] = this.payQ.trim();
    this.svc.payments(params).subscribe({ next: (r) => this.payments.set(r.payments || []), error: this.fail });
  }

  confirmPayment(p: any): void {
    if (!confirm(`Confirm that R${Number(p.amount).toFixed(2)} with reference ${p.reference} has arrived? This activates the purchase.`)) return;
    this.svc.confirmPayment(p.reference).subscribe({ next: () => { this.flash(`${p.reference} confirmed and activated.`); this.loadPayments(); }, error: this.fail });
  }

  rejectPayment(p: any): void {
    const reason = prompt('Reason (shown in the audit trail):', 'Payment not received');
    if (reason === null) return;
    this.svc.rejectPayment(p.reference, reason).subscribe({ next: () => { this.flash('Payment rejected.'); this.loadPayments(); }, error: this.fail });
  }

  loadTickets(): void {
    this.svc.support(this.ticketFilter).subscribe({ next: (r) => this.tickets.set(r.tickets || []), error: this.fail });
  }

  reply(t: any, status: string): void {
    const text = (this.replies[t.id] || '').trim();
    this.svc.updateTicket(t.id, { status, ...(text ? { admin_response: text } : {}) }).subscribe({
      next: () => { this.flash(text ? 'Reply sent.' : 'Ticket updated.'); delete this.replies[t.id]; this.loadTickets(); },
      error: this.fail
    });
  }

  setTicket(t: any, status: string): void {
    this.svc.updateTicket(t.id, { status }).subscribe({ next: () => this.loadTickets(), error: this.fail });
  }

  runLifecycle(): void {
    this.svc.runLifecycle().subscribe({
      next: (r) => this.flash(`Done: ${r.summary.applied} downgrades applied, ${r.summary.expired} plans expired, ${r.summary.reminded} reminders sent.`),
      error: this.fail
    });
  }

  revokeKey(k: any): void {
    if (!confirm(`Revoke the API key of ${k.email}?`)) return;
    this.svc.revokeKey(k.user_id).subscribe({ next: () => this.open('integrations'), error: this.fail });
  }

  disableHook(w: any): void {
    if (!confirm(`Disable the webhook ${w.url}?`)) return;
    this.svc.disableWebhook(w.id).subscribe({ next: () => this.open('integrations'), error: this.fail });
  }
}
