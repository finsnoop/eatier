import { BrandLogoComponent } from '../../shared/brand-logo.component';
import { Component, OnDestroy, OnInit, computed, effect, inject, signal } from '@angular/core';
import { Notification, NotificationService } from '../services/notification.service';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { SearchResult, SearchService } from '../services/search.service';
import { Subject, debounceTime, distinctUntilChanged } from 'rxjs';

import { AuthService } from '../services/auth.service';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { UserRole } from '../../shared/models/user.model';

@Component({
  selector: 'app-navbar',
  standalone: true,
  imports: [BrandLogoComponent, CommonModule, RouterLink, RouterLinkActive, FormsModule],
  templateUrl: './navbar.component.html',
  styleUrls: ['./navbar.component.scss']
})
export class NavbarComponent implements OnInit, OnDestroy {
  private authService = inject(AuthService);
  private router = inject(Router);
  private notificationService = inject(NotificationService);
  private searchService = inject(SearchService);

  user = this.authService.currentUser;
  isAuthenticated = computed(() => !!this.user());

  showUserMenu = signal(false);
  showGuestMenu = signal(false);
  showNotifications = signal(false);
  showSearchModal = signal(false);
  showSearchResults = signal(false);
  showMobileMenu = signal(false);
  isScrolled = signal(false);

  // Auth Modal state (for guest users)
  showAuthModal = signal(false);
  authModalMode = signal<'login' | 'register'>('login');
  authEmail = signal('');
  authPassword = signal('');
  authFirstName = signal('');
  authLastName = signal('');
  authConfirmPassword = signal('');
  authError = signal('');
  authLoading = signal(false);

  // Notification state
  notifications = this.notificationService.notifications;
  unreadCount = this.notificationService.unreadCount;

  // Search state
  searchQuery = signal('');
  searchResults = this.searchService.searchResults;
  isSearching = this.searchService.isSearching;
  hasResults = this.searchService.hasResults;
  private searchSubject = new Subject<string>();

  ngOnInit(): void {
    console.log('🚀 Navbar initialized');
    console.log('👤 Is authenticated:', this.isAuthenticated());
    console.log('👥 Current user:', this.user());

    // Load notifications if user is authenticated
    if (this.isAuthenticated()) {
      console.log('📥 Loading notifications for authenticated user');
      this.notificationService.loadNotifications();
    }

    // Setup search debouncing
    this.searchSubject.pipe(
      debounceTime(300),
      distinctUntilChanged()
    ).subscribe(query => {
      if (query.trim().length >= 2) {
        this.searchService.search(query).subscribe();
      } else {
        this.searchService.clearSearch();
      }
    });

    // Listen for scroll events
    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', this.handleScroll.bind(this));
    }

