import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { PlanFeaturesService, apiError } from '../../../core/services/plan-features.service';

@Component({
  selector: 'app-user-loyalty',
  standalone: true,
  imports: [CommonModule, RouterLink],
  styleUrl: '../../business/plan-features/plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Loyalty Cards</h1>
        <p>Your stamp cards at restaurants on Itiyum. Completed bookings and orders earn stamps automatically.</p>
      </div>
    </header>
    @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }
    <div class="grid">
      @for (c of cards(); track c.business_id) {
        <article class="card">
          <h2><a [routerLink]="['/restaurants', c.business_id]">{{ c.business_name }}</a></h2>
          <div class="progress" [attr.aria-label]="c.progress + ' of ' + c.visits_required + ' stamps'" style="margin:.5rem 0">
            @for (s of range(c.visits_required); track $index) { <span [class.on]="$index < c.progress"></span> }
          </div>
          <p class="hint">{{ c.progress }} of {{ c.visits_required }} stamps · reward: {{ c.reward_description }}</p>
          @if (c.rewards_available > 0) {
            <div class="alert ok"><strong>{{ c.rewards_available }} reward{{ c.rewards_available > 1 ? 's' : '' }} ready!</strong> Show this card at the restaurant to redeem.</div>
          }
          <p class="hint">{{ c.visits }} visits in total · {{ c.rewards_redeemed }} rewards redeemed @if (!c.is_active) { · program paused }</p>
        </article>
      } @empty {
        <div class="card empty">No stamp cards yet. Book or order at a restaurant with a loyalty program to start collecting stamps.</div>
      }
    </div>
  </div>
  `
})
export class UserLoyaltyComponent implements OnInit {
  private svc = inject(PlanFeaturesService);
  cards = signal<any[]>([]);
  error = signal<string | null>(null);
  ngOnInit(): void {
    this.svc.myLoyaltyCards().subscribe({ next: (r) => this.cards.set(r.cards || []), error: (e) => this.error.set(apiError(e, 'Could not load your loyalty cards.')) });
  }
  range(n: number): number[] { return Array.from({ length: Math.min(Math.max(n || 0, 0), 50) }); }
}
