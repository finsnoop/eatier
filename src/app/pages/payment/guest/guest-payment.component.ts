import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { LucideAngularModule, CreditCard, CheckCircle, XCircle, Loader } from 'lucide-angular';
import { environment } from '../../../../environments/environment';

@Component({
  selector: 'app-guest-payment',
  standalone: true,
  imports: [CommonModule, RouterModule, FormsModule, LucideAngularModule],
  templateUrl: './guest-payment.component.html',
  styleUrls: ['./guest-payment.component.scss']
})
export class GuestPaymentComponent implements OnInit {
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private http = inject(HttpClient);

  // Lucide Icons
  readonly CreditCard = CreditCard;
  readonly CheckCircle = CheckCircle;
  readonly XCircle = XCircle;
  readonly Loader = Loader;

  transactionId = signal<string>('');
  paymentStatus = signal<'pending' | 'processing' | 'success' | 'failed'>('pending');
  amount = signal<number>(0);
  orderNumber = signal<string>('');
  errorMessage = signal<string>('');

  ngOnInit(): void {
    this.transactionId.set(this.route.snapshot.params['transactionId']);
    this.loadPaymentDetails();
  }

  private loadPaymentDetails(): void {
    const transactionId = this.transactionId();
    if (!transactionId) {
      this.errorMessage.set('Invalid transaction');
      return;
    }

    this.http.get<any>(`${environment.apiUrl}/payments/guest/status/${transactionId}`).subscribe({
      next: (response) => {
        this.amount.set(response.amount);
        this.orderNumber.set(response.orderNumber);
        this.paymentStatus.set(response.status);
        this.completePayment();
      },
      error: (err) => {
        this.errorMessage.set('Failed to load payment details');
      }
    });
  }

  /**
   * Payment happens on the Zapper hosted page (checkout redirects there directly).
   * The result is confirmed server-side by Zapper's signed notification, so this page
   * only re-checks the status. It must never report a payment as successful itself.
   */
  processPayment(): void {
    this.paymentStatus.set('processing');
    this.loadPaymentDetails();
  }

  private completePayment(): void {
    if (this.paymentStatus() !== 'success') return;
    setTimeout(() => {
      const returnUrl = this.route.snapshot.queryParams['returnUrl'];
      // Internal paths only; navigateByUrl never leaves the app.
      if (typeof returnUrl === 'string' && returnUrl.startsWith('/') && !returnUrl.startsWith('//')) {
        this.router.navigateByUrl(returnUrl);
      } else {
        this.router.navigate(['/orders']);
      }
    }, 2000);
  }

  cancelPayment(): void {
    const cancelUrl = this.route.snapshot.queryParams['cancelUrl'];
    if (cancelUrl) {
      this.router.navigateByUrl(cancelUrl);
    } else {
      this.router.navigate(['/']);
    }
  }
}
