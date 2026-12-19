import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { CartService, CheckoutSummary, DeliveryAddress, CheckoutRequest } from '../../core/services/cart.service';
import { CurrencyService } from '../../core/services/currency.service';
import { AuthService } from '../../core/services/auth.service';
import { LucideAngularModule, Car, Store, AlertCircle, MessageSquare, Banknote, Wallet, CreditCard, UtensilsCrossed, ArrowLeft, Plus, MapPin, Phone, Check, User, Mail, Info } from 'lucide-angular';
import { environment } from '../../../environments/environment';

interface DeliveryFeeResponse {
  success: boolean;
  deliveryFee: number;
  distanceKm: number;
  duration: string;
  distanceText: string;
  pricingBreakdown: {
    baseFee: number;
    pricePerKm: number;
    distance: number;
    calculatedFee: number;
    minFee: number;
    maxFee: number;
  };
}

@Component({
  selector: 'app-checkout',
  standalone: true,
  imports: [CommonModule, RouterModule, FormsModule, LucideAngularModule],
  templateUrl: './checkout.component.html',
  styleUrls: ['./checkout.component.scss']
})
export class CheckoutComponent implements OnInit {
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private cartService = inject(CartService);
  private currencyService = inject(CurrencyService);
  private authService = inject(AuthService);
  private http = inject(HttpClient);

  isAuthenticated = this.authService.isAuthenticated;

  // Lucide Icons
  readonly Car = Car;
  readonly Store = Store;
  readonly AlertCircle = AlertCircle;
  readonly MessageSquare = MessageSquare;
  readonly Banknote = Banknote;
  readonly Wallet = Wallet;
  readonly CreditCard = CreditCard;
  readonly UtensilsCrossed = UtensilsCrossed;
  readonly ArrowLeft = ArrowLeft;
  readonly Plus = Plus;
  readonly MapPin = MapPin;
  readonly Phone = Phone;
  readonly Check = Check;
  readonly User = User;
  readonly Mail = Mail;
  readonly Info = Info;

  // State
  loading = signal(true);
  submitting = signal(false);
  error = signal<string | null>(null);
  checkoutSummary = signal<CheckoutSummary | null>(null);
  calculatingDelivery = signal(false);

  // Form state
  selectedAddressId = signal<string | null>(null);
  useNewAddress = signal(false);
  newAddress = signal<Partial<DeliveryAddress>>({
    label: 'Home',
    addressLine1: '',
    city: 'Johannesburg',
    country: 'South Africa'
  });
  deliveryInstructions = signal('');
  paymentMethod = signal(this.authService.isAuthenticated() ? 'cash' : 'ewallet');
  saveAddress = signal(false);
  marketingConsent = signal(false);
  deliveryFeeInfo = signal<{ fee: number; distance: number; duration: string } | null>(null);

  // Guest information
  guestFirstName = signal('');
  guestLastName = signal('');
  guestEmail = signal('');
  guestPhone = signal('');

  // Order type
  orderType = signal<'delivery' | 'pickup'>('delivery');

  // Payment methods
  readonly PAYMENT_METHODS = [
    { value: 'cash', label: 'Cash', description: 'Pay with cash on delivery/pickup' },
    { value: 'credit_card', label: 'Credit Card', description: 'Pay securely with Visa, Mastercard, or other cards' },
    { value: 'ewallet', label: 'eWallet', description: 'Pay with bank eWallet' }
  ];

  // Guest users must pay online, authenticated users can pay cash
  get availablePaymentMethods() {
    const isAuthenticated = this.authService.isAuthenticated();
    if (isAuthenticated) {
      return this.PAYMENT_METHODS;
    }
    // Guest users can only pay online (credit card or eWallet)
    return this.PAYMENT_METHODS.filter(m => m.value !== 'cash');
  }

  cartId = '';

  ngOnInit(): void {
    this.route.params.subscribe(params => {
      this.cartId = params['cartId'];
      this.loadCheckoutSummary();
    });
  }

