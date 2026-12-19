import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PlanFeaturesService, apiError } from '../../../core/services/plan-features.service';
import { Locked, UpgradeNoticeComponent, lockedFrom } from './upgrade-notice';

@Component({
  selector: 'app-business-loyalty',
  standalone: true,
  imports: [CommonModule, FormsModule, UpgradeNoticeComponent],
  styleUrl: './plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Loyalty Program</h1>
        <p>A digital stamp card: diners earn a stamp for every completed booking or order and unlock a reward.</p>
      </div>
    </header>

    @if (locked(); as l) {
      <app-upgrade-notice [locked]="l" title="The loyalty program" />
    } @else {
      @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
      @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

      <div class="stats">
        <div class="stat"><div class="value">{{ stats().members || 0 }}</div><div class="label">Members</div></div>
        <div class="stat"><div class="value">{{ stats().visits || 0 }}</div><div class="label">Stamps given</div></div>
        <div class="stat"><div class="value">{{ stats().rewards_available || 0 }}</div><div class="label">Rewards waiting</div></div>
        <div class="stat"><div class="value">{{ stats().rewards_redeemed || 0 }}</div><div class="label">Rewards redeemed</div></div>
      </div>

      <div class="grid">
        <section class="card">
          <h2>Program settings</h2>
          <label class="check"><input type="checkbox" [(ngModel)]="active" /> Program is switched on and shown on my restaurant page</label>
          <label class="field">Visits needed for a reward
            <input type="number" min="2" max="50" [(ngModel)]="visits" />
          </label>
          <label class="field">Reward
            <input type="text" maxlength="200" [(ngModel)]="reward" placeholder="e.g. A free dessert" />
          </label>
          <button type="button" class="btn-primary" (click)="save()" [disabled]="saving()">Save program</button>
        </section>

        <section class="card">
          <h2>Stamp a walk-in visit</h2>
          <p class="hint">Bookings and orders marked completed are stamped automatically. For a walk-in, enter the diner's Itiyum email.</p>
          <label class="field">Diner email <input type="email" [(ngModel)]="stampEmail" /></label>
          <button type="button" class="btn-secondary" (click)="stamp()" [disabled]="!stampEmail">Add stamp</button>
        </section>
      </div>

      <section class="card">
        <div class="row">
          <h2>Members</h2><span class="spacer"></span>
          <input type="search" placeholder="Search name or email" [(ngModel)]="q" (keyup.enter)="loadMembers()" aria-label="Search members" style="padding:.5rem .7rem;border:1px solid #ccd5dc;border-radius:.5rem" />
        </div>
        @if (!members().length) {
          <p class="empty">No members yet. Stamps start when a diner completes a booking or order.</p>
        } @else {
          <div class="table-wrap"><table>
            <thead><tr><th>Diner</th><th>Progress</th><th>Rewards</th><th>Last visit</th><th></th></tr></thead>
            <tbody>
              @for (m of members(); track m.id) {
                <tr>
                  <td>{{ m.name || 'Diner' }}<br /><span class="hint">{{ m.email }}</span></td>
                  <td>
                    <div class="progress" [attr.aria-label]="(m.visits % visits) + ' of ' + visits + ' stamps'">
                      @for (s of dots(); track $index) { <span [class.on]="$index < m.visits % visits"></span> }
                    </div>
                  </td>
                  <td>{{ m.rewards_available }} waiting · {{ m.rewards_redeemed }} used</td>
                  <td>{{ m.last_visit_at | date:'d MMM yyyy' }}</td>
                  <td>@if (m.rewards_available > 0) { <button type="button" class="btn-primary" (click)="redeem(m)">Redeem reward</button> }</td>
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
export class BusinessLoyaltyComponent implements OnInit {
  private svc = inject(PlanFeaturesService);
  locked = signal<Locked | null>(null);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  saving = signal(false);
  stats = signal<any>({});
  members = signal<any[]>([]);
  active = true;
  visits = 10;
  reward = 'A free main course';
  stampEmail = '';
  q = '';

  ngOnInit(): void { this.load(); }

  dots(): number[] { return Array.from({ length: Math.min(Math.max(this.visits || 0, 2), 50) }); }

  load(): void {
    this.svc.loyalty().subscribe({
      next: (res) => {
        const p = res.program || {};
        this.active = res.configured ? !!p.is_active : true;
        this.visits = p.visits_required || 10;
        this.reward = p.reward_description || this.reward;
        this.stats.set(res.stats || {});
        this.loadMembers();
      },
      error: (e) => { this.locked.set(lockedFrom(e)); if (!this.locked()) this.error.set(apiError(e, 'Could not load the loyalty program.')); }
    });
  }

  loadMembers(): void {
    this.svc.loyaltyMembers(this.q.trim()).subscribe({ next: (r) => this.members.set(r.members || []), error: () => {} });
  }

  save(): void {
    this.saving.set(true); this.error.set(null);
    this.svc.saveLoyalty({ visits_required: Number(this.visits), reward_description: this.reward.trim(), is_active: this.active }).subscribe({
      next: () => { this.saving.set(false); this.message.set('Loyalty program saved.'); },
      error: (e) => { this.saving.set(false); this.error.set(apiError(e, 'Could not save the program.')); }
    });
  }

  stamp(): void {
    this.error.set(null);
    this.svc.stamp(this.stampEmail.trim()).subscribe({
      next: (r) => { this.message.set(r.rewarded ? 'Stamp added — the diner unlocked a reward!' : 'Stamp added.'); this.stampEmail = ''; this.load(); },
      error: (e) => this.error.set(apiError(e, 'Could not add the stamp.'))
    });
  }

  redeem(m: any): void {
    if (!confirm(`Redeem one reward for ${m.name || m.email}?`)) return;
    this.svc.redeem(m.id).subscribe({
      next: () => { this.message.set('Reward redeemed.'); this.load(); },
      error: (e) => this.error.set(apiError(e, 'Could not redeem the reward.'))
    });
  }
}
