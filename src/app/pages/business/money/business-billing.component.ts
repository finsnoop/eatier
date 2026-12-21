import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { MerchantMoneyService, money, openHtml } from '../../../core/services/merchant-money.service';
import { apiError } from '../../../core/services/plan-features.service';

/** Itiyum's monthly invoices to the restaurant: commission on cash/Zapper orders, fees, ads, plan renewals. */
@Component({
  selector: 'app-business-billing',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  styleUrl: '../plan-features/plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Itiyum invoices</h1>
        <p>One invoice a month for commission on cash and Zapper orders, booking and delivery fees, promotions and your plan.</p>
      </div>
      <a class="btn-secondary" routerLink="../payments">Payment settings</a>
    </header>

    @if (returned() === 'success') { <div class="alert ok" role="status">Thank you. Your payment is being confirmed and will show here in a moment.</div> }
    @if (returned() === 'failed') { <div class="alert err" role="alert">The payment did not go through. You can try again below.</div> }
    @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
    @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

    @if (loading()) {
      <p class="empty">Loading…</p>
    } @else if (data(); as d) {
      <div class="stats">
        <div class="stat" [class.warn]="d.balanceOwed > 0"><div class="value">{{ fmt(d.balanceOwed) }}</div><div class="label">You owe Itiyum</div></div>
        <div class="stat"><div class="value">{{ fmt(unbilledTotal()) }}</div><div class="label">On your next invoice so far</div></div>
        <div class="stat"><div class="value">{{ d.nextInvoiceDate | date:'d MMM' }}</div><div class="label">Next invoice · due {{ d.paymentTermsDays }} days later</div></div>
      </div>

      <section class="card">
        <h2>Coming on your next invoice</h2>
        @if (!d.notYetInvoiced.length) {
          <p class="hint">Nothing yet this month.</p>
        } @else {
          <table>
            <tbody>
              @for (k of d.notYetInvoiced; track k.kind) {
                <tr><td>{{ k.label }}</td><td class="meta">{{ k.count }} item{{ k.count === 1 ? '' : 's' }}</td><td style="text-align:right">{{ fmt(k.amount + k.vat) }}</td></tr>
              }
            </tbody>
          </table>
        }
      </section>

      <section class="card">
        <div class="row"><h2>Automatic payment</h2></div>
        @if (d.savedCard) {
          <p>Invoices are charged to your {{ d.savedCard.brand | titlecase }} card ending {{ d.savedCard.last4 }} (expires {{ d.savedCard.expires }}) on the day they are issued.</p>
          <button type="button" class="btn-danger" (click)="removeCard()" [disabled]="busy()">Stop automatic payment</button>
        } @else {
          <p class="hint">Pay an invoice by card and tick "Pay future invoices with this card" to never miss a due date.
            Unpaid invoices more than {{ restrictDays }} days overdue pause online orders until they are paid.</p>
        }
      </section>

      <section class="card">
        <h2>Invoices</h2>
        @if (!d.invoices.length) {
          <p class="empty">No invoices yet.</p>
        } @else {
          <label class="check"><input type="checkbox" [(ngModel)]="saveCard"> <span>Pay future invoices with this card</span></label>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Invoice</th><th>Period</th><th>Due</th><th>Total</th><th>Still to pay</th><th>Status</th><th></th></tr></thead>
              <tbody>
                @for (i of d.invoices; track i.id) {
                  <tr>
                    <td>{{ i.invoice_number }}</td>
                    <td>{{ i.period_start | date:'MMM yyyy' }}</td>
                    <td>{{ i.due_date | date:'d MMM yyyy' }}</td>
                    <td>{{ fmt(i.total) }}</td>
                    <td>{{ fmt(i.outstanding) }}</td>
                    <td><span class="badge" [class]="i.status">{{ statusLabel(i.status) }}</span></td>
                    <td class="row">
                      <button type="button" class="btn-link" (click)="view(i)">View</button>
                      @if (i.outstanding > 0 && i.status !== 'void' && i.status !== 'written_off') {
                        <button type="button" class="btn-primary" (click)="pay(i)" [disabled]="busy()">Pay {{ fmt(i.outstanding) }}</button>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <p class="hint">Prefer EFT? Use the invoice number as the reference; Itiyum's bank details are on each invoice.</p>
        }
      </section>
    }
  </div>
  `
})
export class BusinessBillingComponent implements OnInit {
  private svc = inject(MerchantMoneyService);
  private route = inject(ActivatedRoute);
  data = signal<any>(null);
  loading = signal(true);
  busy = signal(false);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  returned = signal<string | null>(null);
  saveCard = true;
  restrictDays = 30;
  fmt = money;

  ngOnInit(): void {
    this.returned.set(this.route.snapshot.queryParamMap.get('status'));
    this.load();
    // A card payment confirms by webhook a moment after the diner returns.
    if (this.returned() === 'success') setTimeout(() => this.load(), 4000);
  }

  load(): void {
    this.svc.billing().subscribe({
      next: (d) => { this.data.set(d); this.loading.set(false); },
      error: (e) => { this.loading.set(false); this.error.set(apiError(e, 'Could not load your invoices.')); }
    });
  }

  unbilledTotal(): number { return (this.data()?.notYetInvoiced || []).reduce((s: number, k: any) => s + k.amount + k.vat, 0); }
  statusLabel(s: string): string {
    return ({ issued: 'Due', partially_paid: 'Part paid', paid: 'Paid', overdue: 'Overdue', void: 'Cancelled', written_off: 'Written off' } as any)[s] || s;
  }

  view(i: any): void {
    this.svc.invoiceHtml(i.id).subscribe({ next: openHtml, error: (e) => this.error.set(apiError(e, 'Could not open the invoice.')) });
  }

  pay(i: any): void {
    this.busy.set(true);
    this.error.set(null);
    this.svc.payInvoice(i.id, this.saveCard).subscribe({
      next: (r) => { window.location.href = r.paymentUrl; },
      error: (e) => { this.busy.set(false); this.error.set(apiError(e, 'Card payment is not available right now. You can pay by EFT.')); }
    });
  }

  removeCard(): void {
    if (!confirm('Stop charging your card automatically? You will need to pay each invoice yourself.')) return;
    this.busy.set(true);
    this.svc.removeCard().subscribe({
      next: () => { this.busy.set(false); this.message.set('Automatic payment stopped.'); this.load(); },
      error: (e) => { this.busy.set(false); this.error.set(apiError(e)); }
    });
  }
}