  loadCheckoutSummary(): void {
    this.loading.set(true);
    this.cartService.getCheckoutSummary(this.cartId).subscribe({
      next: (summary) => {
        this.checkoutSummary.set(summary);
        this.orderType.set(summary.cart.orderType as 'delivery' | 'pickup');
        this.deliveryInstructions.set(summary.deliveryInstructions || '');
        
        // Select default address if available
        const defaultAddr = summary.savedAddresses.find(a => a.isDefault);
        if (defaultAddr) {
          this.selectedAddressId.set(defaultAddr.id);
        } else if (summary.savedAddresses.length > 0) {
          this.selectedAddressId.set(summary.savedAddresses[0].id);
        } else {
          this.useNewAddress.set(true);
        }
        
        this.loading.set(false);
      },
      error: (err) => {
        const errorMsg = err.error?.error || err.error?.message || 'Failed to load checkout summary';
        const statusCode = err.status;
        
        // Handle converted cart - already checked out
        if (statusCode === 410 || err.error?.code === 'CART_CONVERTED') {
          this.error.set('This cart has already been checked out. Redirecting to your orders...');
          setTimeout(() => {
            this.router.navigate(['/dashboard/user/orders']);
          }, 2000);
        } else {
          this.error.set(errorMsg);
        }
        this.loading.set(false);
        console.error('Checkout error:', err);
      }
    });
  }

  selectAddress(addressId: string): void {
    this.selectedAddressId.set(addressId);
    this.useNewAddress.set(false);
    this.calculateDeliveryFeeForAddress(addressId);
  }

  toggleNewAddress(): void {
    this.useNewAddress.set(true);
    this.selectedAddressId.set(null);
    this.deliveryFeeInfo.set(null);
  }

  updateNewAddress(field: string, value: string): void {
    this.newAddress.update(addr => ({ ...addr, [field]: value }));
    
    // Recalculate delivery fee when address changes (debounced)
    if (field === 'addressLine1' || field === 'city') {
      setTimeout(() => {
        const addr = this.newAddress();
        if (addr.addressLine1 && addr.city) {
          this.calculateDeliveryFeeForNewAddress();
        }
      }, 500);
    }
  }

  calculateDeliveryFeeForAddress(addressId: string): void {
    const summary = this.checkoutSummary();
    if (!summary || this.orderType() !== 'delivery') return;

    const address = summary.savedAddresses.find(a => a.id === addressId);
    if (!address) return;

    this.calculatingDelivery.set(true);
    this.http.post<DeliveryFeeResponse>(`${environment.apiUrl}/checkout/${this.cartId}/calculate-delivery`, {
      deliveryAddress: {
        addressLine1: address.addressLine1,
        city: address.city,
        country: address.country || 'South Africa'
      }
    }).subscribe({
      next: (response) => {
        this.deliveryFeeInfo.set({
          fee: response.deliveryFee,
          distance: response.distanceKm,
          duration: response.duration
        });
        this.calculatingDelivery.set(false);
        this.refreshCheckoutSummary(addressId);
      },
      error: (err) => {
        console.error('Error calculating delivery fee:', err);
        this.calculatingDelivery.set(false);
      }
    });
  }

  calculateDeliveryFeeForNewAddress(): void {
    const addr = this.newAddress();
    if (!addr.addressLine1 || !addr.city || this.orderType() !== 'delivery') return;

    this.calculatingDelivery.set(true);
    this.http.post<DeliveryFeeResponse>(`${environment.apiUrl}/checkout/${this.cartId}/calculate-delivery`, {
      deliveryAddress: {
        addressLine1: addr.addressLine1,
        city: addr.city,
        country: addr.country || 'South Africa'
      }
    }).subscribe({
      next: (response) => {
        this.deliveryFeeInfo.set({
          fee: response.deliveryFee,
          distance: response.distanceKm,
          duration: response.duration
        });
        this.calculatingDelivery.set(false);
      },
      error: (err) => {
        console.error('Error calculating delivery fee:', err);
        this.calculatingDelivery.set(false);
      }
    });
  }

  refreshCheckoutSummary(addressId?: string): void {
    const params = addressId ? `?addressId=${addressId}` : '';
    this.http.get<CheckoutSummary>(`${environment.apiUrl}/checkout/${this.cartId}/summary${params}`).subscribe({
      next: (summary) => {
        this.checkoutSummary.set(summary);
      },
      error: (err) => {
        console.error('Error refreshing checkout summary:', err);
      }
    });
  }

  changeOrderType(type: 'delivery' | 'pickup'): void {
    this.orderType.set(type);
    this.cartService.updateOrderType(this.cartId, type).subscribe();
  }

