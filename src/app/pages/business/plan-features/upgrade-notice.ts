import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

export interface Locked { feature: string; plan: string; }

/** Turn a 403 { requiredFeature, plan } API error into a Locked state (or null). */
export function lockedFrom(err: any): Locked | null {
  const b = err?.error;
  return err?.status === 403 && b?.requiredFeature ? { feature: b.requiredFeature, plan: b.plan || 'current' } : null;
}

const NEEDED_PLAN: Record<string, string> = {
  reviewManagement: 'Starter', reservationSystem: 'Starter',
  loyaltyProgram: 'Basic', onlineOrdering: 'Basic', analyticsAccess: 'Basic', socialMediaIntegration: 'Basic',
  multiLocation: 'Professional', customBranding: 'Professional', emailMarketing: 'Professional',
  prioritySupport: 'Professional', advancedAnalytics: 'Professional',
  apiAccess: 'Enterprise', customIntegrations: 'Enterprise'
};

@Component({
  selector: 'app-upgrade-notice',
  standalone: true,
  imports: [RouterLink],
  template: `
    <section class="card upgrade" role="status">
      <h2>{{ title() }} is part of the {{ needed() }} plan</h2>
      <p>Your {{ locked().plan }} plan does not include this feature. Upgrade and it switches on straight after payment.</p>
      <a class="btn-primary" routerLink="/business/accounts" [queryParams]="{ tab: 'billing' }">View plans</a>
    </section>
  `,
  styleUrl: './plan-page.scss'
})
export class UpgradeNoticeComponent {
  readonly locked = input.required<Locked>();
  readonly title = input<string>('This feature');
  needed(): string { return NEEDED_PLAN[this.locked().feature] || 'a higher'; }
}
