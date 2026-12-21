import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MerchantMoneyService, money } from '../../../core/services/merchant-money.service';
import { apiError } from '../../../core/services/plan-features.service';

const KIND: Record<string, string> = { event: 'Event', catering: 'Catering', group_booking: 'Group booking', private_chef: 'Private chef' };

/** Event, catering and group requests offered to the venue, plus booking deposits and the monthly booking allowance. */
@Component({
  selector: 'app-business-requests',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  styleUrl: '../plan-features/plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Events &amp; bookings</h1>
        <p>Event, catering and group requests from diners near you, and deposits for bigger bookings.</p>
      </div>
    </header>

    @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
    @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

    <div class="tabs" role="tablist">
      <button type="button" role="tab" [class.active]="tab() === 'requests'" (click)="tab.set('requests')">Requests @if (openCount()) { ({{ openCount() }}) }</button>
      <button type="button" role="tab" [class.active]="tab() === 'deposits'" (click)="tab.set('deposits')">Booking deposits</button>
    </div>

    @if (tab() === 'requests') {
      <p class="hint">Each request goes to at most three venues. You see the contact details when you accept, and only then pay the
        request fee ({{ fee() !== null ? fmt(fee()) : '—' }}) on your monthly invoice. Requests you don't answer within 7 days expire.</p>
      @if (!leads().length) {
        <div class="card empty">No requests yet. They appear here, and you get a notification, as soon as a diner near you asks.</div>
      } @else {
        <div class="grid">
          @for (l of leads(); track l.id) {
            <article class="order-card">
              <div class="row">
                <strong>{{ kind(l.kind) }}</strong>
                <span class="badge" [class]="badgeOf(l.status)">{{ statusLabel(l.status) }}</span>
                <span class="spacer"></span>
                <span class="meta">{{ l.created_at | date:'d MMM' }}</span>
              </div>
              <p class="meta">
                @if (l.guests) { {{ l.guests }} guests · }
                @if (l.event_date) { {{ l.event_date | date:'EEE d MMM yyyy' }} · }
                {{ l.city }}
                @if (l.cuisine) { · {{ l.cuisine }} }
                @if (l.budget) { · budget {{ fmt(l.budget) }} }
              </p>
              @if (l.details) { <p>{{ l.details }}</p> }
              @if (l.status === 'accepted') {
                <div class="alert ok" style="margin:.5rem 0 0">
                  <strong>{{ l.contact_name }}</strong><br>
                  <a [href]="'mailto:' + l.contact_email">{{ l.contact_email }}</a>
                  @if (l.contact_phone) { · <a [href]="'tel:' + l.contact_phone">{{ l.contact_phone }}</a> }
                </div>
              }
              @if (l.status === 'offered') {
                <div class="row" style="margin-top:.6rem">
                  <button type="button" class="btn-primary" (click)="respond(l, true)" [disabled]="busy()">Accept · {{ fmt(l.fee) }}</button>
                  <button type="button" class="btn-secondary" (click)="respond(l, false)" [disabled]="busy()">Not for us</button>
                </div>
              }
            </article>
          }
        </div>
      }
    } @else {
      @if (usage(); as u) {
        @if (u.limit >= 0) {
          <div class="alert info">Your plan includes {{ u.limit }} online bookings a month; {{ u.used }} used this month.
            <a routerLink="../accounts" [queryParams]="{ tab: 'billing' }">Paid plans have no limit.</a></div>
        }
      }
      <section class="card">
        <h2>Deposits for bigger bookings</h2>
        <p class="hint">Diners pay the deposit by card when they book. It goes straight to your payment account, never to Itiyum.
          It is refunded automatically if you cancel, or if the diner cancels in time; you keep it for late cancellations and no-shows.</p>
        @if (!premium()) {
          <div class="alert info">Deposits are part of premium reservations: included in the Business plan, or add them to any plan
            from <a routerLink="../promotions">Promotions</a> (Premium reservations).</div>
        }
        <form (ngSubmit)="saveDeposits()" class="grid">
          <label class="check" style="grid-column:1/-1">
            <input type="checkbox" name="enabled" [(ngModel)]="d.enabled" [disabled]="!premium()">
            <span>Ask for a deposit</span>
          </label>
          <label class="field">Deposit per guest (R)
            <input type="number" name="amount" [(ngModel)]="d.amount_per_guest" min="10" max="5000" step="5" [disabled]="!premium()">
          </label>
          <label class="field">For bookings of at least
            <input type="number" name="minParty" [(ngModel)]="d.min_party_size" min="1" max="500" [disabled]="!premium()">
          </label>
          <label class="field">Free cancellation until (hours before)
            <input type="number" name="window" [(ngModel)]="d.refund_window_hours" min="0" max="336" [disabled]="!premium()">
          </label>
          <label class="field" style="grid-column:1/-1">Policy shown to diners <span class="sub">Optional</span>
            <textarea name="policy" [(ngModel)]="d.policy_text" maxlength="1000" [disabled]="!premium()"></textarea>
          </label>
          <p class="hint" style="grid-column:1/-1">Diners can only pay a deposit if you take card payments. <a routerLink="../payments">Payment settings</a></p>
          <div class="row" style="grid-column:1/-1"><button type="submit" class="btn-primary" [disabled]="busy() || !premium()">Save</button></div>
        </form>
      </section>
    }
  </div>
  `
})
export class BusinessRequestsComponent implements OnInit {
  private svc = inject(MerchantMoneyService);
  tab = signal<'requests' | 'deposits'>('requests');
  leads = signal<any[]>([]);
  usage = signal<any>(null);
  premium = signal(false);
  busy = signal(false);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  d: any = { enabled: false, amount_per_guest: 50, min_party_size: 6, refund_window_hours: 24, policy_text: '' };
  fmt = money;

  ngOnInit(): void {
    this.loadLeads();
    this.svc.deposits().subscribe({ next: (r) => { this.premium.set(!!r.premiumReservations); this.d = { ...this.d, ...r.settings }; }, error: () => {} });
    this.svc.reservationUsage().subscribe({ next: (u) => this.usage.set(u), error: () => {} });
  }

  loadLeads(): void {
    this.svc.leads().subscribe({ next: (r) => this.leads.set(r.leads || []), error: (e) => this.error.set(apiError(e, 'Could not load requests.')) });
  }

  openCount(): number { return this.leads().filter((l) => l.status === 'offered').length; }
  fee(): number | null { const l = this.leads().find((x) => x.fee != null); return l ? l.fee : null; }
  kind(k: string): string { return KIND[k] || 'Request'; }
  statusLabel(s: string): string { return ({ offered: 'New', accepted: 'Accepted', declined: 'Declined', expired: 'Expired' } as any)[s] || s; }
  badgeOf(s: string): string { return ({ offered: 'pending', accepted: 'active', declined: 'cancelled', expired: 'expired' } as any)[s] || ''; }

  respond(l: any, accept: boolean): void {
    if (accept && !confirm(`Accept this request? ${money(l.fee)} is added to your next Itiyum invoice and you get the contact details.`)) return;
    this.busy.set(true);
    this.error.set(null);
    this.svc.respondLead(l.id, accept).subscribe({
      next: () => { this.busy.set(false); this.message.set(accept ? 'Accepted. Contact the diner soon; they are waiting to hear from you.' : 'Declined.'); this.loadLeads(); },
      error: (e) => { this.busy.set(false); this.error.set(apiError(e)); this.loadLeads(); }
    });
  }

  saveDeposits(): void {
    this.busy.set(true);
    this.error.set(null);
    this.svc.saveDeposits({
      enabled: this.d.enabled, amountPerGuest: this.d.amount_per_guest, minPartySize: this.d.min_party_size,
      refundWindowHours: this.d.refund_window_hours, policyText: this.d.policy_text
    }).subscribe({
      next: (r) => { this.busy.set(false); this.d = { ...this.d, ...r.settings }; this.message.set('Deposit settings saved.'); },
      error: (e) => { this.busy.set(false); this.error.set(apiError(e)); }
    });
  }
}
