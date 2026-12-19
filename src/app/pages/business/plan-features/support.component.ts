import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PlanFeaturesService, apiError } from '../../../core/services/plan-features.service';

@Component({
  selector: 'app-support',
  standalone: true,
  imports: [CommonModule, FormsModule],
  styleUrl: './plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Support</h1>
        <p>Ask the Itiyum team for help. We reply here and by email.</p>
      </div>
      @if (priority()) { <span class="badge priority">Priority support · reply within {{ target() }} hours</span> }
      @else { <span class="badge">Standard support · reply within {{ target() }} hours</span> }
    </header>

    @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
    @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

    <section class="card">
      <h2>New request</h2>
      <div class="grid">
        <label class="field">Subject <input type="text" maxlength="200" [(ngModel)]="subject" /></label>
        <label class="field">Topic
          <select [(ngModel)]="category">
            <option value="general">General</option><option value="billing">Billing &amp; plans</option>
            <option value="technical">Something is not working</option><option value="listing">My listing</option>
            <option value="account">Account &amp; login</option><option value="feature_request">Feature request</option>
          </select>
        </label>
      </div>
      <label class="field">How can we help? <textarea maxlength="5000" [(ngModel)]="body"></textarea></label>
      <button type="button" class="btn-primary" (click)="submit()" [disabled]="sending() || !subject.trim() || !body.trim()">Send request</button>
      @if (!priority()) { <p class="hint" style="margin-top:.75rem">Professional and Enterprise plans get priority support with a {{ 4 }}-hour response target.</p> }
    </section>

    <section class="card">
      <h2>Your requests</h2>
      @for (t of tickets(); track t.id) {
        <article class="order-card" style="margin-bottom:.75rem">
          <div class="row">
            <strong>{{ t.subject }}</strong>
            <span class="badge" [class]="t.status">{{ t.status.replace('_', ' ') }}</span>
            @if (t.priority === 'priority') { <span class="badge priority">priority</span> }
            <span class="spacer"></span><span class="meta">{{ t.created_at | date:'d MMM yyyy, HH:mm' }}</span>
          </div>
          <p class="meta" style="white-space:pre-wrap">{{ t.message }}</p>
          @if (t.admin_response) {
            <div class="alert ok" style="white-space:pre-wrap"><strong>Itiyum support:</strong> {{ t.admin_response }}</div>
          } @else if (t.status === 'open' || t.status === 'in_progress') {
            <p class="meta">We aim to reply by {{ t.due_at | date:'d MMM, HH:mm' }}.</p>
          }
          @if (t.status !== 'closed') { <button type="button" class="btn-link" (click)="close(t)">Close request</button> }
        </article>
      } @empty {
        <p class="empty">No requests yet.</p>
      }
    </section>
  </div>
  `
})
export class SupportComponent implements OnInit {
  private svc = inject(PlanFeaturesService);
  tickets = signal<any[]>([]);
  priority = signal(false);
  target = signal(48);
  sending = signal(false);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  subject = ''; body = ''; category = 'general';

  ngOnInit(): void { this.load(); }

  load(): void {
    this.svc.tickets().subscribe({
      next: (r) => { this.tickets.set(r.tickets || []); this.priority.set(!!r.priority_support); this.target.set(r.response_target_hours || 48); },
      error: (e) => this.error.set(apiError(e, 'Could not load your requests.'))
    });
  }

  submit(): void {
    this.sending.set(true); this.error.set(null);
    this.svc.openTicket({ subject: this.subject.trim(), message: this.body.trim(), category: this.category }).subscribe({
      next: (r) => {
        this.sending.set(false);
        this.message.set(`Thanks — we received your request and aim to reply within ${r.response_target_hours} hours.`);
        this.subject = ''; this.body = '';
        this.load();
      },
      error: (e) => { this.sending.set(false); this.error.set(apiError(e, 'Could not send your request.')); }
    });
  }

  close(t: any): void {
    this.svc.closeTicket(t.id).subscribe({ next: () => this.load(), error: (e) => this.error.set(apiError(e)) });
  }
}
