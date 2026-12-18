import { RequestIssueComponent, RequestIssue, requestIssue } from '../../../shared/request-issue';
import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { LucideAngularModule, Star, X, Search, RefreshCw, Package, Clock, Check, ChefHat } from 'lucide-angular';
import { environment } from '../../../../environments/environment';
import { CartService } from '../../../core/services/cart.service';
import { CurrencyService } from '../../../core/services/currency.service';

interface OrderItem {
  id: string;
  menuItemId?: string;
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
}

interface Business {
  id: string;
  name: string;
  logo: string;
  address: string;
}

interface Order {
  id: string;
  orderNumber: string;
  businessId: string;
  businessName: string;
  businessLogo: string;
  business?: Business;
  status: string;
  orderType: string;
  subtotal: number;
  discount: number;
  discountAmount: number;
  deliveryFee: number;
  totalAmount: number;
  items: OrderItem[];
  createdAt: Date;
  rating: number | null;
  orderRating: number | null;
}

@Component({
  selector: 'app-user-orders',
  standalone: true,
  imports: [RequestIssueComponent, CommonModule, FormsModule, LucideAngularModule],
  templateUrl: './user-orders.component.html',
  styleUrls: ['./user-orders.component.scss']
})
export class UserOrdersComponent implements OnInit {
  readonly loadIssue = signal<RequestIssue | null>(null);
  private http = inject(HttpClient);
  private router = inject(Router);
  private cartService = inject(CartService);
  protected currencyService = inject(CurrencyService);

  readonly Star = Star;
  readonly X = X;
  readonly Search = Search;
  readonly RefreshCw = RefreshCw;
  readonly Package = Package;
  readonly Clock = Clock;
  readonly Check = Check;
  readonly ChefHat = ChefHat;

  loading = signal(true);
  orders = signal<Order[]>([]);
  selectedOrder = signal<Order | null>(null);
  reordering = signal<string | null>(null);

  // Search and pagination
  searchQuery = signal('');
  currentPage = signal(1);
  pageSize = signal(10);
  totalOrders = signal(0);
  totalPages = signal(0);

  ngOnInit(): void {
    this.loadOrders();
  }

  loadOrders(): void {
    this.loadIssue.set(null);
    this.loading.set(true);
    const offset = (this.currentPage() - 1) * this.pageSize();
    const search = this.searchQuery();
    
    let url = `${environment.apiUrl}/orders?limit=${this.pageSize()}&offset=${offset}`;
    if (search) {
      url += `&search=${encodeURIComponent(search)}`;
    }

    this.http.get<any>(url).subscribe({
      next: (data) => {
        if (!Array.isArray(data?.orders)) {
          this.loadIssue.set(requestIssue(null, 'your orders'));
          this.loading.set(false);
          return;
        }
        // Map the nested business object to flat properties for template
        const mappedOrders = (data.orders || []).map((order: any) => ({
          ...order,
          businessId: order.business?.id || order.businessId,
          businessName: order.business?.name || order.businessName || 'Restaurant',
          businessLogo: order.business?.logo || order.businessLogo,
          rating: order.orderRating || order.rating
        }));
        this.orders.set(mappedOrders);
        this.totalOrders.set(data.total || 0);
        this.totalPages.set(Math.ceil((data.total || 0) / this.pageSize()));
        this.loading.set(false);
      },
      error: error => {
        this.loadIssue.set(requestIssue(error, 'your orders'));
        this.loading.set(false);
      }
    });
  }

  onSearchChange(): void {
    this.currentPage.set(1); // Reset to first page when searching
    this.loadOrders();
  }

  clearSearch(): void {
    this.searchQuery.set('');
    this.currentPage.set(1);
    this.loadOrders();
  }

  goToPage(page: number): void {
    if (page >= 1 && page <= this.totalPages()) {
      this.currentPage.set(page);
      this.loadOrders();
    }
  }

