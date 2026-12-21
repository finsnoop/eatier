import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../../environments/environment';
import { LucideAngularModule, Mail, ChefHat, Smartphone, Check, Car, Store } from 'lucide-angular';
import { AuthService } from '../../../core/services/auth.service';
import { UserRole } from '../../../shared/models/user.model';

interface OrderDetails {
  id: string;
  orderNumber: string;
  status: string;
  orderType: string;
  totalAmount: number;
  businessName: string;
  createdAt: string;
  deliveryAddress?: {
    addressLine1: string;
    addressLine2?: string;
    city: string;
  };
  items: Array<{
    name: string;
    quantity: number;
    price: number;
  }>;
}

@Component({
  selector: 'app-order-confirmation',
  standalone: true,
  imports: [CommonModule, RouterModule, LucideAngularModule],
  templateUrl: './order-confirmation.component.html',
  styleUrls: ['./order-confirmation.component.scss']
})
export class OrderConfirmationComponent implements OnInit, OnDestroy {
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private http = inject(HttpClient);
  private authService = inject(AuthService);

  // Lucide Icons
  readonly Mail = Mail;
  readonly ChefHat = ChefHat;
  readonly Smartphone = Smartphone;
  readonly Check = Check;
  readonly Car = Car;
  readonly Store = Store;

  loading = signal(true);
  error = signal<string | null>(null);
  // Returning from the payment page: pending → succeeded / failed (confirmed by the gateway)
  payment = signal<'none' | 'checking' | 'succeeded' | 'failed' | 'pending'>('none');
  trackingToken = signal<string | null>(null);
  private pollTimer: any;
  private orderId = '';
  order = signal<OrderDetails | null>(null);
  orderNumber = signal('');

  ngOnInit(): void {
    this.route.params.subscribe(params => {
      const orderId = params['orderId'];
      this.orderId = orderId;
      try {
        this.trackingToken.set(sessionStorage.getItem(`itiyum_track_${orderId}`));
        const n = sessionStorage.getItem(`itiyum_order_number_${orderId}`);
        if (n) this.orderNumber.set(n);
      } catch { /* storage off */ }
      this.route.queryParams.subscribe(query => {
        if (query['orderNumber']) this.orderNumber.set(query['orderNumber']);
        if (query['reference']) this.checkPayment(query['reference'], 0);
      });
      this.loadOrderDetails(orderId);
    });
  }

  ngOnDestroy(): void { clearTimeout(this.pollTimer); }

  /** The gateway's webhook can land a few seconds after the diner returns; poll for up to ~30s. */
  private checkPayment(reference: string, attempt: number): void {
    this.payment.set('checking');
    this.http.get<{ status: string }>(`${environment.apiUrl}/payments/status/${encodeURIComponent(reference)}${attempt > 0 ? '?refresh=1' : ''}`).subscribe({
      next: (r) => {
        if (r.status === 'succeeded' || r.status === 'partially_refunded') { this.payment.set('succeeded'); this.loadOrderDetails(this.orderId); return; }
        if (r.status === 'failed' || r.status === 'cancelled' || r.status === 'expired') { this.payment.set('failed'); return; }
        if (attempt < 10) this.pollTimer = setTimeout(() => this.checkPayment(reference, attempt + 1), 3000);
        else this.payment.set('pending');
      },
      error: () => this.payment.set('pending')
    });
  }

  loadOrderDetails(orderId: string): void {
    this.loading.set(true);
    this.http.get<any>(`${environment.apiUrl}/orders/${orderId}`).subscribe({
      next: (response) => {
        // Backend returns order data directly or wrapped
        const orderData = response.order || response;
        // Map backend structure to frontend expectations
        const mappedOrder: OrderDetails = {
          id: orderData.id,
          orderNumber: orderData.orderNumber || orderData.order_number,
          status: orderData.status,
          orderType: orderData.orderType || orderData.order_type,
          totalAmount: orderData.totalAmount || orderData.total_amount,
          businessName: orderData.businessName || orderData.business?.name || orderData.business_name,
          createdAt: orderData.createdAt || orderData.created_at,
          deliveryAddress: orderData.deliveryAddress || orderData.delivery_address,
          items: (orderData.items || []).map((item: any) => ({
            name: item.name || item.item_name,
            quantity: item.quantity,
            price: item.unitPrice || item.totalPrice || item.price
          }))
        };
        this.order.set(mappedOrder);
        if (orderData.trackingToken) this.trackingToken.set(orderData.trackingToken);
        this.loading.set(false);
      },
      error: () => {
        // Even if we can't load details, show basic confirmation
        this.loading.set(false);
      }
    });
  }

  formatPrice(amount: number): string {
    return `R${Number(amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  goToOrders(): void {
    const user = this.authService.currentUser();
    if (user) {
      // Redirect based on user role
      switch (user.role) {
        case UserRole.BUSINESS:
          this.router.navigate(['/business/orders']);
          break;
        case UserRole.FOOD_ENTHUSIAST:
          this.router.navigate(['/dashboard/user/orders']);
          break;
        case UserRole.SPECIALIST:
          this.router.navigate(['/dashboard/specialist/orders']);
          break;
        case UserRole.EATIER:
          this.router.navigate(['/admin/orders']);
          break;
        default:
          this.router.navigate(['/dashboard/user/orders']);
          break;
      }
    } else {
      // Guest users - redirect to restaurants
      this.router.navigate(['/restaurants']);
    }
  }

  continueShopping(): void {
    this.router.navigate(['/restaurants']);
  }
}

