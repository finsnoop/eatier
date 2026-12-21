import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';

const STEPS = [
  { key: 'pending', label: 'Order received' },
  { key: 'assigned', label: 'Driver assigned' },
  { key: 'picked_up', label: 'Picked up' },
  { key: 'on_the_way', label: 'On the way' },
  { key: 'delivered', label: 'Delivered' }
];

/** The diner's live delivery view (/track/:token). No sign-in needed: the link is the key. */
@Component({
  selector: 'app-track-delivery',
  standalone: true,
  imports: [CommonModule, RouterLink],
  styles: [`
    :host { display: block; background: #fffdf9; min-height: 100vh; font-family: 'Inter', system-ui, sans-serif; color: #344b5d; }
    .wrap { max-width: 560px; margin: 0 auto; padding: 1.5rem 1rem 3rem; }
    h1 { font-size: 1.5rem; margin: .25rem 0; }
    .muted { color: #526271; font-size: .9rem; }
    .card { background: #fff; border: 1px solid rgba(50,72,89,.1); border-radius: 1rem; padding: 1.1rem 1.25rem; margin-top: 1rem; box-shadow: 0 4px 24px rgba(50,72,89,.06); }
    ol { list-style: none; padding: 0; margin: 0; }
    li { display: flex; gap: .75rem; align-items: center; padding: .45rem 0; color: #9aa5ae; }
    li .dot { width: 14px; height: 14px; border-radius: 50%; border: 2px solid #d7bd96; flex: none; }
    li.done { color: #344b5d; } li.done .dot { background: #d7bd96; }
    li.now { font-weight: 700; color: #344b5d; } li.now .dot { background: #415f77; border-color: #415f77; }
    li time { margin-left: auto; font-size: .8rem; color: #526271; }
    .btn { display: inline-block; padding: .6rem 1rem; border-radius: .6rem; background: #344b5d; color: #fff; text-decoration: none; font-weight: 600; margin-right: .5rem; margin-top: .5rem; }
    .btn.light { background: #fff; color: #344b5d; border: 1px solid rgba(50,72,89,.2); }
    .alert { background: #fdeceb; color: #9b2c2c; border-radius: .75rem; padding: .8rem 1rem; margin-top: 1rem; }
  `],
  template: `
  <main class="wrap">
    <a routerLink="/" class="muted">Itiyum</a>
    @if (error()) {
      <h1>Tracking not available</h1>
      <p class="muted">{{ error() }}</p>
    } @else if (t(); as t) {
      <p class="muted">Order #{{ t.orderNumber }} · {{ t.restaurant.name }}</p>
      <h1>{{ headline(t) }}</h1>
      @if (t.etaAt && !ended(t)) { <p class="muted">Expected around {{ t.etaAt | date:'HH:mm' }}</p> }
      @if (t.status === 'failed') { <div class="alert" role="alert">The restaurant could not complete the delivery and will contact you.</div> }
      @if (t.status === 'cancelled') { <div class="alert" role="alert">This order was cancelled. Any online payment is refunded automatically.</div> }

      @if (t.status !== 'failed' && t.status !== 'cancelled') {
        <section class="card" aria-label="Progress">
          <ol>
            @for (s of steps; track s.key; let i = $index) {
              <li [class.done]="i < stepIndex(t)" [class.now]="i === stepIndex(t)">
                <span class="dot"></span><span>{{ s.label }}</span>
                @if (timeOf(t, s.key); as at) { <time>{{ at | date:'HH:mm' }}</time> }
              </li>
            }
          </ol>
        </section>
      }

      @if (t.driver) {
        <section class="card">
          <strong>{{ t.driver.name }}</strong> is bringing your order@if (t.driver.vehicle) { ({{ t.driver.vehicle }}) }.
          <div>
            @if (t.location) { <a class="btn" [href]="mapUrl(t.location)" target="_blank" rel="noopener">See where your driver is</a> }
            @if (t.driver.phone) { <a class="btn light" [href]="'tel:' + t.driver.phone">Call driver</a> }
          </div>
          @if (t.location) { <p class="muted">Updated {{ t.location.at | date:'HH:mm' }}</p> }
        </section>
      }
      <section class="card">
        Questions about your order? @if (t.restaurant.phone) { <a [href]="'tel:' + t.restaurant.phone">Call {{ t.restaurant.name }}</a> } @else { Contact {{ t.restaurant.name }}. }
      </section>
      @if (!ended(t)) { <p class="muted" style="margin-top:1rem">This page updates by itself.</p> }
    } @else {
      <p class="muted">Loading…</p>
    }
  </main>
  `
})
export class TrackDeliveryComponent implements OnInit, OnDestroy {
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  readonly steps = STEPS;
  t = signal<any>(null);
  error = signal<string | null>(null);
  private timer: any;
  private token = '';

  ngOnInit(): void {
    this.token = this.route.snapshot.paramMap.get('token') || '';
    this.load();
    this.timer = setInterval(() => { if (!this.t() || !this.ended(this.t())) this.load(); }, 15000);
  }
  ngOnDestroy(): void { clearInterval(this.timer); }

  load(): void {
    this.http.get<any>(`${environment.apiUrl}/delivery/track/${encodeURIComponent(this.token)}`).subscribe({
      next: (r) => { this.t.set(r.tracking); this.error.set(null); },
      error: () => { if (!this.t()) this.error.set('This tracking link is not valid. Check the link in your order confirmation.'); }
    });
  }

  ended(t: any): boolean { return ['delivered', 'failed', 'cancelled'].includes(t.status); }
  stepIndex(t: any): number { return STEPS.findIndex((s) => s.key === t.status); }
  timeOf(t: any, key: string): string | null { return (t.timeline || []).filter((e: any) => e.status === key).map((e: any) => e.at).pop() || null; }
  headline(t: any): string {
    return ({ pending: 'The restaurant is preparing your order', assigned: 'A driver is on the way to the restaurant', picked_up: 'Your order has been collected',
      on_the_way: 'Your order is on its way', delivered: 'Delivered. Enjoy your meal!', failed: 'Delivery problem', cancelled: 'Order cancelled' } as any)[t.status] || t.statusLabel;
  }
  mapUrl(l: any): string { return `https://www.google.com/maps?q=${l.lat},${l.lng}`; }
}