  placeOrder(): void {
    const summary = this.checkoutSummary();
    if (!summary) return;

    // Validate guest information
    if (!this.guestFirstName() || !this.guestLastName() || !this.guestEmail() || !this.guestPhone()) {
      this.error.set('Please provide your first name, surname, email, and phone number');
      return;
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(this.guestEmail())) {
      this.error.set('Please enter a valid email address');
      return;
    }

    // Validate for delivery orders
    if (this.orderType() === 'delivery') {
      if (!this.selectedAddressId() && !this.useNewAddress()) {
        this.error.set('Please select or enter a delivery address');
        return;
      }
      
      if (this.useNewAddress()) {
        const addr = this.newAddress();
        if (!addr.addressLine1 || !addr.city) {
          this.error.set('Please enter a complete address');
          return;
        }
      }
    }

    this.submitting.set(true);
    this.error.set(null);

    // Build checkout request
    const request: CheckoutRequest = {
      deliveryInstructions: this.deliveryInstructions(),
      paymentMethod: this.paymentMethod(),
      saveAddress: this.saveAddress(),
      marketingConsent: this.marketingConsent(),
      guestInfo: {
        name: `${this.guestFirstName()} ${this.guestLastName()}`.trim(),
        email: this.guestEmail(),
        phone: this.guestPhone()
      }
    };

    if (this.orderType() === 'delivery') {
      if (this.useNewAddress()) {
        request.deliveryAddress = {
          addressLine1: this.newAddress().addressLine1 || '',
          addressLine2: this.newAddress().addressLine2,
          city: this.newAddress().city || 'Johannesburg',
          country: this.newAddress().country || 'South Africa',
          recipientName: this.newAddress().recipientName || `${this.guestFirstName()} ${this.guestLastName()}`.trim(),
          phone: this.newAddress().phone || this.guestPhone()
        };
        request.addressLabel = this.newAddress().label;
      } else {
        const selectedAddr = summary.savedAddresses.find(a => a.id === this.selectedAddressId());
        if (selectedAddr) {
          request.deliveryAddress = {
            addressLine1: selectedAddr.addressLine1,
            addressLine2: selectedAddr.addressLine2,
            city: selectedAddr.city,
            country: selectedAddr.country,
            recipientName: selectedAddr.recipientName || `${this.guestFirstName()} ${this.guestLastName()}`.trim(),
            phone: selectedAddr.phone || this.guestPhone()
          };
        }
      }
    }

    this.cartService.checkout(this.cartId, request).subscribe({
      next: (response) => {
        this.submitting.set(false);
        console.log('Checkout response:', response);

        // Handle response - check if order exists
        if (response && response.order && response.order.id) {
          // If payment URL is provided, redirect to payment gateway (Zapper)
          if (response.paymentUrl) {
            window.location.href = response.paymentUrl;
            return;
          }

          // For cash payment or no payment required, go directly to confirmation
          this.router.navigate(['/order-confirmation', response.order.id], {
            queryParams: { orderNumber: response.order.orderNumber }
          });
        } else if (response && response.error) {
          // Handle error response
          this.error.set(response.error);
          // Scroll to top to show error
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
          // Unknown response format
          console.error('Unexpected response format:', response);
          this.error.set('Order placed but confirmation unavailable. Please check your orders.');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      },
      error: (err) => {
        this.submitting.set(false);
        console.error('Checkout error:', err);
        
        // Extract detailed error message
        let errorMessage = 'Failed to place order';
        if (err.error?.error) {
          errorMessage = err.error.error;
        } else if (err.message) {
          errorMessage = err.message;
        }
        
        this.error.set(errorMessage);
        // Scroll to top to show error
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  }

  formatPrice(amount: number): string {
    return this.currencyService.formatAmount(amount);
  }

  getTotalWithDelivery(): number {
    const summary = this.checkoutSummary();
    if (!summary) return 0;
    
    const deliveryFee = this.deliveryFeeInfo()?.fee ?? summary.pricing.deliveryFee;
    return summary.pricing.subtotal + summary.pricing.taxAmount + deliveryFee - summary.pricing.discountAmount;
  }

  goBack(): void {
    this.router.navigate(['/restaurants']);
  }
}
