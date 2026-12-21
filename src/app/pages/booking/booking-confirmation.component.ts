import { BrandLogoComponent } from '../../shared/brand-logo.component';
import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';

interface Booking {
  id: string;
  booking_reference: string;
  business_name: string;
  business_phone?: string;
  business_email?: string;
  business_address?: string;
  booking_date: string;
  booking_time: string;
  party_size: number;
  status: string;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  occasion?: string;
  special_requests?: string;
  booking_tier: string;
  created_at: string;
}

@Component({
  selector: 'app-booking-confirmation',
  standalone: true,
  imports: [BrandLogoComponent, CommonModule, RouterModule],
  templateUrl: './booking-confirmation.component.html',
  styleUrls: ['./booking-confirmation.component.scss']
})
export class BookingConfirmationComponent implements OnInit {
  private route = inject(ActivatedRoute);
  private http = inject(HttpClient);

  booking = signal<Booking | null>(null);
  // Public deposit view: also works for guests who are not signed in
  deposit = signal<any>(null);
  paying = signal(false);
  payError = signal<string | null>(null);
  returned = signal<string | null>(null);
  private reference = '';
  private polls = 0;
  loading = signal(true);
  error = signal<string | null>(null);
  currentYear = new Date().getFullYear();

  ngOnInit(): void {
    const reference = this.route.snapshot.paramMap.get('reference');
    this.returned.set(this.route.snapshot.queryParamMap.get('status'));
    if (reference) {
      this.reference = reference;
      this.loadDeposit();
      this.loadBooking(reference);
    } else {
      this.error.set('No booking reference provided');
      this.loading.set(false);
    }
  }

  loadBooking(reference: string): void {
    this.http.get<any>(`${environment.apiUrl}/bookings/reference/${reference}`)
      .subscribe({
        next: (response) => {
          this.booking.set(response.booking);
          this.loading.set(false);
        },
        error: () => {
          // Guests are not signed in: the deposit view below still shows what matters
          if (!this.deposit()) this.error.set('Sign in to see this booking, or check the reference in your email.');
          this.loading.set(false);
        }
      });
  }

  loadDeposit(): void {
    this.http.get<any>(`${environment.apiUrl}/bookings/reference/${encodeURIComponent(this.reference)}/deposit`).subscribe({
      next: (r) => {
        this.deposit.set(r.booking);
        if (this.error() && r.booking) this.error.set(null);
        // Back from the payment page: the confirmation arrives a few seconds later
        if (this.returned() === 'success' && r.booking.deposit_status === 'required' && this.polls++ < 10) setTimeout(() => this.loadDeposit(), 3000);
      },
      error: () => {}
    });
  }

  payDeposit(): void {
    this.paying.set(true);
    this.payError.set(null);
    this.http.post<any>(`${environment.apiUrl}/bookings/reference/${encodeURIComponent(this.reference)}/deposit`, {}).subscribe({
      next: (r) => { window.location.href = r.paymentUrl; },
      error: (e) => { this.paying.set(false); this.payError.set(e.error?.error || 'Card payment is not available right now.'); }
    });
  }

  depositLabel(s: string): string {
    return ({ required: 'Deposit not paid yet', paid: 'Deposit paid', refunded: 'Deposit refunded', forfeited: 'Deposit kept by the restaurant', waived: 'No deposit needed' } as any)[s] || s;
  }

  formatDate(dateStr: string): string {
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-ZA', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  }

  formatTime(timeStr: string): string {
    const [hours, minutes] = timeStr.split(':');
    const hour = parseInt(hours);
    const ampm = hour >= 12 ? 'PM' : 'AM';
    const hour12 = hour % 12 || 12;
    return `${hour12}:${minutes} ${ampm}`;
  }

  getStatusClass(status: string): string {
    const classes: Record<string, string> = {
      pending: 'status-pending',
      confirmed: 'status-confirmed',
      completed: 'status-completed',
      cancelled: 'status-cancelled',
      no_show: 'status-no-show'
    };
    return classes[status] || '';
  }

  getStatusLabel(status: string): string {
    const labels: Record<string, string> = {
      pending: 'Pending Confirmation',
      confirmed: 'Confirmed',
      completed: 'Completed',
      cancelled: 'Cancelled',
      no_show: 'No Show'
    };
    return labels[status] || status;
  }
}

