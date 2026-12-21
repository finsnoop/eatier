import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';

/**
 * The driver's page (/driver/:token), opened from the link the restaurant sends.
 * No account: the link is the key and stops working after the delivery ends.
 * Location is shared only while the driver carries the order, and only after they tap "Start".
 */
@Component({
  selector: 'app-driver-job',
  standalone: true,
  imports: [CommonModule],
  styles: [`
    :host { display: block; background: #fffdf9; min-height: 100vh; font-family: 'Inter', system-ui, sans-serif; color: #344b5d; }
    .wrap { max-width: 520px; margin: 0 auto; padding: 1.25rem 1rem 3rem; }
    h1 { font-size: 1.4rem; margin: .25rem 0 .75rem; }
    .muted { color: #526271; font-size: .9rem; }
    .card { background: #fff; border: 1px solid rgba(50,72,89,.1); border-radius: 1rem; padding: 1rem 1.15rem; margin-top: .85rem; }
    .card h2 { font-size: .8rem; text-transform: uppercase; letter-spacing: .06em; color: #526271; margin: 0 0 .35rem; }
    .big { display: block; width: 100%; padding: 1rem; border-radius: .8rem; border: none; background: #344b5d; color: #fff; font: 700 1.05rem/1.2 inherit; font-family: inherit; margin-top: .75rem; cursor: pointer; }
    .big.ok { background: #276749; } .big.warn { background: #fff; color: #9b2c2c; border: 1px solid #f1c9a5; }
    .big:disabled { opacity: .6; }
    .link { display: inline-block; margin: .35rem .75rem 0 0; color: #415f77; font-weight: 600; }
    .cash { background: #fbf3ea; border: 1px solid #d7bd96; border-radius: .8rem; padding: .8rem 1rem; margin-top: .85rem; font-weight: 700; }
    .alert { background: #fdeceb; color: #9b2c2c; border-radius: .75rem; padding: .75rem 1rem; margin-top: .85rem; }
    .ok { color: #276749; }
    textarea { width: 100%; box-sizing: border-box; min-height: 80px; margin-top: .5rem; padding: .6rem; border-radius: .5rem; border: 1px solid rgba(50,72,89,.2); font: inherit; }
  `],
  template: `
  <main class="wrap">
    @if (expired()) {
      <h1>This delivery link has ended</h1>
      <p class="muted">Ask the restaurant for a new link if you still have a delivery to make.</p>
    } @else if (job(); as j) {
      <p class="muted">Delivery #{{ j.orderNumber }} · {{ j.statusLabel }}</p>
      <h1>{{ title(j) }}</h1>
      @if (error()) { <div class="alert" role="alert">{{ error() }}</div> }

      <section class="card">
        <h2>Pick up</h2>
        <strong>{{ j.restaurant.name }}</strong>
        <div class="muted">{{ j.restaurant.address }}</div>
        @if (j.restaurant.address) { <a class="link" [href]="maps(j.restaurant.address)" target="_blank" rel="noopener">Directions</a> }
        @if (j.restaurant.phone) { <a class="link" [href]="'tel:' + j.restaurant.phone">Call restaurant</a> }
        @if (j.items?.length) {
          <div class="muted" style="margin-top:.4rem">@for (i of j.items; track $index) { {{ i.quantity }} × {{ i.name }}@if (!$last) { , } }</div>
        }
      </section>

      @if (j.customer) {
        <section class="card">
          <h2>Deliver to</h2>
          <strong>{{ j.customer.name }}</strong>
          <div>{{ j.customer.address }}</div>
          @if (j.customer.instructions) { <div class="muted">Note: {{ j.customer.instructions }}</div> }
          @if (j.customer.address) { <a class="link" [href]="maps(j.customer.address)" target="_blank" rel="noopener">Directions</a> }
          @if (j.customer.phone) { <a class="link" [href]="'tel:' + j.customer.phone">Call customer</a> }
        </section>
      }
      @if (j.collectCash > 0 && j.status !== 'delivered') { <div class="cash">Collect R{{ j.collectCash | number:'1.2-2' }} cash</div> }

      @if (j.status === 'assigned') {
        <button type="button" class="big" (click)="move('picked_up')" [disabled]="busy()">I've collected the order</button>
      }
      @if (j.status === 'picked_up' || j.status === 'on_the_way') {
        @if (!sharing()) {
          <button type="button" class="big" (click)="startSharing()">Start: share my location with the customer</button>
          <p class="muted">Your location is shared only until you mark the order delivered.</p>
        } @else {
          <p class="ok">Sharing your location with the customer.</p>
        }
        <button type="button" class="big ok" (click)="move('delivered')" [disabled]="busy()">Delivered</button>
        @if (!failing()) {
          <button type="button" class="big warn" (click)="failing.set(true)">Could not deliver</button>
        } @else {
          <section class="card">
            <label for="why">What went wrong?</label>
            <textarea id="why" #why maxlength="300" placeholder="Nobody home, wrong address…"></textarea>
            <button type="button" class="big warn" (click)="move('failed', why.value)" [disabled]="busy()">Report problem</button>
          </section>
        }
      }
      @if (j.status === 'delivered') { <p class="ok" style="margin-top:1rem">Done. Thank you!</p> }
      @if (j.status === 'failed') { <p class="muted" style="margin-top:1rem">Reported. The restaurant will follow up.</p> }
    } @else {
      <p class="muted">Loading…</p>
    }
  </main>
  `
})
export class DriverJobComponent implements OnInit, OnDestroy {
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  job = signal<any>(null);
  expired = signal(false);
  busy = signal(false);
  sharing = signal(false);
  failing = signal(false);
  error = signal<string | null>(null);
  private token = '';
  private watchId: number | null = null;
  private lastSent = 0;
  private timer: any;

