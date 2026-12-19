import { Component, OnInit, inject, signal } from '@angular/core';
import { AuthService } from '../../core/services/auth.service';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { environment } from '../../../environments/environment';
import { resolvePlanFeatures } from '../../shared/subscription-features';
import { LucideAngularModule, Store, ChefHat, UtensilsCrossed, User, Check, Lock, Smartphone, BarChart3, Target, AlertTriangle } from 'lucide-angular';

interface SubscriptionPlan {
  id: string;
  plan_code: string;
  user_type: string;
  name: string;
  description: string;
  monthly_price: number;
  yearly_price: number;
  features: any;
  max_menu_items: number;
  max_images: number;
  max_locations: number;
  advertising_credits: number;
  is_popular: boolean;
  trial_days: number;
}

@Component({
  selector: 'app-subscribe',
  standalone: true,
  imports: [CommonModule, LucideAngularModule],
  templateUrl: './subscribe.component.html',
  styleUrls: ['./subscribe.component.scss']
})
export class SubscribeComponent implements OnInit {
  private http = inject(HttpClient);
  private authService = inject(AuthService);
  private router = inject(Router);

  // Lucide Icons
  readonly Store = Store;
  readonly ChefHat = ChefHat;
  readonly UtensilsCrossed = UtensilsCrossed;
  readonly User = User;
  readonly Check = Check;
  readonly Lock = Lock;
  readonly Smartphone = Smartphone;
  readonly BarChart3 = BarChart3;
  readonly Target = Target;
  readonly AlertTriangle = AlertTriangle;

  // State
  plans = signal<SubscriptionPlan[]>([]);
  loading = signal(true);
  error = signal<string | null>(null);
  billingCycle = signal<'monthly' | 'yearly'>('monthly');
  selectedUserType = signal<string>('business_owner');
  processingPlanId = signal<string | null>(null);
  paymentProvider = signal<'zapper' | 'bank'>('zapper');
  bankDetails = signal<any | null>(null);
  showBankDetails = signal(false);
  bankReference = signal<string | null>(null);
  bankInstructions = signal<string | null>(null);
  bankAmount = signal<number | null>(null);
  bankSubmitted = signal(false);
  notice = signal<string | null>(null);

  // User types for tabs
  readonly userTypes = [
    { id: 'business_owner', name: 'Business Owners', description: 'Restaurants & Food Businesses' },
    { id: 'specialist', name: 'Specialists', description: 'Chefs, Caterers & Food Experts' },
    { id: 'food_enthusiast', name: 'Food Enthusiasts', description: 'Passionate Foodies' },
    { id: 'normal_user', name: 'Regular Users', description: 'Casual Diners' }
  ];

  // Helper method to get icon for user type
  getUserTypeIcon(userTypeId: string) {
    switch (userTypeId) {
      case 'business_owner': return this.Store;
      case 'specialist': return this.ChefHat;
      case 'food_enthusiast': return this.UtensilsCrossed;
      case 'normal_user': return this.User;
      default: return this.User;
    }
  }

  ngOnInit(): void {
    this.loadPlans();
  }

  loadPlans(): void {
    this.loading.set(true);
    this.http.get<SubscriptionPlan[]>(`${environment.apiUrl}/subscriptions/plans`)
      .subscribe({
        next: (plans) => {
          // Cheapest first, and at most one "Most popular" per audience (several plans were flagged)
          const sorted = [...plans].sort((a: any, b: any) => Number(a.monthly_price) - Number(b.monthly_price));
          const seen = new Set<string>();
          for (const p of sorted as any[]) {
            const audience = p.user_type || 'all';
            if (p.is_popular && seen.has(audience)) p.is_popular = false;
            if (p.is_popular) seen.add(audience);
          }
          this.plans.set(sorted);
          this.loading.set(false);
        },
        error: (err) => {
          this.error.set('Failed to load subscription plans');
          this.loading.set(false);
          console.error('Error loading plans:', err);
        }
      });
  }

  get filteredPlans(): SubscriptionPlan[] {
    return this.plans().filter(p => p.user_type === this.selectedUserType());
  }

  selectUserType(type: string): void {
    this.selectedUserType.set(type);
  }

  toggleBillingCycle(): void {
    this.billingCycle.set(this.billingCycle() === 'monthly' ? 'yearly' : 'monthly');
  }
  setPaymentProvider(provider: 'zapper' | 'bank'): void {
    this.paymentProvider.set(provider);
    this.bankDetails.set(null);
    this.bankReference.set(null);
    this.bankInstructions.set(null);
    this.bankAmount.set(null);
    this.showBankDetails.set(false);
    this.bankSubmitted.set(false);
  }

  copyBankReference(): void {
    const ref = this.bankReference();
    if (ref) {
      navigator.clipboard?.writeText(ref);
    }
  }

  hideBankDetails(): void {
    this.showBankDetails.set(false);
  }

