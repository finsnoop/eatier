import { Component, OnInit, inject, signal } from '@angular/core';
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
export class OrderConfirmationComponent implements OnInit {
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
  order = signal<OrderDetails | null>(null);
  orderNumber = signal('');

  ngOnInit(): void {
    this.route.params.subscribe(params => {
      const orderId = params['orderId'];
      this.route.queryParams.subscribe(query => {
        this.orderNumber.set(query['orderNumber'] || '');
      });
      this.loadOrderDetails(orderId);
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
        this.loading.set(false);
      },
      error: () => {
        // Even if we can't load details, show basic confirmation
        this.loading.set(false);
      }
    });
  }

  formatPrice(amount: number): string {
    return `R ${amount.toLocaleString()}`;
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

