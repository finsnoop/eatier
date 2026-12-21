import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';

interface PaymentVerification {
  success: boolean;
  status: string;
  amount: number;
  currency: string;
  reference: string;
  customer: {
    email: string;
  };
  paid_at: string;
  channel: string;
  metadata: any;
}

@Component({
  selector: 'app-payment-callback',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './payment-callback.component.html',
  styleUrls: ['./payment-callback.component.scss']
})
export class PaymentCallbackComponent implements OnInit {
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private http = inject(HttpClient);

  // State signals
  loading = signal(true);
  paymentStatus = signal<'success' | 'failed' | 'pending' | 'error'>('pending');
  paymentDetails = signal<PaymentVerification | null>(null);
  errorMessage = signal('');

  ngOnInit(): void {
    const provider = this.route.snapshot.queryParamMap.get('provider');

    // Zapper Hosted Payment Page flow: poll the session status
    if (provider === 'zapper') {
      const sessionId = this.route.snapshot.queryParamMap.get('sessionId') ||
                        this.route.snapshot.queryParamMap.get('sid') ||
                        localStorage.getItem('zapper_session_id');
      const reference = this.route.snapshot.queryParamMap.get('reference') ||
                        localStorage.getItem('zapper_reference') || '';
      if (sessionId || reference) {
        this.verifyZapper(sessionId || '', reference, 0);
      } else {
        this.loading.set(false);
        this.paymentStatus.set('error');
        this.errorMessage.set('No Zapper session reference found');
      }
      return;
    }

    // Legacy fallback for the retired hosted-page redirect flow
    const reference = this.route.snapshot.queryParamMap.get('reference') ||
                      this.route.snapshot.queryParamMap.get('trxref');

    if (reference) {
      this.verifyPayment(reference);
    } else {
      this.loading.set(false);
      this.paymentStatus.set('error');
      this.errorMessage.set('No payment reference found');
    }
  }

  private readonly maxVerifyAttempts = 10;

  /**
   * Verify a Zapper payment by polling the backend (which finalizes the order server-side).
   * Retries while the payment is still pending. Success is only shown once the
   * backend confirms it, and it is never downgraded to a failure afterwards.
   */
  private verifyZapper(sessionId: string, reference: string, attempt: number): void {
    let url = `${environment.apiUrl}/payments/zapper/verify`;
    if (sessionId) url = `${url}?sessionId=${encodeURIComponent(sessionId)}`;
    else url = `${url}?reference=${encodeURIComponent(reference)}`;

    this.http.get<{ success: boolean; status: string; paymentReference?: string; userMessage?: string }>(url)
      .subscribe({
        next: (response) => {
          if (response.success) {
            this.loading.set(false);
            this.paymentStatus.set('success');
            this.paymentDetails.set({
              success: true,
              status: 'success',
              reference: response.paymentReference || reference,
              amount: 0,
              currency: 'ZAR',
              customer: { email: '' },
              paid_at: new Date().toISOString(),
              channel: 'zapper',
              metadata: null
            });
            return;
          }

          if (response.status === 'Failed') {
            this.loading.set(false);
            this.paymentStatus.set('failed');
            this.errorMessage.set(response.userMessage || 'Payment not completed. You can retry or contact support.');
            return;
          }

          // Pending: keep polling for a while, then leave it as "processing"
          // rather than showing a failure the payment may not have.
          if (attempt < this.maxVerifyAttempts) {
            setTimeout(() => this.verifyZapper(sessionId, reference, attempt + 1), 2000);
          } else {
            this.loading.set(false);
            this.paymentStatus.set('pending');
            if (reference) {
              this.paymentDetails.set({
                success: false,
                status: 'pending',
                reference,
                amount: 0,
                currency: 'ZAR',
                customer: { email: '' },
                paid_at: new Date().toISOString(),
                channel: 'zapper',
                metadata: null
              });
            }
          }
        },
      error: (error) => {
        this.loading.set(false);
        this.paymentStatus.set('error');
        this.errorMessage.set(error.error?.error || 'Failed to verify Zapper payment. The webhook may still be processing — details will be updated automatically.');
      }
    });
  }

  verifyPayment(reference: string): void {
    this.http.get<PaymentVerification>(`${environment.apiUrl}/payments/verify/${reference}`)
      .subscribe({
        next: (response) => {
          this.paymentDetails.set(response);

          if (response.status === 'success') {
            this.paymentStatus.set('success');
            // Handle specific payment types
            this.handleSuccessfulPayment(response);
          } else if (response.status === 'failed') {
            this.loading.set(false);
            this.paymentStatus.set('failed');
          } else {
            this.loading.set(false);
            this.paymentStatus.set('pending');
          }
        },
        error: (error) => {
          this.loading.set(false);
          this.paymentStatus.set('error');
          this.errorMessage.set(error.error?.error || 'Failed to verify payment');
        }
      });
  }

  private handleSuccessfulPayment(payment: PaymentVerification): void {
    const metadata = payment.metadata;

    if (metadata?.type === 'subscription') {
      // Activate subscription
      this.http.post(`${environment.apiUrl}/subscriptions/activate`, { reference: payment.reference })
        .subscribe({
          next: () => {
            this.loading.set(false);
            console.log('Subscription activated successfully');
          },
          error: (err) => {
            this.loading.set(false);
            console.error('Failed to activate subscription:', err);
          }
        });
    } else if (metadata?.type === 'ad_campaign') {
      // Activate ad campaign
      this.http.post(`${environment.apiUrl}/business-ads/my-ads/${metadata.ad_campaign_id}/verify-payment`, {
        reference: payment.reference,
        userId: metadata.user_id
      }).subscribe({
        next: () => {
          this.loading.set(false);
          console.log('Ad campaign activated successfully');
        },
        error: (err) => {
          this.loading.set(false);
          console.error('Failed to activate ad campaign:', err);
        }
      });
    } else {
      this.loading.set(false);
    }
  }

  goHome(): void {
    this.router.navigate(['/']);
  }

  goToDashboard(): void {
    // Get user role from the stored user object
    let userRole = 'normal_user';
    try {
      const userJson = localStorage.getItem('itiyum_user');
      if (userJson) {
        const user = JSON.parse(userJson);
        userRole = user.role || 'normal_user';
      }
    } catch (e) {
      console.error('Error parsing user data:', e);
    }

    const dashboardRoutes: Record<string, string> = {
      'itiyum_admin': '/admin/overview',
      'business_owner': '/business/overview',
      'business': '/business/overview',
      'specialist': '/dashboard/specialist/overview',
      'food_enthusiast': '/dashboard/food-enthusiast/overview',
      'normal_user': '/dashboard/user/overview'
    };
    this.router.navigate([dashboardRoutes[userRole] || '/dashboard/user/overview']);
  }

  retryPayment(): void {
    // Navigate back to the page where payment was initiated
    const metadata = this.paymentDetails()?.metadata;
    if (metadata?.returnUrl) {
      this.router.navigateByUrl(metadata.returnUrl);
    } else {
      this.goHome();
    }
  }

  formatAmount(amount: number, currency: string): string {
    void currency; // always Rand
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'ZAR',
      currencyDisplay: 'narrowSymbol'
    }).format(amount);
  }

  formatDate(dateString: string): string {
    return new Date(dateString).toLocaleString('en-ZA', {
      dateStyle: 'medium',
      timeStyle: 'short'
    });
  }
}

