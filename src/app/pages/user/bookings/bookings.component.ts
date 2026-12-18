import { RequestIssueComponent, RequestIssue, requestIssue } from '../../../shared/request-issue';
import { Component, OnInit, OnDestroy, inject, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { Subject, of } from 'rxjs';
import { takeUntil, catchError, finalize } from 'rxjs/operators';
import { LucideAngularModule, Calendar, Clock, Users, X, Search } from 'lucide-angular';
import { AuthService } from '../../../core/services/auth.service';
import { environment } from '../../../../environments/environment';

interface Booking {
  id: string;
  business_id?: string;
  business_name: string;
  business_phone?: string;
  business_email?: string;
  booking_date: string;
  booking_time: string;
  party_size: number;
  status: 'pending' | 'confirmed' | 'cancelled' | 'completed' | 'no_show';
  special_requests?: string;
  contact_name: string;
  contact_phone: string;
  contact_email: string;
  table_preferences?: string;
  occasion?: string;
  booking_tier: string;
  tier_price: number;
  booking_reference: string;
  total_amount: number;
  created_at: string;
  confirmed_at?: string;
  cancelled_at?: string;
  cancellation_reason?: string;
  booking_type?: 'restaurant' | 'specialist';
  // Specialist-specific fields
  event_type?: string;
  event_city?: string;
  event_address?: string;
  has_testimonial?: boolean;
}

@Component({
  selector: 'app-bookings',
  standalone: true,
  imports: [RequestIssueComponent, CommonModule, RouterModule, FormsModule, LucideAngularModule],
  templateUrl: './bookings.component.html',
  styleUrls: ['./bookings.component.scss']
})
export class BookingsComponent implements OnInit, OnDestroy {
  readonly loadIssue = signal<RequestIssue | null>(null);
  private http = inject(HttpClient);
  private authService = inject(AuthService);
  private destroy$ = new Subject<void>();

  currentUser = this.authService.currentUser;

  readonly Calendar = Calendar;
  readonly Clock = Clock;
  readonly Users = Users;
  readonly X = X;
  readonly Search = Search;

  // State
  bookings = signal<Booking[]>([]);
  loading = signal(false);
  error = signal<string | null>(null);
  activeTab = signal<'upcoming' | 'past' | 'cancelled'>('upcoming');

  // Pagination state
  currentPage = signal(1);
  itemsPerPage = signal(5);

  // Modal state
  showCancelModal = signal(false);
  selectedBooking = signal<Booking | null>(null);
  cancellationReason = signal('');
  cancelling = signal(false);

  // Computed - filtered bookings (all items)
  upcomingBookings = computed(() => {
    const today = new Date().toISOString().split('T')[0];
    return this.bookings().filter(b =>
      b.booking_date >= today &&
      (b.status === 'pending' || b.status === 'confirmed')
    ).sort((a, b) => a.booking_date.localeCompare(b.booking_date));
  });

  pastBookings = computed(() => {
    const today = new Date().toISOString().split('T')[0];
    return this.bookings().filter(b =>
      b.booking_date < today || b.status === 'completed'
    ).sort((a, b) => b.booking_date.localeCompare(a.booking_date));
  });

  cancelledBookings = computed(() => {
    return this.bookings().filter(b =>
      b.status === 'cancelled' || b.status === 'no_show'
    ).sort((a, b) => b.booking_date.localeCompare(a.booking_date));
  });

  // All bookings for current tab (before pagination)
  allCurrentBookings = computed(() => {
    switch (this.activeTab()) {
      case 'upcoming': return this.upcomingBookings();
      case 'past': return this.pastBookings();
      case 'cancelled': return this.cancelledBookings();
      default: return [];
    }
  });

  // Pagination computed values
  totalItems = computed(() => this.allCurrentBookings().length);
  totalPages = computed(() => Math.ceil(this.totalItems() / this.itemsPerPage()));

  // Paginated bookings for display
  currentBookings = computed(() => {
    const all = this.allCurrentBookings();
    const start = (this.currentPage() - 1) * this.itemsPerPage();
    const end = start + this.itemsPerPage();
    return all.slice(start, end);
  });

  // Page numbers for pagination UI
  pageNumbers = computed(() => {
    const total = this.totalPages();
    const current = this.currentPage();
    const pages: (number | string)[] = [];

    if (total <= 7) {
      // Show all pages if 7 or fewer
      for (let i = 1; i <= total; i++) {
        pages.push(i);
      }
    } else {
      // Always show first page
      pages.push(1);

      if (current > 3) {
        pages.push('...');
      }

      // Show pages around current
      const start = Math.max(2, current - 1);
      const end = Math.min(total - 1, current + 1);

      for (let i = start; i <= end; i++) {
        pages.push(i);
      }

      if (current < total - 2) {
        pages.push('...');
      }

      // Always show last page
      pages.push(total);
    }

    return pages;
  });

  ngOnInit(): void {
    this.loadBookings();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadBookings(): void {
    this.loadIssue.set(null);
    // Get user ID from AuthService (currentUser signal)
    const userId = this.currentUser()?.id;

    if (!userId) {
      console.warn('No authenticated user found, cannot load bookings');
      this.error.set('Please log in to view your bookings');
      this.loading.set(false);
      return;
    }

    console.log('📋 Loading bookings for user:', userId);
    this.loading.set(true);
    this.error.set(null);

    this.http.get<any>(`${environment.apiUrl}/bookings/user/${userId}`)
      .pipe(
        takeUntil(this.destroy$),
        catchError(err => {
          console.error('Error loading bookings:', err);
          this.loadIssue.set(requestIssue(err, 'bookings'));
          return of({ bookings: [] });
        }),
        finalize(() => this.loading.set(false))
      )
      .subscribe(response => {
        console.log('📋 Loaded bookings:', response.bookings?.length || 0);
        this.bookings.set(response.bookings || []);
      });
  }

  setActiveTab(tab: 'upcoming' | 'past' | 'cancelled'): void {
    this.activeTab.set(tab);
    this.currentPage.set(1); // Reset to first page when switching tabs
  }

  // Pagination methods
  goToPage(page: number | string): void {
    if (typeof page === 'number' && page >= 1 && page <= this.totalPages()) {
      this.currentPage.set(page);
    }
  }

  nextPage(): void {
    if (this.currentPage() < this.totalPages()) {
      this.currentPage.set(this.currentPage() + 1);
    }
  }

  previousPage(): void {
    if (this.currentPage() > 1) {
      this.currentPage.set(this.currentPage() - 1);
    }
  }

  setItemsPerPage(count: number): void {
    this.itemsPerPage.set(count);
    this.currentPage.set(1); // Reset to first page when changing items per page
  }

  openCancelModal(booking: Booking): void {
    this.selectedBooking.set(booking);
    this.cancellationReason.set('');
    this.showCancelModal.set(true);
  }

  closeCancelModal(): void {
    this.showCancelModal.set(false);
    this.selectedBooking.set(null);
    this.cancellationReason.set('');
  }

  confirmCancellation(): void {
    const booking = this.selectedBooking();
    if (!booking) return;

    this.cancelling.set(true);

    this.http.patch<any>(`${environment.apiUrl}/bookings/${booking.id}/status`, {
      status: 'cancelled',
      cancellationReason: this.cancellationReason()
    })
      .pipe(
        takeUntil(this.destroy$),
        catchError(err => {
          console.error('Error cancelling booking:', err);
          this.error.set('Failed to cancel booking');
          return of(null);
        }),
        finalize(() => this.cancelling.set(false))
      )
      .subscribe(response => {
        if (response) {
          this.loadBookings();
          this.closeCancelModal();
        }
      });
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
      pending: 'Pending',
      confirmed: 'Confirmed',
      completed: 'Completed',
      cancelled: 'Cancelled',
      no_show: 'No Show'
    };
    return labels[status] || status;
  }

  formatDate(dateStr: string): string {
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  }

  formatTime(timeStr: string): string {
    const [hours, minutes] = timeStr.split(':');
    const hour = parseInt(hours);
    const ampm = hour >= 12 ? 'PM' : 'AM';
    const hour12 = hour % 12 || 12;
    return `${hour12}:${minutes} ${ampm}`;
  }

  getTierLabel(tier: string): string {
    const labels: Record<string, string> = {
      basic: 'Basic',
      standard: 'Standard',
      premium: 'Premium',
      priority: 'Priority',
      specialist: 'Specialist'
    };
    return labels[tier] || tier;
  }

  getBookingTypeLabel(booking: Booking): string {
    if (booking.booking_type === 'specialist') return 'Specialist';
    return 'Restaurant';
  }

  getBookingTypeClass(booking: Booking): string {
    if (booking.booking_type === 'specialist') return 'type-specialist';
    return 'type-restaurant';
  }

  canCancel(booking: Booking): boolean {
    if (booking.status !== 'pending' && booking.status !== 'confirmed') {
      return false;
    }
    const bookingDate = new Date(booking.booking_date);
    const now = new Date();
    const hoursUntilBooking = (bookingDate.getTime() - now.getTime()) / (1000 * 60 * 60);
    return hoursUntilBooking > 24;
  }
}