  private get base(): string { return `${environment.apiUrl}/delivery/driver/${encodeURIComponent(this.token)}`; }

  ngOnInit(): void {
    this.token = this.route.snapshot.paramMap.get('token') || '';
    this.load();
    this.timer = setInterval(() => this.load(), 30000);
  }
  ngOnDestroy(): void { this.stopSharing(); clearInterval(this.timer); }

  load(): void {
    this.http.get<any>(this.base).subscribe({
      next: (r) => { this.job.set(r.job); if (['delivered', 'failed', 'cancelled'].includes(r.job.status)) this.stopSharing(); },
      error: (e) => { if (e.status === 404) { this.expired.set(true); this.stopSharing(); } }
    });
  }

  title(j: any): string {
    return ({ assigned: 'Collect the order', picked_up: 'Deliver the order', on_the_way: 'Deliver the order', delivered: 'Delivered', failed: 'Delivery problem reported', cancelled: 'Order cancelled' } as any)[j.status] || j.statusLabel;
  }
  maps(address: string): string { return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`; }

  move(status: string, note?: string): void {
    if (status === 'failed' && !note?.trim()) { this.error.set('Say what went wrong.'); return; }
    this.busy.set(true);
    this.error.set(null);
    this.http.post<any>(`${this.base}/status`, { status, note }).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.job.set(r.job);
        this.failing.set(false);
        if (status === 'picked_up') this.startSharing();
        if (['delivered', 'failed'].includes(status)) this.stopSharing();
      },
      error: (e) => { this.busy.set(false); this.error.set(e.error?.error || 'Could not update. Check your connection and try again.'); }
    });
  }

  startSharing(): void {
    if (typeof navigator === 'undefined' || !navigator.geolocation || this.watchId !== null) return;
    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        this.sharing.set(true);
        // At most every 20 seconds, to save the driver's data and battery
        if (Date.now() - this.lastSent < 20000) return;
        this.lastSent = Date.now();
        this.http.post(`${this.base}/location`, { lat: pos.coords.latitude, lng: pos.coords.longitude }).subscribe({ error: () => {} });
      },
      () => { this.sharing.set(false); this.error.set('Location is off. The customer will still see each step you mark.'); this.watchId = null; },
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 }
    );
  }
  stopSharing(): void {
    if (this.watchId !== null && typeof navigator !== 'undefined') navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    this.sharing.set(false);
  }
}