  /**
   * The user has completed the EFT. Record that the transfer was made so the
   * platform can verify/match it, then show a clear pending state.
   */
  confirmBankTransfer(): void {
    const reference = this.bankReference();
    this.hideBankDetails();
    if (!reference) return;

    this.http.post<any>(`${environment.apiUrl}/payments/bank/confirm`, { reference }).subscribe({
      next: () => this.bankSubmitted.set(true),
      // Even if the confirmation call fails, the payment intent is already
      // recorded server-side, so still show the pending message.
      error: () => this.bankSubmitted.set(true)
    });
  }

  getPrice(plan: SubscriptionPlan): number {
    return this.billingCycle() === 'yearly' ? plan.yearly_price : plan.monthly_price;
  }

  getMonthlyEquivalent(plan: SubscriptionPlan): number {
    if (this.billingCycle() === 'yearly') {
      return Math.round(plan.yearly_price / 12);
    }
    return plan.monthly_price;
  }

  getSavingsPercent(plan: SubscriptionPlan): number {
    if (plan.monthly_price === 0) return 0;
    const yearlyTotal = plan.yearly_price;
    const monthlyTotal = plan.monthly_price * 12;
    return Math.round(((monthlyTotal - yearlyTotal) / monthlyTotal) * 100);
  }

  getFeaturesList(plan: SubscriptionPlan): string[] {
    return resolvePlanFeatures(plan.features, plan);
  }

  subscribeToPlan(plan: SubscriptionPlan): void {
    const userId = (this.authService.currentUser()?.id ?? null);
    const userEmail = localStorage.getItem('user_email');

    if (!userId || !userEmail) {
      // Redirect to login with return URL
      this.router.navigate(['/login'], {
        queryParams: { returnUrl: '/pricing' }
      });
      return;
    }

    this.processingPlanId.set(plan.id);

    const handleError = (err: any) => {
      this.processingPlanId.set(null);
      // Moving to a cheaper plan needs no payment: schedule it for the end of the paid period
      const q = err?.error?.quote;
      if (err?.status === 409 && q && (q.action === 'downgrade' || q.action === 'switch_free')) {
        const when = q.effectiveAt ? new Date(q.effectiveAt).toLocaleDateString() : 'now';
        if (confirm(`Switch to ${plan.name}? You keep your current features until ${when}.`)) {
          this.http.post<any>(`${environment.apiUrl}/subscriptions/change`, { planId: plan.id, billingCycle: this.billingCycle() }).subscribe({
            next: () => this.notice.set(`Your change to ${plan.name} is scheduled for ${when}.`),
            error: (e) => this.error.set(e?.error?.error || 'Could not schedule the change')
          });
        }
        return;
      }
      this.error.set(err?.error?.error || 'Failed to process payment');
      setTimeout(() => this.error.set(null), 5000);
    };

    const price = this.getPrice(plan);

    // Free plans are activated immediately regardless of payment provider
    if (price === 0) {
      this.http.post<any>(`${environment.apiUrl}/subscriptions/subscribe`, {
        userId,
        planId: plan.id,
        billingCycle: this.billingCycle(),
        email: userEmail
      }).subscribe({
        next: (response) => {
          this.processingPlanId.set(null);
          this.router.navigate(['/dashboard'], {
            queryParams: { subscribed: 'true', plan: plan.name }
          });
        },
        error: handleError
      });
      return;
    }

    // Zapper: initialize a Hosted Payment Page session and redirect
    if (this.paymentProvider() === 'zapper') {
      this.http.post<any>(`${environment.apiUrl}/payments/zapper/initialize`, {
        type: 'subscription',
        amountZAR: price,
        planId: plan.id,
        billingCycle: this.billingCycle()
      }).subscribe({
        next: (response) => {
          this.processingPlanId.set(null);
          if (response?.activated) {
            this.notice.set(`You are now on ${plan.name}. Your credit covered the upgrade.`);
            return;
          }
          if (response?.redirectUrl) {
            localStorage.setItem('zapper_session_id', response.sessionId);
            window.location.href = response.redirectUrl;
          } else {
            this.error.set(response?.error || 'Failed to create Zapper session');
            setTimeout(() => this.error.set(null), 5000);
          }
        },
        error: handleError
      });
      return;
    }

    // Bank transfer / EFT: show the business banking details with a reference
    this.http.post<any>(`${environment.apiUrl}/payments/bank/initialize`, {
      type: 'subscription',
      amountZAR: price,
      planId: plan.id,
      billingCycle: this.billingCycle()
    }).subscribe({
      next: (response) => {
        this.processingPlanId.set(null);
        if (response?.success) {
          this.bankDetails.set(response.bankDetails);
          this.bankReference.set(response.reference);
          this.bankInstructions.set(response.instructions);
          this.bankAmount.set(Number(response.amount ?? price));
          this.showBankDetails.set(true);
        } else {
          this.error.set(response?.error || 'Failed to create bank transfer instruction');
          setTimeout(() => this.error.set(null), 5000);
        }
      },
      error: handleError
    });
  }

  formatCurrency(amount: number): string {
    return new Intl.NumberFormat('en-ZA', {
      style: 'currency',
      currency: 'ZAR',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    }).format(amount);
  }
}
