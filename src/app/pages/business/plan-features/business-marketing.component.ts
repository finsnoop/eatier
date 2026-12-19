import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PlanFeaturesService, apiError } from '../../../core/services/plan-features.service';
import { Locked, UpgradeNoticeComponent, lockedFrom } from './upgrade-notice';

@Component({
  selector: 'app-business-marketing',
  standalone: true,
  imports: [CommonModule, FormsModule, UpgradeNoticeComponent],
  styleUrl: './plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Email Marketing</h1>
        <p>Send news and offers to diners who opted in when booking, ordering or on your restaurant page.</p>
      </div>
    </header>

    @if (locked(); as l) {
      <app-upgrade-notice [locked]="l" title="Email marketing" />
    } @else {
      @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
      @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }
      @if (data() && !data().email_configured) {
        <div class="alert info">Email sending is not configured on the platform yet, so campaigns cannot be sent. Contact Itiyum support.</div>
      }

      <div class="stats">
        <div class="stat"><div class="value">{{ data()?.subscribers?.subscribed || 0 }}</div><div class="label">Subscribed diners</div></div>
        <div class="stat"><div class="value">{{ data()?.subscribers?.unsubscribed || 0 }}</div><div class="label">Unsubscribed</div></div>
        <div class="stat" [class.warn]="remaining() < 50"><div class="value">{{ remaining() }}</div><div class="label">Emails left this month (of {{ data()?.monthly_limit || 0 }})</div></div>
      </div>

      <section class="card">
        <h2>New campaign</h2>
        <p class="hint">Plain, personal messages work best. Every email includes an unsubscribe link, and only diners who agreed to hear from you receive it (POPIA).</p>
        <label class="field">Subject <input type="text" maxlength="200" [(ngModel)]="subject" /></label>
        <label class="field">Message <textarea maxlength="20000" [(ngModel)]="body" placeholder="Hi there,&#10;&#10;This Friday we're launching our winter menu..."></textarea></label>
        <div class="row">
          <button type="button" class="btn-primary" (click)="send()" [disabled]="sending() || !subject.trim() || !body.trim()">
            Send to {{ data()?.subscribers?.subscribed || 0 }} subscribers
          </button>
        </div>
      </section>

      <section class="card">
        <h2>Sent campaigns</h2>
        @if (!data()?.campaigns?.length) {
          <p class="empty">No campaigns yet.</p>
        } @else {
          <div class="table-wrap"><table>
            <thead><tr><th>Subject</th><th>Status</th><th>Delivered</th><th>Failed</th><th>Sent</th></tr></thead>
            <tbody>
              @for (c of data().campaigns; track c.id) {
                <tr><td>{{ c.subject }}</td><td><span class="badge" [class]="c.status">{{ c.status }}</span></td>
                  <td>{{ c.sent_count }} / {{ c.recipients }}</td><td>{{ c.failed_count }}</td><td>{{ (c.sent_at || c.created_at) | date:'d MMM yyyy, HH:mm' }}</td></tr>
              }
            </tbody>
          </table></div>
        }
      </section>

      <section class="card">
        <div class="row"><h2>Subscribers</h2><span class="spacer"></span><button type="button" class="btn-secondary" (click)="loadSubscribers()">Show list</button></div>
        @if (subscribers().length) {
          <div class="table-wrap"><table>
            <thead><tr><th>Email</th><th>Name</th><th>Opted in via</th><th>Since</th><th>Status</th></tr></thead>
            <tbody>
              @for (s of subscribers(); track s.email) {
                <tr><td>{{ s.email }}</td><td>{{ s.name || '—' }}</td><td>{{ s.source }}</td><td>{{ s.consented_at | date:'d MMM yyyy' }}</td>
                  <td><span class="badge" [class.active]="!s.unsubscribed_at" [class.cancelled]="s.unsubscribed_at">{{ s.unsubscribed_at ? 'unsubscribed' : 'subscribed' }}</span></td></tr>
              }
            </tbody>
          </table></div>
        }
      </section>
    }
  </div>
  `
})
export class BusinessMarketingComponent implements OnInit {
  private svc = inject(PlanFeaturesService);
  locked = signal<Locked | null>(null);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  sending = signal(false);
  data = signal<any>(null);
  subscribers = signal<any[]>([]);
  subject = '';
  body = '';

  ngOnInit(): void { this.load(); }

  remaining(): number {
    const d = this.data();
    return d ? Math.max(0, (d.monthly_limit || 0) - (d.sent_this_month || 0)) : 0;
  }

  load(): void {
    this.svc.marketing().subscribe({
      next: (d) => this.data.set(d),
      error: (e) => { this.locked.set(lockedFrom(e)); if (!this.locked()) this.error.set(apiError(e, 'Could not load email marketing.')); }
    });
  }

  loadSubscribers(): void {
    this.svc.subscribers().subscribe({ next: (r) => this.subscribers.set(r.subscribers || []), error: (e) => this.error.set(apiError(e)) });
  }

  send(): void {
    const n = this.data()?.subscribers?.subscribed || 0;
    if (!confirm(`Send "${this.subject.trim()}" to ${n} subscribers now?`)) return;
    this.sending.set(true); this.error.set(null);
    this.svc.sendCampaign(this.subject.trim(), this.body.trim()).subscribe({
      next: () => { this.sending.set(false); this.message.set('Campaign is sending. Delivery numbers update below.'); this.subject = ''; this.body = ''; setTimeout(() => this.load(), 3000); this.load(); },
      error: (e) => { this.sending.set(false); this.error.set(apiError(e, 'Could not send the campaign.')); }
    });
  }
}