  nextPage(): void {
    if (this.currentPage() < this.totalPages()) {
      this.goToPage(this.currentPage() + 1);
    }
  }

  previousPage(): void {
    if (this.currentPage() > 1) {
      this.goToPage(this.currentPage() - 1);
    }
  }

  getPageNumbers(): number[] {
    const pages: number[] = [];
    const total = this.totalPages();
    const current = this.currentPage();
    
    // Show up to 5 page numbers
    let start = Math.max(1, current - 2);
    let end = Math.min(total, start + 4);
    
    if (end - start < 4) {
      start = Math.max(1, end - 4);
    }
    
    for (let i = start; i <= end; i++) {
      pages.push(i);
    }
    
    return pages;
  }

  viewOrderDetails(order: Order): void {
    this.selectedOrder.set(order);
  }

  closeOrderDetails(): void {
    this.selectedOrder.set(null);
  }

  reorder(orderId: string): void {
    const order = this.orders().find(o => o.id === orderId);
    if (!order) return;

    this.reordering.set(orderId);

    // Add all items from the order to the cart
    const businessId = order.businessId || order.business?.id;
    if (!businessId) {
      this.reordering.set(null);
      alert('Cannot reorder: Business information missing');
      return;
    }

    // Add items to cart one by one
    let addedCount = 0;
    const totalItems = order.items.length;

    order.items.forEach(item => {
      this.cartService.addToCart({
        businessId: businessId,
        menuItemId: item.menuItemId || item.id,
        quantity: item.quantity
      }).subscribe({
        next: () => {
          addedCount++;
          if (addedCount === totalItems) {
            this.reordering.set(null);
            // Get the cart ID for this business and navigate to checkout
            const cart = this.cartService.getCartForBusiness(businessId)();
            if (cart) {
              this.router.navigate(['/checkout', cart.id]);
            } else {
              alert('Failed to create cart. Please try again.');
            }
          }
        },
        error: (err) => {
          addedCount++;
          console.error('Error adding item to cart:', err);
          if (addedCount === totalItems) {
            this.reordering.set(null);
            // Try to navigate anyway
            const cart = this.cartService.getCartForBusiness(businessId)();
            if (cart) {
              this.router.navigate(['/checkout', cart.id]);
            } else {
              alert('Failed to add items to cart. Please try again.');
            }
          }
        }
      });
    });
  }

  rateOrder(orderId: string, rating: number): void {
    this.http.patch<any>(`${environment.apiUrl}/orders/${orderId}/rate`, { rating }).subscribe({
      next: () => {
        // Update the order in the list
        this.orders.update(orders => 
          orders.map(o => o.id === orderId ? { ...o, rating } : o)
        );
        if (this.selectedOrder()?.id === orderId) {
          this.selectedOrder.update(o => o ? { ...o, rating } : null);
        }
      },
      error: (err) => {
        alert(err.error?.error || 'Failed to rate order');
      }
    });
  }

  getStatusClass(status: string): string {
    switch (status) {
      case 'completed': return 'status-completed';
      case 'pending': return 'status-pending';
      case 'confirmed': return 'status-confirmed';
      case 'preparing': return 'status-preparing';
      case 'ready': return 'status-ready';
      case 'delivered': return 'status-delivered';
      case 'cancelled': return 'status-cancelled';
      default: return '';
    }
  }

  getStarArray(rating: number): number[] {
    return Array(5).fill(0).map((_, i) => i < Math.round(rating) ? 1 : 0);
  }

  getStatusIcon(status: string): any {
    const icons: Record<string, any> = {
      completed: this.Check,
      pending: this.Clock,
      confirmed: this.Check,
      preparing: this.ChefHat,
      ready: this.Package,
      delivered: this.Package,
      cancelled: this.X
    };
    return icons[status] || this.Package;
  }

  formatDate(date: Date): string {
    return new Date(date).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }
}

