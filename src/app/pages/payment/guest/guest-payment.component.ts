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
      },
      error: (err) => {
        this.errorMessage.set('Failed to load payment details');
      }
    });
  }

  processPayment(): void {
    this.paymentStatus.set('processing');
    
    // TODO: Integrate with actual payment gateway (PayFast, Yoco, etc.)
    // For now, simulate payment processing
    setTimeout(() => {
      // Simulate successful payment
      this.completePayment('success');
    }, 2000);
  }

  private completePayment(status: 'success' | 'failed'): void {
    const transactionId = this.transactionId();
    
    // Notify backend of payment completion
    this.http.post(`${environment.apiUrl}/payments/guest/webhook`, {
      transactionId,
      status
    }).subscribe({
      next: () => {
        this.paymentStatus.set(status);
        
        if (status === 'success') {
          // Redirect to order confirmation after 2 seconds
          setTimeout(() => {
            const returnUrl = this.route.snapshot.queryParams['returnUrl'];
            if (returnUrl) {
              this.router.navigateByUrl(returnUrl);
            } else {
              this.router.navigate(['/orders']);
            }
          }, 2000);
        }
      },
      error: (err) => {
        this.errorMessage.set('Failed to complete payment');
        this.paymentStatus.set('failed');
      }
    });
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
