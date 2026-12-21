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
  estimated?: boolean;
  free?: boolean;
  etaMinutes?: number;
  // The restaurant's delivery charge and Itiyum's service fee, shown as one delivery fee
  pricingBreakdown: { restaurantDelivery: number; serviceFee: number };
}

interface PayOption { value: string; label: string; description: string; }

const METHOD_TEXT: Record<string, { label: string; description: string }> = {
  paystack: { label: 'Card, Apple Pay or instant EFT', description: 'Pay now. The money goes straight to the restaurant.' },
  zapper: { label: 'Zapper', description: 'Scan and pay now with the Zapper app.' },
  cash: { label: 'Cash', description: 'Pay the restaurant when your order arrives or when you collect it.' }
};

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
  paymentMethod = signal('cash');
  saveAddress = signal(false);
  marketingConsent = signal(false);
  deliveryFeeInfo = signal<{ fee: number; distance: number; duration: string; restaurant?: number; service?: number; free?: boolean; estimated?: boolean } | null>(null);
  // Out of range or below the restaurant's delivery minimum
  deliveryError = signal<string | null>(null);
  // How diners can pay at this restaurant (its own payment accounts, else cash)
  payOptions = signal<PayOption[]>([{ value: 'cash', ...METHOD_TEXT['cash'] }]);

  // Guest information
  guestFirstName = signal('');
  guestLastName = signal('');
  guestEmail = signal('');
  guestPhone = signal('');

  // Order type
  orderType = signal<'delivery' | 'pickup'>('delivery');

  // Signed-in diners and guests get the same choices: whatever this restaurant accepts.
  get availablePaymentMethods(): PayOption[] { return this.payOptions(); }

  private loadPaymentMethods(businessId: string): void {
    if (!businessId) return;
    this.http.get<{ methods: { id: string; label: string; online: boolean }[] }>(`${environment.apiUrl}/payments/methods/${businessId}`).subscribe({
      next: (r) => {
        const opts = (r.methods || []).map((m) => ({ value: m.id, ...(METHOD_TEXT[m.id] || { label: m.label, description: '' }) }));
        if (!opts.length) return;
        this.payOptions.set(opts);
        // Default to paying online when the restaurant takes it
        const online = r.methods.find((m) => m.online);
        this.paymentMethod.set(online ? online.id : opts[0].value);
      },
      error: () => { /* cash stays available */ }
    });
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
        this.loadPaymentMethods(summary.cart.businessId);
        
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
    this.deliveryError.set(null);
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
        this.deliveryError.set(null);
        this.deliveryFeeInfo.set({
          fee: response.deliveryFee,
          distance: response.distanceKm,
          duration: response.duration,
          restaurant: response.pricingBreakdown?.restaurantDelivery,
          service: response.pricingBreakdown?.serviceFee,
          free: response.free,
          estimated: response.estimated
        });
        this.calculatingDelivery.set(false);
        this.refreshCheckoutSummary(addressId);
      },
      error: (err) => {
        this.calculatingDelivery.set(false);
        this.deliveryFeeInfo.set(null);
        this.deliveryError.set(err.status === 400 && err.error?.code ? err.error.error : null);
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
        this.deliveryError.set(null);
        this.deliveryFeeInfo.set({
          fee: response.deliveryFee,
          distance: response.distanceKm,
          duration: response.duration,
          restaurant: response.pricingBreakdown?.restaurantDelivery,
          service: response.pricingBreakdown?.serviceFee,
          free: response.free,
          estimated: response.estimated
        });
        this.calculatingDelivery.set(false);
      },
      error: (err) => {
        this.calculatingDelivery.set(false);
        this.deliveryFeeInfo.set(null);
        this.deliveryError.set(err.status === 400 && err.error?.code ? err.error.error : null);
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

    if (this.orderType() === 'delivery' && this.deliveryError()) {
      this.error.set(this.deliveryError());
      return;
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
          // Keep the delivery tracking link for the confirmation page (guests have no order history)
          const track = response.order.trackingToken;
          if (track) { try { sessionStorage.setItem(`itiyum_track_${response.order.id}`, track); } catch { /* storage off */ } }
          try { sessionStorage.setItem(`itiyum_order_number_${response.order.id}`, response.order.orderNumber || ''); } catch { /* storage off */ }

          // Online payment: the gateway brings the diner back to the confirmation page
          if (response.paymentUrl) {
            window.location.href = response.paymentUrl;
            return;
          }

          // Cash: straight to the confirmation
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
