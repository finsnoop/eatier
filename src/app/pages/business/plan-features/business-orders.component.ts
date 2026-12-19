import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PlanFeaturesService, apiError } from '../../../core/services/plan-features.service';
import { Locked, UpgradeNoticeComponent, lockedFrom } from './upgrade-notice';

const NEXT: Record<string, { status: string; label: string }[]> = {
  pending: [{ status: 'confirmed', label: 'Accept' }, { status: 'cancelled', label: 'Decline' }],
  confirmed: [{ status: 'preparing', label: 'Start preparing' }, { status: 'cancelled', label: 'Cancel' }],
  preparing: [{ status: 'ready', label: 'Mark ready' }, { status: 'cancelled', label: 'Cancel' }],
  ready: [{ status: 'completed', label: 'Collected / served' }, { status: 'delivered', label: 'Delivered' }],
  delivered: [{ status: 'completed', label: 'Complete' }]
};

@Component({
  selector: 'app-business-orders',
  standalone: true,
  imports: [CommonModule, UpgradeNoticeComponent],
  styleUrl: './plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Online Orders</h1>
        <p>Accept, prepare and complete orders placed on your Itiyum page. Diners are notified at every step.</p>
      </div>
      <button type="button" class="btn-secondary" (click)="load()" [disabled]="loading()">Refresh</button>
    </header>

    @if (locked(); as l) {
      <app-upgrade-notice [locked]="l" title="Online ordering" />
    } @else {
      @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
      @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

      <div class="tabs" role="tablist">
        @for (t of tabs; track t.key) {
          <button type="button" role="tab" [class.active]="filter() === t.key" [attr.aria-selected]="filter() === t.key" (click)="setFilter(t.key)">
            {{ t.label }} @if (count(t.key) > 0) { ({{ count(t.key) }}) }
          </button>
        }
      </div>

      @if (loading() && !orders().length) {
        <p class="empty">Loading orders…</p>
      } @else if (!orders().length) {
        <div class="card empty">No {{ filter() === 'active' ? 'open' : filter() }} orders right now. New orders appear here automatically.</div>
      } @else {
        <div class="grid">
          @for (o of orders(); track o.id) {
            <article class="order-card">
              <div class="row">
                <strong>#{{ o.order_number }}</strong>
                <span class="badge" [class]="o.status">{{ o.status }}</span>
                <span class="spacer"></span>
                <span class="meta">{{ o.created_at | date:'d MMM, HH:mm' }}</span>
              </div>
              <div class="meta">{{ o.customer_name }} @if (o.customer_phone) { · {{ o.customer_phone }} } · {{ o.order_type | titlecase }}</div>
              <ul class="items">
                @for (it of itemsOf(o); track $index) {
                  <li>{{ it.quantity || 1 }} × {{ it.name || it.item_name || it.title || 'Item' }}</li>
                }
              </ul>
              @if (o.delivery_instructions) { <p class="meta">Note: {{ o.delivery_instructions }}</p> }
              <div class="row">
                <strong>R{{ o.total_amount | number:'1.2-2' }}</strong>
                <span class="meta">{{ o.payment_method || 'cash' }} · {{ o.payment_status }}</span>
              </div>
              @if (actions(o.status).length) {
                <div class="row" style="margin-top:.6rem">
                  @for (a of actions(o.status); track a.status) {
                    <button type="button" [class]="a.status === 'cancelled' ? 'btn-danger' : 'btn-primary'" [disabled]="busy() === o.id" (click)="move(o, a.status)">{{ a.label }}</button>
                  }
                </div>
              }
            </article>
          }
        </div>
      }
    }
  </div>
  `
})
export class BusinessOrdersComponent implements OnInit, OnDestroy {
  private svc = inject(PlanFeaturesService);
  readonly tabs = [
    { key: 'active', label: 'Open' }, { key: 'pending', label: 'New' }, { key: 'preparing', label: 'Preparing' },
    { key: 'ready', label: 'Ready' }, { key: 'completed', label: 'Completed' }, { key: 'cancelled', label: 'Cancelled' }
  ];
  orders = signal<any[]>([]);
  counts = signal<Record<string, number>>({});
  filter = signal('active');
  loading = signal(false);
  busy = signal<string | null>(null);
  locked = signal<Locked | null>(null);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  private timer: any;

  ngOnInit(): void {
    this.load();
    // Keep the board fresh while the page is open
    this.timer = setInterval(() => { if (!this.locked() && typeof document !== 'undefined' && !document.hidden) this.load(true); }, 30000);
  }
  ngOnDestroy(): void { clearInterval(this.timer); }

  setFilter(f: string): void { this.filter.set(f); this.load(); }

  count(key: string): number {
    const c = this.counts();
    if (key === 'active') return (c['pending'] || 0) + (c['confirmed'] || 0) + (c['preparing'] || 0) + (c['ready'] || 0);
    return c[key] || 0;
  }

  load(silent = false): void {
    if (!silent) this.loading.set(true);
    const f = this.filter();
    this.svc.orders(f === 'active' ? undefined : f).subscribe({
      next: (res) => {
        const all = res.orders || [];
        this.orders.set(f === 'active' ? all.filter((o: any) => ['pending', 'confirmed', 'preparing', 'ready', 'delivered'].includes(o.status)) : all);
        this.counts.set(res.counts || {});
        this.loading.set(false);
      },
      error: (e) => {
        this.loading.set(false);
        this.locked.set(lockedFrom(e));
        if (!this.locked()) this.error.set(apiError(e, 'Could not load orders.'));
      }
    });
  }

  actions(status: string) { return NEXT[status] || []; }

  itemsOf(o: any): any[] {
    const items = typeof o.items === 'string' ? (() => { try { return JSON.parse(o.items); } catch { return []; } })() : o.items;
    return Array.isArray(items) ? items : [];
  }

  move(o: any, status: string): void {
    if (status === 'cancelled' && !confirm(`Cancel order #${o.order_number}? The diner will be notified.`)) return;
    this.busy.set(o.id);
    this.error.set(null);
    this.svc.setOrderStatus(o.id, status).subscribe({
      next: () => { this.busy.set(null); this.message.set(`Order #${o.order_number} is now ${status}.`); this.load(true); },
      error: (e) => { this.busy.set(null); this.error.set(apiError(e, 'Could not update the order.')); }
    });
  }
}
