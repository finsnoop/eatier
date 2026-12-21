import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MerchantMoneyService, money } from '../../../core/services/merchant-money.service';
import { apiError } from '../../../core/services/plan-features.service';

/**
 * How diners pay this restaurant. Money goes straight to the restaurant's own bank
 * account (Paystack subaccount) or its own Zapper account; Itiyum never holds it.
 */
@Component({
  selector: 'app-business-payments',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  styleUrl: '../plan-features/plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Payments</h1>
        <p>Let diners pay online. Money goes straight into your own account; Itiyum never holds it.</p>
      </div>
      <a class="btn-secondary" routerLink="../billing">Itiyum invoices</a>
    </header>

    @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
    @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

    @if (loading()) {
      <p class="empty">Loading…</p>
    } @else if (data(); as d) {
      @if (d.ordersRestricted) {
        <div class="alert err" role="alert">
          Online orders are paused: {{ d.ordersRestricted.reason || 'an Itiyum invoice is overdue' }}.
          <a routerLink="../billing">Pay your invoice</a> and orders switch back on automatically.
        </div>
      }

      <div class="stats">
        <div class="stat"><div class="value">{{ d.commission.rate }}%</div><div class="label">Commission on food value ({{ d.commission.source === 'negotiated' ? 'agreed rate' : (d.commission.plan || 'your plan') }})</div></div>
        <div class="stat" [class.warn]="d.balanceOwed > 0"><div class="value">{{ fmt(d.balanceOwed) }}</div><div class="label">Owed to Itiyum</div></div>
        <div class="stat"><div class="value">{{ methodsLabel() }}</div><div class="label">What diners can pay with</div></div>
      </div>

      <!-- Step 1: business details and terms -->
      <section class="card">
        <div class="row">
          <h2>1. Business details and merchant terms</h2>
          <span class="spacer"></span>
          <span class="badge" [class.active]="d.verification.termsAccepted" [class.pending]="!d.verification.termsAccepted">
            {{ d.verification.termsAccepted ? 'Done' : 'Needed' }}
          </span>
        </div>
        <p class="hint">We need these to pay out to you and to issue invoices (FICA and the Payment Association's rules).</p>
        @if (d.verification.termsAccepted && !editVerification()) {
          <p>{{ d.verification.legalName }} · {{ entityLabel(d.verification.entityType) }}
            @if (d.verification.registrationNumber) { · Reg. {{ d.verification.registrationNumber }} }</p>
          <button type="button" class="btn-link" (click)="editVerification.set(true)">Edit details</button>
        } @else {
          <form (ngSubmit)="saveVerification()" class="grid">
            <label class="field">Registered or legal name
              <input name="legalName" [(ngModel)]="v.legalName" required maxlength="200" autocomplete="organization">
            </label>
            <label class="field">Trading name <span class="sub">If different</span>
              <input name="tradingName" [(ngModel)]="v.tradingName" maxlength="200">
            </label>
            <label class="field">Business type
              <select name="entityType" [(ngModel)]="v.entityType" required>
                <option value="sole_proprietor">Sole proprietor</option>
                <option value="company">Company (Pty) Ltd</option>
                <option value="partnership">Partnership</option>
                <option value="npo">Non-profit</option>
                <option value="other">Other</option>
              </select>
            </label>
            @if (v.entityType === 'company') {
              <label class="field">CIPC registration number
                <input name="registrationNumber" [(ngModel)]="v.registrationNumber" maxlength="60" placeholder="2020/123456/07">
              </label>
            } @else {
              <label class="field">Owner's ID number <span class="sub">Only the last 4 digits are kept</span>
                <input name="ownerIdNumber" [(ngModel)]="v.ownerIdNumber" maxlength="20" inputmode="numeric" autocomplete="off">
              </label>
            }
            <label class="field">VAT number <span class="sub">If registered</span>
              <input name="vatNumber" [(ngModel)]="v.vatNumber" maxlength="30">
            </label>
            <label class="field">Contact phone
              <input name="contactPhone" [(ngModel)]="v.contactPhone" maxlength="40" autocomplete="tel">
            </label>
            <label class="field" style="grid-column:1/-1">Physical address
              <input name="physicalAddress" [(ngModel)]="v.physicalAddress" maxlength="500" autocomplete="street-address">
            </label>
            <label class="check" style="grid-column:1/-1">
              <input type="checkbox" name="acceptTerms" [(ngModel)]="v.acceptTerms">
              <span>I accept the <a href="/legal/terms" target="_blank" rel="noopener">Itiyum merchant terms</a> (version {{ d.termsVersion }}),
                including the commission on online orders and monthly invoicing.</span>
            </label>
            <div class="row" style="grid-column:1/-1">
              <button type="submit" class="btn-primary" [disabled]="busy() || !v.acceptTerms || !v.legalName">Save details</button>
              @if (d.verification.termsAccepted) { <button type="button" class="btn-secondary" (click)="editVerification.set(false)">Cancel</button> }
            </div>
          </form>
        }
      </section>

      <!-- Step 2: card payments through Paystack -->
      <section class="card">
        <div class="row">
          <h2>2. Card payments (bank account)</h2>
          <span class="spacer"></span>
          @if (account('paystack'); as a) { <span class="badge" [class]="a.status">{{ statusLabel(a.status) }}</span> }
        </div>
        <p class="hint">Diners pay by card, Apple Pay or instant EFT. Paystack pays your bank account directly, usually the next business day.
          Itiyum's commission is taken from each payment at the same moment, so there is nothing to invoice for these orders.</p>
        @if (!d.paystackAvailable) {
          <div class="alert info">Card payments are being switched on for Itiyum. You can still take cash and Zapper.</div>
        } @else if (account('paystack')?.connected && !editPaystack()) {
          <p>{{ account('paystack').bankName }} ·•••{{ account('paystack').accountLast4 }} · {{ account('paystack').accountName }}</p>
          <div class="row">
            <button type="button" class="btn-secondary" (click)="editPaystack.set(true)">Change bank account</button>
            <button type="button" class="btn-danger" (click)="disconnect('paystack')" [disabled]="busy()">Stop card payments</button>
          </div>
        } @else {
          @if (account('paystack'); as a) {
            @if (a.status === 'pending') { <div class="alert info">We're checking these bank details. Card payments start once they're confirmed.</div> }
            @if (a.statusReason) { <div class="alert err">{{ a.statusReason }}</div> }
          }
          @if (!d.verification.termsAccepted) {
            <p class="hint">Complete step 1 first.</p>
          } @else {
            <form (ngSubmit)="connectPaystack()" class="grid">
              <label class="field">Bank
                <select name="bankCode" [(ngModel)]="p.bankCode" required>
                  <option value="" disabled>Choose your bank</option>
                  @for (b of banks(); track b.code) { <option [value]="b.code">{{ b.name }}</option> }
                </select>
              </label>
              <label class="field">Account number
                <input name="accountNumber" [(ngModel)]="p.accountNumber" required inputmode="numeric" maxlength="20" autocomplete="off">
              </label>
              <label class="field">Account holder name <span class="sub">Exactly as the bank has it</span>
                <input name="accountName" [(ngModel)]="p.accountName" required maxlength="160">
              </label>
              <label class="field">Account type
                <select name="accountType" [(ngModel)]="p.accountType">
                  <option value="business">Business</option>
                  <option value="personal">Personal</option>
                </select>
              </label>
              <label class="field">Account holder's document
                <select name="documentType" [(ngModel)]="p.documentType">
                  <option value="businessRegistrationNumber">Company registration number</option>
                  <option value="identityNumber">South African ID number</option>
                  <option value="passportNumber">Passport number</option>
                </select>
              </label>
              <label class="field">Document number
                <input name="documentNumber" [(ngModel)]="p.documentNumber" required maxlength="40" autocomplete="off">
              </label>
              <div class="row" style="grid-column:1/-1">
                <button type="submit" class="btn-primary" [disabled]="busy()">{{ busy() ? 'Checking with your bank…' : 'Connect bank account' }}</button>
                @if (account('paystack')?.connected) { <button type="button" class="btn-secondary" (click)="editPaystack.set(false)">Cancel</button> }
              </div>
            </form>
          }
        }
      </section>

      <!-- Optional: own Zapper account -->
      <section class="card">
        <div class="row">
          <h2>Zapper (optional)</h2>
          <span class="spacer"></span>
          @if (account('zapper'); as a) { <span class="badge" [class]="a.status">{{ statusLabel(a.status) }}</span> }
        </div>
        <p class="hint">Already use Zapper? Diners can pay into your own Zapper merchant account. Zapper can't split payments,
          so Itiyum's commission on these orders is added to your monthly invoice.</p>
        @if (account('zapper')?.connected && !editZapper()) {
          <p>Merchant {{ account('zapper').merchantId }}</p>
          <div class="row">
            <button type="button" class="btn-secondary" (click)="editZapper.set(true)">Update details</button>
            <button type="button" class="btn-danger" (click)="disconnect('zapper')" [disabled]="busy()">Stop Zapper payments</button>
          </div>
        } @else if (!d.verification.termsAccepted) {
          <p class="hint">Complete step 1 first.</p>
        } @else {
          @if (account('zapper')?.status === 'pending') { <div class="alert info">Itiyum is checking your Zapper details. This usually takes one business day.</div> }
          <form (ngSubmit)="connectZapper()" class="grid">
            <label class="field">Merchant ID <input name="merchantId" [(ngModel)]="z.merchantId" required maxlength="40"></label>
            <label class="field">Site ID <input name="siteId" [(ngModel)]="z.siteId" required maxlength="40"></label>
            <label class="field">API key <span class="sub">Stored encrypted; never shown again</span>
              <input name="apiKey" type="password" [(ngModel)]="z.apiKey" required maxlength="200" autocomplete="off">
            </label>
            <div class="row" style="grid-column:1/-1">
              <button type="submit" class="btn-primary" [disabled]="busy()">Send for review</button>
              @if (account('zapper')?.connected) { <button type="button" class="btn-secondary" (click)="editZapper.set(false)">Cancel</button> }
            </div>
          </form>
        }
      </section>

      <section class="card">
        <h2>Cash</h2>
        <p class="hint">Diners can always choose to pay cash on collection or delivery. Commission on cash orders goes on your monthly invoice.</p>
      </section>

      <!-- Commission history -->
      <section class="card">
        <h2>Commission on recent orders</h2>
        @if (!commissions().length) {
          <p class="empty">No orders yet.</p>
        } @else {
          <div class="table-wrap">
            <table>
              <thead><tr><th>Order</th><th>Date</th><th>Paid with</th><th>Food value</th><th>Rate</th><th>Commission</th><th>How</th></tr></thead>
              <tbody>
                @for (c of commissions(); track c.id) {
                  <tr>
                    <td>#{{ c.order_number }}</td>
                    <td>{{ c.created_at | date:'d MMM' }}</td>
                    <td>{{ c.payment_provider || c.payment_method }}</td>
                    <td>{{ fmt(c.commission_base) }}</td>
                    <td>{{ c.commission_rate }}%</td>
                    <td>{{ fmt(c.commission_amount) }}</td>
                    <td><span class="badge" [class]="c.commission_status">{{ commissionLabel(c) }}</span></td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </section>
    }
  </div>
  `
})
export class BusinessPaymentsComponent implements OnInit {
  private svc = inject(MerchantMoneyService);
  data = signal<any>(null);
  banks = signal<{ name: string; code: string }[]>([]);
  commissions = signal<any[]>([]);
  loading = signal(true);
  busy = signal(false);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  editVerification = signal(false);
  editPaystack = signal(false);
  editZapper = signal(false);
  v: any = { entityType: 'sole_proprietor', acceptTerms: false };
  p: any = { bankCode: '', accountType: 'business', documentType: 'businessRegistrationNumber' };
  z: any = {};
  fmt = money;

  methodsLabel = computed(() => (this.data()?.dinerPaymentMethods || []).map((m: any) => m.label).join(', ') || 'Cash');

  ngOnInit(): void { this.load(); }

  load(): void {
    this.svc.payments().subscribe({
      next: (d) => {
        this.data.set(d);
        this.loading.set(false);
        const ver = d.verification || {};
        this.v = { ...this.v, ...ver, acceptTerms: false };
        if (d.paystackAvailable && !this.banks().length) this.svc.banks().subscribe({ next: (b) => this.banks.set(b.banks || []), error: () => {} });
      },
      error: (e) => { this.loading.set(false); this.error.set(apiError(e, 'Could not load your payment settings.')); }
    });
    this.svc.commissions().subscribe({ next: (r) => this.commissions.set(r.commissions || []), error: () => {} });
  }

  account(provider: string): any { return (this.data()?.accounts || []).find((a: any) => a.provider === provider) || null; }
  statusLabel(s: string): string { return ({ active: 'Connected', pending: 'Being checked', rejected: 'Not accepted', disabled: 'Off' } as any)[s] || s; }
  entityLabel(t: string): string { return ({ sole_proprietor: 'Sole proprietor', company: 'Company', partnership: 'Partnership', npo: 'Non-profit', other: 'Other' } as any)[t] || t || ''; }
  commissionLabel(c: any): string {
    const s = c.commission_status;
    if (s === 'collected') return 'Taken at payment';
    if (s === 'accrued') return 'On your invoice';
    if (s === 'pending') return c.commission_mode === 'split' ? 'Awaiting payment' : 'When completed';
    if (s === 'reversed' || s === 'partially_reversed') return 'Refunded';
    return s || '—';
  }

  private run(obs: any, ok: string, after?: () => void): void {
    this.busy.set(true);
    this.error.set(null);
    this.message.set(null);
    obs.subscribe({
      next: () => { this.busy.set(false); this.message.set(ok); after?.(); this.load(); },
      error: (e: any) => { this.busy.set(false); this.error.set(apiError(e, 'That did not work. Please check the details and try again.')); }
    });
  }

  saveVerification(): void {
    this.run(this.svc.saveVerification(this.v), 'Business details saved.', () => this.editVerification.set(false));
  }
  connectPaystack(): void {
    this.run(this.svc.connectPaystack(this.p), 'Bank account connected. Diners can now pay you by card.', () => { this.editPaystack.set(false); this.p = { bankCode: '', accountType: 'business', documentType: 'businessRegistrationNumber' }; });
  }
  connectZapper(): void {
    this.run(this.svc.connectZapper(this.z), 'Zapper details sent. We will let you know when they are approved.', () => { this.editZapper.set(false); this.z = {}; });
  }
  disconnect(provider: string): void {
    if (!confirm(provider === 'paystack' ? 'Stop taking card payments? Diners will only be able to pay cash or Zapper.' : 'Stop taking Zapper payments?')) return;
    this.run(this.svc.disconnect(provider), 'Payment method switched off.');
  }
}
