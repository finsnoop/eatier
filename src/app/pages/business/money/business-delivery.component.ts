import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MerchantMoneyService, money } from '../../../core/services/merchant-money.service';
import { apiError } from '../../../core/services/plan-features.service';
import { Locked, UpgradeNoticeComponent, lockedFrom } from '../plan-features/upgrade-notice';

/** Delivery with the restaurant's own drivers: assign, share the driver link, follow progress; drivers; charges. */
@Component({
  selector: 'app-business-delivery',
  standalone: true,
  imports: [CommonModule, FormsModule, UpgradeNoticeComponent],
  styleUrl: '../plan-features/plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Delivery</h1>
        <p>Deliver with your own drivers. Send each driver a link; diners follow their order live.</p>
      </div>
      <button type="button" class="btn-secondary" (click)="refresh()">Refresh</button>
    </header>

    @if (locked(); as l) {
      <app-upgrade-notice [locked]="l" title="Delivery" />
    } @else {
      @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
      @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

      <div class="tabs" role="tablist">
        <button type="button" role="tab" [class.active]="tab() === 'live'" (click)="tab.set('live'); loadDeliveries()">Deliveries @if (deliveries().length) { ({{ deliveries().length }}) }</button>
        <button type="button" role="tab" [class.active]="tab() === 'drivers'" (click)="tab.set('drivers')">Drivers</button>
        <button type="button" role="tab" [class.active]="tab() === 'settings'" (click)="tab.set('settings')">Delivery charges</button>
        <button type="button" role="tab" [class.active]="tab() === 'history'" (click)="tab.set('history'); loadHistory()">History</button>
      </div>

      @if (tab() === 'live') {
        @if (!activeDrivers().length) { <div class="alert info">Add your drivers first (Drivers tab), then assign them to orders here.</div> }
        @if (!deliveries().length) {
          <div class="card empty">No deliveries waiting. Accepted delivery orders appear here.</div>
        } @else {
          <div class="grid">
            @for (d of deliveries(); track d.order_id) {
              <article class="order-card">
                <div class="row">
                  <strong>#{{ d.order_number }}</strong>
                  <span class="badge" [class]="badge(d.status)">{{ d.status_label }}</span>
                  <span class="spacer"></span>
                  <span class="meta">{{ d.created_at | date:'HH:mm' }}</span>
                </div>
                <p class="meta">{{ d.customer_name }} @if (d.customer_phone) { · <a [href]="'tel:' + d.customer_phone">{{ d.customer_phone }}</a> }</p>
                <p>{{ address(d.delivery_address) }}</p>
                @if (d.delivery_instructions) { <p class="meta">Note: {{ d.delivery_instructions }}</p> }
                <p class="meta">Order {{ d.order_status }} ·
                  @if (d.payment_method === 'cash' && d.payment_status !== 'paid') { collect {{ fmt(d.total_amount) }} cash } @else { paid online }
                  · your delivery charge {{ fmt(d.delivery_courier_fee) }}</p>

                @if (d.status === 'pending' || d.status === 'assigned') {
                  <label class="field" style="margin:.5rem 0">Driver
                    <select [ngModel]="d.driver_id || ''" (ngModelChange)="assign(d, $event)" [disabled]="busy() === d.order_id || d.order_status === 'pending'">
                      <option value="" disabled>Choose a driver</option>
                      @for (dr of activeDrivers(); track dr.id) { <option [value]="dr.id">{{ dr.name }}@if (dr.active_deliveries) { ({{ dr.active_deliveries }} out) }</option> }
                    </select>
                  </label>
                  @if (d.order_status === 'pending') { <p class="meta">Accept the order on the Orders page first.</p> }
                }
                @if (links()[d.order_id]; as link) {
                  <div class="secret">{{ link.driverLink }}</div>
                  <div class="row">
                    <button type="button" class="btn-secondary" (click)="copy(link.driverLink)">Copy driver link</button>
                    @if (link.driver?.phone) { <a class="btn-secondary" [href]="whatsapp(link, d)" target="_blank" rel="noopener">Send by WhatsApp</a> }
                  </div>
                } @else if (d.driver_id && (d.status === 'assigned' || d.status === 'picked_up' || d.status === 'on_the_way')) {
                  <button type="button" class="btn-link" (click)="showLink(d)">Show driver link</button>
                }
                <div class="row" style="margin-top:.5rem">
                  @if (d.status === 'assigned') { <button type="button" class="btn-secondary" (click)="setStatus(d, 'picked_up')" [disabled]="busy() === d.order_id">Picked up</button> }
                  @if (d.status === 'picked_up' || d.status === 'on_the_way') {
                    <button type="button" class="btn-primary" (click)="setStatus(d, 'delivered')" [disabled]="busy() === d.order_id">Delivered</button>
                    <button type="button" class="btn-danger" (click)="fail(d)" [disabled]="busy() === d.order_id">Could not deliver</button>
                  }
                </div>
              </article>
            }
          </div>
        }
      }

      @if (tab() === 'drivers') {
        <section class="card">
          <h2>Add a driver</h2>
          <p class="hint">Drivers don't need an Itiyum account. They get a private link for each delivery.</p>
          <form (ngSubmit)="addDriver()" class="grid">
            <label class="field">Name <input name="name" [(ngModel)]="nd.name" required maxlength="120"></label>
            <label class="field">Mobile number <input name="phone" [(ngModel)]="nd.phone" required maxlength="40" inputmode="tel" placeholder="+27 82 123 4567"></label>
            <label class="field">Vehicle <span class="sub">Optional, shown to the diner</span><input name="vehicle" [(ngModel)]="nd.vehicle" maxlength="60" placeholder="Red scooter"></label>
            <div class="row" style="grid-column:1/-1"><button type="submit" class="btn-primary" [disabled]="!!busy()">Add driver</button></div>
          </form>
        </section>
        @if (drivers().length) {
          <section class="card table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Mobile</th><th>Vehicle</th><th>Out now</th><th></th></tr></thead>
              <tbody>
                @for (dr of drivers(); track dr.id) {
                  <tr [style.opacity]="dr.is_active ? 1 : .55">
                    <td>{{ dr.name }}</td><td>{{ dr.phone }}</td><td>{{ dr.vehicle || '—' }}</td><td>{{ dr.active_deliveries }}</td>
                    <td><button type="button" class="btn-link" (click)="toggleDriver(dr)">{{ dr.is_active ? 'Remove' : 'Bring back' }}</button></td>
                  </tr>
                }
              </tbody>
            </table>
          </section>
        }
      }

      @if (tab() === 'settings') {
        <section class="card">
          <h2>What you charge for delivery</h2>
          <p class="hint">Diners pay your delivery charge plus Itiyum's service fee of {{ fee()?.percent }}% (at least {{ fmt(fee()?.min) }},
            at most {{ fmt(fee()?.max) }}), shown as one delivery fee. Your charge stays yours.</p>
          <form (ngSubmit)="saveSettings()" class="grid">
            <label class="field">Charge by
              <select name="feeMode" [(ngModel)]="s.fee_mode">
                <option value="flat">One flat charge</option>
                <option value="distance">Distance</option>
              </select>
            </label>
            @if (s.fee_mode === 'flat') {
              <label class="field">Flat charge (R) <input type="number" name="flatFee" [(ngModel)]="s.flat_fee" min="0" max="500" step="1"></label>
            } @else {
              <label class="field">Base charge (R) <input type="number" name="baseFee" [(ngModel)]="s.base_fee" min="0" max="500"></label>
              <label class="field">Per km (R) <input type="number" name="perKm" [(ngModel)]="s.per_km" min="0" max="100" step="0.5"></label>
              <label class="field">Smallest charge (R) <input type="number" name="minFee" [(ngModel)]="s.min_fee" min="0" max="500"></label>
              <label class="field">Largest charge (R) <input type="number" name="maxFee" [(ngModel)]="s.max_fee" min="0" max="1000"></label>
            }
            <label class="field">Deliver up to (km) <input type="number" name="maxKm" [(ngModel)]="s.max_distance_km" min="0.5" max="100" step="0.5"></label>
            <label class="field">Minimum food order (R) <input type="number" name="minOrder" [(ngModel)]="s.min_order" min="0" max="5000"></label>
            <label class="field">Free delivery from (R) <span class="sub">Leave empty for never</span>
              <input type="number" name="freeOver" [(ngModel)]="s.free_over" min="0" max="10000"></label>
            <label class="field">Preparation time (minutes) <input type="number" name="prep" [(ngModel)]="s.prep_minutes" min="5" max="180"></label>
            @if (s.fee_mode === 'flat' && s.flat_fee > 0) {
              <p class="hint" style="grid-column:1/-1">Diners will see a delivery fee of {{ fmt(preview()) }}.</p>
            }
            <div class="row" style="grid-column:1/-1"><button type="submit" class="btn-primary" [disabled]="!!busy()">Save</button></div>
          </form>
        </section>
      }

      @if (tab() === 'history') {
        @if (!history().length) { <div class="card empty">No deliveries yet.</div> } @else {
          <section class="card table-wrap">
            <table>
              <thead><tr><th>Order</th><th>Date</th><th>Driver</th><th>Status</th><th>Your charge</th></tr></thead>
              <tbody>
                @for (d of history(); track d.order_id) {
                  <tr><td>#{{ d.order_number }}</td><td>{{ d.created_at | date:'d MMM HH:mm' }}</td><td>{{ d.driver_name || '—' }}</td>
                    <td><span class="badge" [class]="badge(d.status)">{{ d.status_label }}</span>@if (d.failed_reason) { <div class="meta">{{ d.failed_reason }}</div> }</td>
                    <td>{{ fmt(d.delivery_courier_fee) }}</td></tr>
                }
              </tbody>
            </table>
          </section>
        }
      }
    }
  </div>
  `
})
export class BusinessDeliveryComponent implements OnInit, OnDestroy {
  private svc = inject(MerchantMoneyService);
  tab = signal<'live' | 'drivers' | 'settings' | 'history'>('live');
  deliveries = signal<any[]>([]);
  history = signal<any[]>([]);
  drivers = signal<any[]>([]);
  links = signal<Record<string, any>>({});
  fee = signal<any>(null);
  locked = signal<Locked | null>(null);
  busy = signal<string | null>(null);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  s: any = {};
  nd: any = {};
  fmt = money;
  private timer: any;

  ngOnInit(): void {
    this.refresh();
    this.timer = setInterval(() => { if (this.tab() === 'live' && !this.locked() && typeof document !== 'undefined' && !document.hidden) this.loadDeliveries(); }, 30000);
  }
  ngOnDestroy(): void { clearInterval(this.timer); }

  refresh(): void {
    this.loadDeliveries();
    this.loadDrivers();
    this.svc.deliverySettings().subscribe({ next: (r) => { this.s = { ...r.settings }; this.fee.set(r.serviceFee); }, error: () => {} });
  }

  private onError(e: any, fallback: string): void {
    this.locked.set(lockedFrom(e));
    if (!this.locked()) this.error.set(apiError(e, fallback));
  }

  loadDeliveries(): void { this.svc.deliveries('active').subscribe({ next: (r) => this.deliveries.set(r.deliveries || []), error: (e) => this.onError(e, 'Could not load deliveries.') }); }
  loadHistory(): void { this.svc.deliveries('all').subscribe({ next: (r) => this.history.set(r.deliveries || []), error: (e) => this.onError(e, 'Could not load deliveries.') }); }
  loadDrivers(): void { this.svc.drivers().subscribe({ next: (r) => this.drivers.set(r.drivers || []), error: () => {} }); }
  activeDrivers(): any[] { return this.drivers().filter((d) => d.is_active); }

  badge(s: string): string { return ({ pending: 'pending', assigned: 'confirmed', picked_up: 'preparing', on_the_way: 'preparing', delivered: 'delivered', failed: 'failed', cancelled: 'cancelled' } as any)[s] || ''; }
  address(a: any): string {
    const o = typeof a === 'string' ? (() => { try { return JSON.parse(a); } catch { return { addressLine1: a }; } })() : (a || {});
    return [o.addressLine1 || o.street, o.addressLine2, o.city, o.postalCode].filter(Boolean).join(', ');
  }
  preview(): number {
    const c = Number(this.s.flat_fee) || 0;
    const f = this.fee() || { percent: 10, min: 2, max: 12 };
    return c + Math.min(f.max, Math.max(f.min, c * f.percent / 100));
  }

  assign(d: any, driverId: string): void {
    this.busy.set(d.order_id);
    this.error.set(null);
    this.svc.assignDriver(d.order_id, driverId).subscribe({
      next: (r) => { this.busy.set(null); this.links.set({ ...this.links(), [d.order_id]: r }); this.message.set(`${r.driver?.name} assigned. Send them the link below.`); this.loadDeliveries(); this.loadDrivers(); },
      error: (e) => { this.busy.set(null); this.error.set(apiError(e)); }
    });
  }
  showLink(d: any): void {
    this.svc.delivery(d.order_id).subscribe({ next: (r) => this.links.set({ ...this.links(), [d.order_id]: r }), error: (e) => this.error.set(apiError(e)) });
  }
  whatsapp(link: any, d: any): string {
    const phone = String(link.driver.phone).replace(/[^\d]/g, '').replace(/^0/, '27');
    const text = `Delivery #${d.order_number}: ${link.driverLink}`;
    return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
  }
  copy(text: string): void {
    navigator.clipboard?.writeText(text).then(() => this.message.set('Link copied.'), () => this.message.set(text));
  }

  setStatus(d: any, status: string, note?: string): void {
    this.busy.set(d.order_id);
    this.error.set(null);
    this.svc.setDeliveryStatus(d.order_id, status, note).subscribe({
      next: () => { this.busy.set(null); this.message.set(status === 'delivered' ? `Order #${d.order_number} delivered.` : 'Updated.'); this.loadDeliveries(); },
      error: (e) => { this.busy.set(null); this.error.set(apiError(e)); }
    });
  }
  fail(d: any): void {
    const note = prompt('What went wrong? The diner will be told you will contact them.');
    if (note) this.setStatus(d, 'failed', note);
  }

  addDriver(): void {
    this.busy.set('driver');
    this.error.set(null);
    this.svc.addDriver(this.nd).subscribe({
      next: () => { this.busy.set(null); this.message.set(`${this.nd.name} added.`); this.nd = {}; this.loadDrivers(); },
      error: (e) => { this.busy.set(null); this.onError(e, 'Could not add the driver.'); }
    });
  }
  toggleDriver(dr: any): void {
    this.svc.updateDriver(dr.id, { isActive: !dr.is_active }).subscribe({ next: () => this.loadDrivers(), error: (e) => this.error.set(apiError(e)) });
  }

  saveSettings(): void {
    this.busy.set('settings');
    this.error.set(null);
    const x = this.s;
    this.svc.saveDeliverySettings({
      feeMode: x.fee_mode, flatFee: x.flat_fee, baseFee: x.base_fee, perKm: x.per_km, minFee: x.min_fee, maxFee: x.max_fee,
      maxDistanceKm: x.max_distance_km, minOrder: x.min_order, freeOver: x.free_over === '' || x.free_over == null ? null : x.free_over, prepMinutes: x.prep_minutes
    }).subscribe({
      next: (r) => { this.busy.set(null); this.s = { ...r.settings }; this.message.set('Delivery charges saved.'); },
      error: (e) => { this.busy.set(null); this.onError(e, 'Could not save.'); }
    });
  }
}
