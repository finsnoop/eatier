import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { MerchantMoneyService, money } from '../../../core/services/merchant-money.service';
import { apiError } from '../../../core/services/plan-features.service';
import { environment } from '../../../../environments/environment';

const UNIT: Record<string, string> = { per_day: 'day', per_week: 'week', per_month: 'month' };

/** Self-service promotions: pick a placement, see the price, pay by card, invoice or plan credits. */
@Component({
  selector: 'app-business-promotions',
  standalone: true,
  imports: [CommonModule, FormsModule],
  styleUrl: '../plan-features/plan-page.scss',
  styles: [`
    .product { border: 1px solid rgba(50,72,89,.1); border-radius: .875rem; padding: 1rem; background: #fff; cursor: pointer; text-align: left; font: inherit; color: inherit; }
    .product.on { outline: 2px solid #415f77; }
    .product .price { font-weight: 800; margin-top: .4rem; }
    .product p { color: #526271; font-size: .875rem; margin: .35rem 0 0; }
    .sponsored { font-size: .75rem; font-weight: 700; color: #785632; }
  `],
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Promotions</h1>
        <p>Get in front of more diners. Paid placements are always labelled "Sponsored". Offers only go to diners who asked for them.</p>
      </div>
      @if (credits() > 0) { <span class="badge active">{{ fmt(credits()) }} plan credit left this month</span> }
    </header>

    @if (returned() === 'success') { <div class="alert ok" role="status">Payment received. Your promotion starts once the payment is confirmed, usually within a minute.</div> }
    @if (returned() === 'failed') { <div class="alert err" role="alert">The payment did not go through, so the promotion was not started.</div> }
    @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
    @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

    <div class="tabs" role="tablist">
      <button type="button" role="tab" [class.active]="tab() === 'new'" (click)="tab.set('new')">New promotion</button>
      <button type="button" role="tab" [class.active]="tab() === 'mine'" (click)="tab.set('mine'); loadMine()">My promotions</button>
    </div>

    @if (tab() === 'new') {
      <div class="grid">
        @for (p of products(); track p.code) {
          <button type="button" class="product" [class.on]="sel()?.code === p.code" (click)="choose(p)" [attr.aria-pressed]="sel()?.code === p.code">
            <strong>{{ p.name }}</strong>
            <p>{{ p.description }}</p>
            <div class="price">{{ priceText(p) }}</div>
          </button>
        }
      </div>

      @if (sel(); as p) {
        <section class="card" style="margin-top:1.25rem">
          <h2>{{ p.name }}</h2>
          <form (ngSubmit)="buy()" class="grid">
            @if (p.pricing_model === 'per_day' || p.pricing_model === 'per_week') {
              <label class="field">How many {{ unit(p) }}s
                <input type="number" name="quantity" [(ngModel)]="f.quantity" min="1" max="52" (change)="quote()">
              </label>
            }
            @if (p.pricing_model !== 'per_send' && p.pricing_model !== 'per_month') {
              <label class="field">Start date
                <input type="date" name="startDate" [(ngModel)]="f.startDate" [min]="today">
              </label>
            }
            @if (p.pricing_model === 'cpc') {
              <label class="field">Budget (R) <span class="sub">Prepaid; unspent money comes back if you stop</span>
                <input type="number" name="budget" [(ngModel)]="f.budget" min="50" step="10" (change)="quote()">
              </label>
              <label class="field">Price per click (R) <span class="sub">At least {{ fmt(p.price) }}. Higher bids show first</span>
                <input type="number" name="bid" [(ngModel)]="f.bid" [min]="p.price" step="0.1">
              </label>
              <label class="field">Daily limit (R) <span class="sub">Optional</span>
                <input type="number" name="dailyCap" [(ngModel)]="f.dailyCap" min="0" step="10">
              </label>
              <label class="field" style="grid-column:1/-1">Search words <span class="sub">Separate with commas, e.g. curry, biryani, halaal</span>
                <input name="keywords" [(ngModel)]="f.keywords" maxlength="300">
              </label>
            }
            @if (p.requires_target === 'city') {
              <label class="field">City <span class="sub">Leave empty for your own city{{ business()?.city ? ' (' + business()?.city + ')' : '' }}</span>
                <input name="city" [(ngModel)]="f.city" maxlength="80" (change)="quote()">
              </label>
            }
            @if (p.requires_target === 'category') {
              <label class="field">Cuisine or category
                <input name="category" [(ngModel)]="f.category" maxlength="60" placeholder="e.g. indian">
              </label>
            }
            @if (p.requires_target === 'menu_item') {
              <label class="field">Dish
                <select name="menuItem" [(ngModel)]="f.menuItemId">
                  <option value="" disabled>Choose a dish</option>
                  @for (m of menu(); track m.id) { <option [value]="m.id">{{ m.title }}</option> }
                </select>
              </label>
            }
            @if (p.pricing_model === 'per_send') {
              <label class="field" style="grid-column:1/-1">Headline
                <input name="headline" [(ngModel)]="f.headline" maxlength="80" placeholder="2-for-1 curries this Friday">
              </label>
              <label class="field" style="grid-column:1/-1">Message
                <textarea name="body" [(ngModel)]="f.body" maxlength="240"></textarea>
              </label>
            }
            <label class="field">Pay with
              <select name="payment" [(ngModel)]="f.payment">
                <option value="card">Card now</option>
                <option value="invoice">Add to my monthly invoice</option>
              </select>
            </label>

            @if (q(); as qq) {
              <div class="card" style="grid-column:1/-1;margin:0">
                <div class="row"><span>Price</span><span class="spacer"></span><strong>{{ fmt(qq.total) }}</strong></div>
                @if (qq.creditsApplied > 0) { <div class="row"><span>Plan credit</span><span class="spacer"></span><span>−{{ fmt(qq.creditsApplied) }}</span></div> }
                @if (qq.recipients !== null && qq.recipients !== undefined) { <p class="hint">Reaches about {{ qq.recipients }} diners who opted in to offers.</p> }
                <div class="row"><strong>To pay</strong><span class="spacer"></span><strong>{{ fmt(qq.amountDue) }}</strong></div>
              </div>
            }
            <div class="row" style="grid-column:1/-1">
              <button type="submit" class="btn-primary" [disabled]="busy()">{{ busy() ? 'Working…' : buyLabel() }}</button>
            </div>
          </form>
        </section>
      }
    } @else {
      @if (!mine().length) {
        <div class="card empty">No promotions yet.</div>
      } @else {
        <div class="table-wrap card">
          <table>
            <thead><tr><th>Promotion</th><th>When</th><th>Status</th><th>Seen</th><th>Clicks</th><th>Cost</th><th></th></tr></thead>
            <tbody>
              @for (m of mine(); track m.id) {
                <tr>
                  <td>{{ m.product_name }}<div class="meta">{{ targetText(m) }}</div></td>
                  <td>{{ m.start_date | date:'d MMM' }}@if (m.end_date) { – {{ m.end_date | date:'d MMM' }} }</td>
                  <td><span class="badge" [class]="m.status">{{ statusLabel(m.status) }}</span>
                    @if (m.review_note) { <div class="meta">{{ m.review_note }}</div> }</td>
                  <td>{{ m.recipients ?? m.impressions }}</td>
                  <td>{{ m.clicks }}</td>
                  <td>@if (m.product_code === 'sponsored_search') { {{ fmt(m.spent) }} of {{ fmt(m.budget) }} } @else { {{ fmt(m.price_total) }} }</td>
                  <td>@if (['active', 'scheduled', 'paused'].includes(m.status)) {
                    <button type="button" class="btn-link" (click)="cancel(m)" [disabled]="busy()">Stop</button> }</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    }
  </div>
  `
})
export class BusinessPromotionsComponent implements OnInit {
  private svc = inject(MerchantMoneyService);
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  products = signal<any[]>([]);
  credits = signal(0);
  business = signal<any>(null);
  menu = signal<any[]>([]);
  mine = signal<any[]>([]);
  sel = signal<any>(null);
  q = signal<any>(null);
  tab = signal<'new' | 'mine'>('new');
  busy = signal(false);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  returned = signal<string | null>(null);
  today = new Date().toISOString().slice(0, 10);
  f: any = {};
  fmt = money;

  ngOnInit(): void {
    this.returned.set(this.route.snapshot.queryParamMap.get('status'));
    if (this.returned()) { this.tab.set('mine'); this.loadMine(); }
    this.svc.adProducts().subscribe({
      next: (r) => {
        this.products.set(r.products || []);
        this.credits.set(r.creditsAvailable || 0);
        this.business.set(r.business);
        if (r.business?.id) this.http.get<any[]>(`${environment.apiUrl}/menus/business/${r.business.id}`).subscribe({ next: (m) => this.menu.set(Array.isArray(m) ? m : []), error: () => {} });
      },
      error: (e) => this.error.set(apiError(e, 'Could not load promotions.'))
    });
  }

  loadMine(): void { this.svc.promotions().subscribe({ next: (r) => this.mine.set(r.promotions || []), error: () => {} }); }

  unit(p: any): string { return UNIT[p.pricing_model] || 'unit'; }
  priceText(p: any): string {
    if (p.pricing_model === 'cpc') return `From ${money(p.price)} per click`;
    if (p.pricing_model === 'per_send') return `${money(p.price)} for up to ${p.included_units.toLocaleString()} diners`;
    return `${money(p.price)} per ${this.unit(p)}`;
  }

  choose(p: any): void {
    this.sel.set(p);
    this.f = { quantity: p.pricing_model === 'per_day' ? 7 : 1, startDate: this.today, payment: 'card', budget: 100, bid: p.price, keywords: '', city: '', category: '', menuItemId: '', headline: '', body: '' };
    this.error.set(null);
    this.quote();
  }

  private body(): any {
    const p = this.sel();
    const target: any = {};
    if (this.f.city) target.city = this.f.city;
    if (this.f.category) target.category = this.f.category;
    if (this.f.menuItemId) target.menu_item_id = this.f.menuItemId;
    if (p.pricing_model === 'cpc') target.keywords = String(this.f.keywords || '').split(',').map((k: string) => k.trim()).filter(Boolean);
    return {
      productCode: p.code, quantity: this.f.quantity, budget: this.f.budget, bid: this.f.bid, dailyCap: this.f.dailyCap || null,
      startDate: this.f.startDate, target, payment: this.f.payment, creative: { headline: this.f.headline, body: this.f.body }
    };
  }

  quote(): void {
    if (!this.sel()) return;
    this.svc.quotePromotion(this.body()).subscribe({ next: (r) => this.q.set(r), error: () => this.q.set(null) });
  }

  buyLabel(): string {
    const due = this.q()?.amountDue;
    if (due === 0) return 'Start with plan credit';
    return this.f.payment === 'invoice' ? 'Start now, add to invoice' : `Pay ${due ? money(due) : ''} by card`;
  }

  buy(): void {
    this.busy.set(true);
    this.error.set(null);
    this.svc.buyPromotion(this.body()).subscribe({
      next: (r) => {
        if (r.paymentUrl) { window.location.href = r.paymentUrl; return; }
        this.busy.set(false);
        this.message.set(r.promotion?.status === 'completed' ? 'Your campaign was sent.' : 'Your promotion is booked.');
        this.sel.set(null);
        this.tab.set('mine');
        this.loadMine();
        this.svc.adProducts().subscribe({ next: (x) => this.credits.set(x.creditsAvailable || 0), error: () => {} });
      },
      error: (e) => { this.busy.set(false); this.error.set(apiError(e, 'Could not book this promotion.')); }
    });
  }

  cancel(m: any): void {
    if (!confirm(`Stop "${m.product_name}"?${m.product_code === 'sponsored_search' ? ' Unspent budget comes back to you.' : ''}`)) return;
    this.busy.set(true);
    this.svc.cancelPromotion(m.id).subscribe({
      next: (r) => { this.busy.set(false); this.message.set(r.returned > 0 ? `Stopped. ${money(r.returned)} comes back to you.` : 'Stopped.'); this.loadMine(); },
      error: (e) => { this.busy.set(false); this.error.set(apiError(e)); }
    });
  }

  statusLabel(s: string): string {
    return ({ pending_payment: 'Awaiting payment', scheduled: 'Booked', active: 'Running', paused: 'Paused by Itiyum', completed: 'Finished', cancelled: 'Stopped', rejected: 'Not approved' } as any)[s] || s;
  }
  targetText(m: any): string {
    const t = m.target || {};
    return [t.city, t.category, (t.keywords || []).join(', '), m.creative?.headline].filter(Boolean).join(' · ');
  }
}
