import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PlanFeaturesService, apiError } from '../../../core/services/plan-features.service';
import { Locked, UpgradeNoticeComponent, lockedFrom } from './upgrade-notice';

@Component({
  selector: 'app-business-integrations',
  standalone: true,
  imports: [CommonModule, FormsModule, UpgradeNoticeComponent],
  styleUrl: './plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>API &amp; Integrations</h1>
        <p>Read your venues' data with the Itiyum API and receive signed webhooks when bookings, orders and reviews happen.</p>
      </div>
    </header>

    @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
    @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

    @if (apiLocked(); as l) {
      <app-upgrade-notice [locked]="l" title="API access" />
    } @else {
      <section class="card">
        <h2>API key</h2>
        @if (newKey()) {
          <div class="alert info">Copy this key now — for your security it is shown only once.</div>
          <div class="secret">{{ newKey() }}</div>
          <button type="button" class="btn-secondary" (click)="copy(newKey()!)">Copy key</button>
        }
        @if (key()?.hasKey) {
          <p class="hint">Active key <code>{{ key().keyPrefix }}…</code> created {{ key().createdAt | date:'d MMM yyyy' }} · last used {{ key().lastUsedAt ? (key().lastUsedAt | date:'d MMM yyyy, HH:mm') : 'never' }}</p>
          <div class="row">
            <button type="button" class="btn-secondary" (click)="issue(true)">Rotate key</button>
            <button type="button" class="btn-danger" (click)="revoke()">Revoke key</button>
          </div>
        } @else if (!newKey()) {
          <p class="hint">You have no active key.</p>
          <button type="button" class="btn-primary" (click)="issue(false)">Create API key</button>
        }
        <h3 style="margin-top:1rem">Quick start</h3>
        <div class="secret">curl -H "x-api-key: YOUR_KEY" {{ key()?.baseUrl || '/api/v1' }}/businesses</div>
        <p class="hint">Endpoints: <code>GET /me</code>, <code>GET /businesses</code>, <code>GET /businesses/:id/menu</code>, <code>GET /businesses/:id/bookings?from=&amp;to=&amp;status=</code>,
          <code>PATCH /bookings/:id</code> (status), <code>GET /businesses/:id/orders</code>, <code>GET /businesses/:id/reviews</code>. Limit: 120 requests per minute.</p>
      </section>
    }

    @if (hooksLocked(); as l) {
      @if (!apiLocked()) { <app-upgrade-notice [locked]="l" title="Custom integrations" /> }
    } @else {
      <section class="card">
        <h2>Webhooks</h2>
        <p class="hint">We POST JSON to your HTTPS endpoint, signed with <code>X-Itiyum-Signature: t=…,v1=HMAC_SHA256(secret, t + "." + body)</code>. Failed deliveries are retried after 30 seconds and 5 minutes.</p>
        @if (newSecret()) {
          <div class="alert info">Signing secret for your new webhook — store it now, it is shown only once.</div>
          <div class="secret">{{ newSecret() }}</div>
        }
        <label class="field">Endpoint URL <input type="url" placeholder="https://your-system.example/itiyum" [(ngModel)]="url" /></label>
        <div class="row" style="margin-bottom:.75rem">
          @for (ev of events(); track ev) {
            <label class="check"><input type="checkbox" [checked]="selected.has(ev)" (change)="toggle(ev)" /> {{ ev }}</label>
          }
        </div>
        <button type="button" class="btn-primary" (click)="add()" [disabled]="!url.trim()">Add webhook</button>

        @if (hooks().length) {
          <div class="table-wrap" style="margin-top:1rem"><table>
            <thead><tr><th>Endpoint</th><th>Events</th><th>Status</th><th>Recent deliveries</th><th></th></tr></thead>
            <tbody>
              @for (h of hooks(); track h.id) {
                <tr>
                  <td style="word-break:break-all">{{ h.url }}</td>
                  <td>{{ (h.events || []).join(', ') }}</td>
                  <td><span class="badge" [class.active]="h.is_active" [class.cancelled]="!h.is_active">{{ h.is_active ? 'active' : 'paused' }}</span>
                    @if (h.consecutive_failures > 0) { <br /><span class="hint">{{ h.consecutive_failures }} failures in a row</span> }</td>
                  <td>
                    @for (d of (h.recent_deliveries || []).slice(0, 4); track $index) {
                      <div class="hint">{{ d.created_at | date:'d MMM HH:mm' }} · {{ d.event }} · {{ d.success ? 'OK ' + d.status_code : (d.status_code || d.error || 'failed') }}</div>
                    } @empty { <span class="hint">None yet</span> }
                  </td>
                  <td class="row">
                    <button type="button" class="btn-secondary" (click)="test(h)">Send test</button>
                    <button type="button" class="btn-secondary" (click)="toggleActive(h)">{{ h.is_active ? 'Pause' : 'Resume' }}</button>
                    <button type="button" class="btn-danger" (click)="remove(h)">Delete</button>
                  </td>
                </tr>
              }
            </tbody>
          </table></div>
        }
      </section>
    }
  </div>
  `
})
export class BusinessIntegrationsComponent implements OnInit {
  private svc = inject(PlanFeaturesService);
  apiLocked = signal<Locked | null>(null);
  hooksLocked = signal<Locked | null>(null);
  key = signal<any>(null);
  newKey = signal<string | null>(null);
  newSecret = signal<string | null>(null);
  hooks = signal<any[]>([]);
  events = signal<string[]>(['booking.created', 'booking.updated', 'booking.cancelled', 'order.created', 'order.updated', 'review.created']);
  selected = new Set<string>(['booking.created', 'order.created', 'review.created']);
  url = '';
  error = signal<string | null>(null);
  message = signal<string | null>(null);

  ngOnInit(): void { this.loadKey(); this.loadHooks(); }

  loadKey(): void {
    this.svc.apiKey().subscribe({ next: (k) => this.key.set(k), error: (e) => { this.apiLocked.set(lockedFrom(e)); if (!this.apiLocked()) this.error.set(apiError(e)); } });
  }
  loadHooks(): void {
    this.svc.webhooks().subscribe({
      next: (r) => { this.hooks.set(r.webhooks || []); if (r.events?.length) this.events.set(r.events); },
      error: (e) => { this.hooksLocked.set(lockedFrom(e)); if (!this.hooksLocked()) this.error.set(apiError(e)); }
    });
  }

  issue(rotate: boolean): void {
    if (rotate && !confirm('Rotate the key? The old key stops working immediately.')) return;
    this.svc.issueApiKey().subscribe({
      next: (r) => { this.newKey.set(r.apiKey); this.loadKey(); },
      error: (e) => this.error.set(apiError(e, 'Could not create the key.'))
    });
  }
  revoke(): void {
    if (!confirm('Revoke the API key? Integrations using it stop working.')) return;
    this.svc.revokeApiKey().subscribe({ next: () => { this.newKey.set(null); this.message.set('API key revoked.'); this.loadKey(); }, error: (e) => this.error.set(apiError(e)) });
  }
  copy(text: string): void { navigator.clipboard?.writeText(text); this.message.set('Copied to clipboard.'); }

  toggle(ev: string): void { this.selected.has(ev) ? this.selected.delete(ev) : this.selected.add(ev); }

  add(): void {
    this.error.set(null);
    this.svc.addWebhook(this.url.trim(), [...this.selected]).subscribe({
      next: (r) => { this.newSecret.set(r.secret); this.url = ''; this.message.set('Webhook added.'); this.loadHooks(); },
      error: (e) => this.error.set(apiError(e, 'Could not add the webhook.'))
    });
  }
  test(h: any): void {
    this.svc.testWebhook(h.id).subscribe({
      next: (r) => { this.message.set(r.delivered ? `Test delivered (HTTP ${r.status}).` : `Test failed: ${r.error || 'HTTP ' + r.status}`); this.loadHooks(); },
      error: (e) => this.error.set(apiError(e))
    });
  }
  toggleActive(h: any): void {
    this.svc.updateWebhook(h.id, { is_active: !h.is_active }).subscribe({ next: () => this.loadHooks(), error: (e) => this.error.set(apiError(e)) });
  }
  remove(h: any): void {
    if (!confirm(`Delete the webhook to ${h.url}?`)) return;
    this.svc.deleteWebhook(h.id).subscribe({ next: () => this.loadHooks(), error: (e) => this.error.set(apiError(e)) });
  }
}