    // Listen for clicks outside to close dropdowns
    if (typeof document !== 'undefined') {
      document.addEventListener('click', this.handleClickOutside.bind(this));
    }
  }

  ngOnDestroy(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('scroll', this.handleScroll.bind(this));
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', this.handleClickOutside.bind(this));
    }
    this.searchSubject.complete();
  }

  private handleScroll(): void {
    this.isScrolled.set(window.scrollY > 50);
  }

  private handleClickOutside(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.user-menu-container') && !target.closest('.guest-menu-container') && !target.closest('.profile-menu-container')) {
      this.showUserMenu.set(false);
      this.showGuestMenu.set(false);
    }
    if (!target.closest('.notifications-container')) {
      this.showNotifications.set(false);
    }
    if (!target.closest('.search-icon-container') && !target.closest('.search-modal')) {
      this.showSearchModal.set(false);
      this.showSearchResults.set(false);
    }
    // Close auth modal when clicking on backdrop (not the modal content)
    if (target.classList.contains('auth-modal-backdrop')) {
      this.closeAuthModal();
    }
  }

  // Profile button click handler
  onProfileClick(event: Event): void {
    event.stopPropagation();
    console.log('🔵 Profile button clicked!');
    console.log('🔵 isAuthenticated:', this.isAuthenticated());

    if (this.isAuthenticated()) {
      console.log('🔵 User is authenticated - toggling user menu');
      this.toggleUserMenu(event);
    } else {
      console.log('🔵 User is NOT authenticated - opening auth modal');
      this.toggleGuestMenu(event);
    }
  }

  // Menu toggles
  toggleUserMenu(event: Event): void {
    event.stopPropagation();
    this.showUserMenu.update(v => !v);
    this.showGuestMenu.set(false);
    this.showNotifications.set(false);
  }

  toggleGuestMenu(event: Event): void {
    event.stopPropagation();
    console.log('toggleGuestMenu called - opening auth modal');
    // Open centered auth modal instead of dropdown
    this.openAuthModal('login');
  }

  // Auth Modal methods
  openAuthModal(mode: 'login' | 'register'): void {
    console.log('openAuthModal called with mode:', mode);
    this.authModalMode.set(mode);
    this.showAuthModal.set(true);
    console.log('showAuthModal is now:', this.showAuthModal());
    this.authError.set('');
    this.closeMenus();
    // Focus email input after modal opens
    setTimeout(() => {
      const emailInput = document.querySelector('.auth-modal-input') as HTMLInputElement;
      if (emailInput) emailInput.focus();
    }, 100);
  }

  closeAuthModal(): void {
    this.showAuthModal.set(false);
    this.resetAuthForm();
  }

  switchAuthMode(): void {
    const newMode = this.authModalMode() === 'login' ? 'register' : 'login';
    this.authModalMode.set(newMode);
    this.authError.set('');
  }

  resetAuthForm(): void {
    this.authEmail.set('');
    this.authPassword.set('');
    this.authFirstName.set('');
    this.authLastName.set('');
    this.authConfirmPassword.set('');
    this.authError.set('');
    this.authLoading.set(false);
  }

  onAuthSubmit(): void {
    this.authError.set('');
    this.authLoading.set(true);

    if (this.authModalMode() === 'login') {
      this.authService.login({ email: this.authEmail(), password: this.authPassword() }).subscribe({
        next: () => {
          this.closeAuthModal();
          this.router.navigate([this.getDashboardRoute()]);
        },
        error: (err) => {
          this.authError.set(err.message || err.error?.message || 'Invalid email or password');
          this.authLoading.set(false);
        }
      });
    } else {
      // Register
      if (this.authPassword() !== this.authConfirmPassword()) {
        this.authError.set('Passwords do not match');
        this.authLoading.set(false);
        return;
      }
      this.authService.register({
        email: this.authEmail(),
        password: this.authPassword(),
        firstName: this.authFirstName(),
        lastName: this.authLastName(),
        role: UserRole.NORMAL_USER
      }).subscribe({
        next: () => {
          this.closeAuthModal();
          this.router.navigate(['/dashboard/user']);
        },
        error: (err) => {
          this.authError.set(err.error?.message || 'Registration failed. Please try again.');
          this.authLoading.set(false);
        }
      });
    }
  }

  toggleNotifications(event: Event): void {
    console.log('🔔 Notification icon clicked!');
    console.log('Event:', event);
    console.log('Current showNotifications value:', this.showNotifications());
    console.log('Is authenticated:', this.isAuthenticated());
    console.log('Notifications count:', this.notifications().length);
    console.log('Unread count:', this.unreadCount());
    event.stopPropagation();
    this.showNotifications.update(v => {
      console.log('Updating showNotifications from', v, 'to', !v);
      return !v;
    });
    console.log('New showNotifications value:', this.showNotifications());
    this.showUserMenu.set(false);
    this.showGuestMenu.set(false);
    this.showSearchModal.set(false);
  }

  toggleSearchModal(event: Event): void {
    console.log('🔍 Search icon clicked!');
    console.log('Event:', event);
    console.log('Current showSearchModal value:', this.showSearchModal());
    event.stopPropagation();
    this.showSearchModal.update(v => {
      console.log('Updating showSearchModal from', v, 'to', !v);
      return !v;
    });
    console.log('New showSearchModal value:', this.showSearchModal());
    this.showUserMenu.set(false);
    this.showGuestMenu.set(false);
    this.showNotifications.set(false);
    if (this.showSearchModal()) {
      console.log('Search modal is now open, focusing input...');
      // Focus the search input when modal opens
      setTimeout(() => {
        const searchInput = document.querySelector('.search-modal-input') as HTMLInputElement;
        console.log('Search input element:', searchInput);
        if (searchInput) {
          searchInput.focus();
        }
      }, 100);
    } else {
      console.log('Search modal is now closed');
    }
  }

  toggleMobileMenu(): void {
    this.showMobileMenu.update(v => !v);
  }

  closeMenus(): void {
    this.showUserMenu.set(false);
    this.showGuestMenu.set(false);
    this.showNotifications.set(false);
    this.showSearchModal.set(false);
    this.showMobileMenu.set(false);
  }

  // Search methods
  onSearchInput(event: Event): void {
    const { value } = event.target as HTMLInputElement;
    this.searchQuery.set(value);
    this.searchSubject.next(value);
    this.showSearchResults.set(true);
  }

  onSearchFocus(): void {
    if (this.searchQuery().trim().length >= 2) {
      this.showSearchResults.set(true);
    }
  }

  clearSearch(): void {
    this.searchQuery.set('');
    this.searchService.clearSearch();
    this.showSearchResults.set(false);
  }

  searchSuggestion(term: string): void {
    this.searchQuery.set(term);
    this.searchSubject.next(term);
    this.showSearchResults.set(true);
  }

  navigateToResult(result: SearchResult): void {
    this.router.navigate([result.link]);
    this.clearSearch();
    this.showSearchModal.set(false);
  }

  // Notification methods
  markAsRead(notification: Notification, event: Event): void {
    event.stopPropagation();
    this.notificationService.markAsRead(notification.id).subscribe();
  }

  markAllAsRead(): void {
    this.notificationService.markAllAsRead();
  }

  deleteNotification(notificationId: string, event: Event): void {
    event.stopPropagation();
    this.notificationService.deleteNotification(notificationId).subscribe();
  }

  navigateToNotification(notification: Notification): void {
    if (notification.actionUrl) {
      this.router.navigate([notification.actionUrl]);
      this.markAsRead(notification, new Event('click'));
      this.showNotifications.set(false);
    }
  }

  getTimeAgo(timestamp: Date): string {
    return this.notificationService.getTimeAgo(timestamp);
  }

  // Navigation methods
  getDashboardRoute(): string {
    const currentUser = this.user();
    if (!currentUser) return '/login';

    switch (currentUser.role) {
      case 'itiyum_admin':
        return '/admin/overview';
      case 'business_owner':
        return '/business-owner/overview';
      case 'food_enthusiast':
      case 'specialist':
      case 'normal_user':
        return '/dashboard/user';
      default:
        return '/dashboard';
    }
  }

  getUserRoleLabel(): string {
    const currentUser = this.user();
    if (!currentUser) return '';

    const roleLabels: Record<string, string> = {
      'itiyum_admin': 'Admin',
      'business_owner': 'Business Owner',
      'food_enthusiast': 'Food Enthusiast',
      'specialist': 'Specialist',
      'normal_user': 'Member'
    };

    // Normalize role to lowercase for lookup (handles both 'normal_user' and 'NORMAL_USER')
    const normalizedRole = currentUser.role?.toLowerCase?.() || '';
    return roleLabels[normalizedRole] || 'Member';
  }

  logout(): void {
    this.authService.logout();
    this.closeMenus();
    this.router.navigate(['/']);
  }
}
