import { BrandLogoComponent } from '../shared/brand-logo.component';
import { Component, OnDestroy, computed, effect, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { LucideAngularModule, Search, ShoppingCart, Bell, User as UserIcon, Key, UserPlus, Hand, LayoutDashboard, Settings, LogOut, MessageSquare, HelpCircle, Lock, Megaphone } from 'lucide-angular';

import { AuthService } from './services/auth.service';
import { CartService } from './services/cart.service';
import { CommonModule } from '@angular/common';
import { FavoritesService } from '../services/favorites.service';
import { FooterAdComponent } from '../shared/components/ads/footer-ad/footer-ad.component';
import { FormsModule } from '@angular/forms';
import { HeaderAdComponent } from '../shared/components/ads/header-ad/header-ad.component';
import { LeftSidebarAdComponent } from '../shared/components/ads/left-sidebar-ad/left-sidebar-ad.component';
import { NotificationService } from './services/notification.service';
import { RightSidebarAdComponent } from '../shared/components/ads/right-sidebar-ad/right-sidebar-ad.component';
import { SearchService } from './services/search.service';
import { User } from '../shared/models/user.model';
import { CartDrawerComponent } from '../shared/components/cart-drawer/cart-drawer.component';

// Navigation item interface
interface NavItem {
  label: string;
  icon: string;
  route: string;
  exactMatch?: boolean;
}

@Component({
  selector: 'app-layout',
  standalone: true,
  templateUrl: './layout.component.html',
  styleUrl: './layout.component.scss',
  imports: [
    BrandLogoComponent,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    CommonModule,
    FormsModule,
    HeaderAdComponent,
    FooterAdComponent,
    LeftSidebarAdComponent,
    RightSidebarAdComponent,
    CartDrawerComponent,
    LucideAngularModule
  ]
})
export class LayoutComponent implements OnDestroy {
  readonly currentYear = new Date().getFullYear();
  // Lucide Icons
  readonly Search = Search;
  readonly ShoppingCart = ShoppingCart;
  readonly Bell = Bell;
  readonly UserIcon = UserIcon;
  readonly Key = Key;
  readonly UserPlus = UserPlus;
  readonly Hand = Hand;
  readonly LayoutDashboard = LayoutDashboard;
  readonly Settings = Settings;
  readonly LogOut = LogOut;
  readonly MessageSquare = MessageSquare;
  readonly HelpCircle = HelpCircle;
  readonly Lock = Lock;
  readonly Megaphone = Megaphone;

  // Inject services
  private router = inject(Router);
  protected authService = inject(AuthService);
  protected searchService = inject(SearchService);
  protected notificationService = inject(NotificationService);
  protected cartService = inject(CartService);
  private favoritesService = inject(FavoritesService);

  // State management for UI interactions
  showProfileMenu = signal(false);
  showSearchModal = signal(false);
  showNotifications = signal(false);
  showMobileMenu = signal(false);
  isScrolled = signal(false);

  // Pages that render the left/right sidebar ad slots.
  //
  // This is an explicit allowlist on purpose: anything not listed renders full
  // width with no sidebars, so auth, legal, transactional and utility pages can
  // never pick up ads by accident. The previous version was a denylist of the
  // marketing pages, which suppressed ads on exactly the high-traffic pages we
  // want to monetise while leaving them on /login and /legal/*.
  //
  // Detail pages inherit their parent entry (/restaurants/:id, /blog/:slug, ...).
  // /messages and /social are deliberately absent: the routes are public but the
  // pages are logged-in app surfaces, and they must stay ad free.
  //
  // Logged-in app pages (dashboards, accounts, admin) are unaffected by this list
  // because they are separate route groups that do not use this layout at all.
  private adSidebarPaths = [
    // Public discovery + marketing
    '/about', '/grow', '/pricing', '/help', '/faqs', '/careers', '/contact',
    '/accessibility', '/community', '/blog', '/restaurants', '/specialists',
    // Public profile + guest/buyer commerce
    '/profile', '/checkout', '/order-confirmation'
  ];
  currentUrl = signal(this.router.url);
  private readonly sidebarMedia = typeof window !== 'undefined' ? window.matchMedia('(min-width: 1201px)') : null;
  private readonly wideScreen = signal(this.sidebarMedia?.matches ?? false);
  private readonly resizeSidebars = (event: MediaQueryListEvent) => this.wideScreen.set(event.matches);

  hasSidebarAds = computed(() => {
    if (!this.wideScreen()) return false;
    const url = this.currentUrl().split('#')[0].split('?')[0];
    return this.adSidebarPaths.some(path => url === path || url.startsWith(path + '/'));
  });

  // Search state
  searchQuery = signal('');

  // Expose service signals to template
  searchResults = this.searchService.searchResults;
  isSearching = this.searchService.isSearching;
  hasResults = this.searchService.hasResults;

  // Notification state
  notifications = this.notificationService.notifications;
  unreadCount = this.notificationService.unreadCount;

  // Cart state
  cartItemCount = this.cartService.totalItemCount;
  hasCartItems = this.cartService.hasItems;

  // Computed values from AuthService
  isLoggedIn = computed(() => this.authService.isAuthenticated());
  currentUser = computed(() => this.authService.currentUser());

  // User display name
  userDisplayName = computed(() => {
    const user = this.currentUser();
    if (!user) return '';
    return `${user.firstName} ${user.lastName}`;
  });

  // User initials for avatar fallback
  userInitials = computed(() => {
    const user = this.currentUser();
    if (!user) return '?';
    return `${user.firstName.charAt(0)}${user.lastName.charAt(0)}`.toUpperCase();
  });

  // Navigation items based on login state and role
  navigationItems = computed<NavItem[]>(() => {
    const isAuthenticated = this.isLoggedIn();
    const user = this.currentUser();

    // Guest navigation (not logged in)
    if (!isAuthenticated || !user) {
      return [
        { label: 'About', icon: '', route: '/about' },
        { label: 'Grow', icon: '', route: '/grow' },
        { label: 'Restaurants', icon: '', route: '/restaurants' },
        { label: 'Specialists', icon: '', route: '/specialists' },
        { label: 'Pricing', icon: '', route: '/pricing' },
        { label: 'Blog', icon: '', route: '/blog' },
        { label: 'Community', icon: '', route: '/community' },
        { label: 'FAQs', icon: '', route: '/faqs' },
        { label: 'Help', icon: '', route: '/help' }
      ];
    }

    // Role-based navigation for authenticated users
    const role = user.role;

    switch (role) {
      case 'itiyum_admin':
        return [
          { label: 'Dashboard', icon: '', route: '/admin' },
          { label: 'Users', icon: '', route: '/admin/users' },
          { label: 'Businesses', icon: '', route: '/admin/businesses' },
          { label: 'Analytics', icon: '', route: '/admin/analytics' },
          { label: 'Reports', icon: '', route: '/admin/reports' },
          { label: 'Settings', icon: '', route: '/admin/settings' }
        ];

      case 'business_owner':
        return [
          { label: 'Dashboard', icon: '', route: '/dashboard/business' },
          { label: 'Restaurants', icon: '', route: '/restaurants' },
          { label: 'Bookings', icon: '', route: '/dashboard/business/bookings' },
          { label: 'Menu', icon: '', route: '/dashboard/business/menu' },
          { label: 'Reviews', icon: '', route: '/dashboard/business/reviews' },
          { label: 'Analytics', icon: '', route: '/dashboard/business/analytics' }
        ];

      case 'specialist':
        return [
          { label: 'Dashboard', icon: '', route: '/dashboard/specialist' },
          { label: 'Restaurants', icon: '', route: '/restaurants' },
          { label: 'My Bookings', icon: '', route: '/dashboard/specialist/bookings' },
          { label: 'Portfolio', icon: '', route: '/dashboard/specialist/portfolio' },
          { label: 'Community', icon: '', route: '/community' },
          { label: 'Wallet', icon: '', route: '/dashboard/specialist/wallet' }
        ];

      case 'food_enthusiast':
        return [
          { label: 'Dashboard', icon: '', route: '/dashboard/food-enthusiast' },
          { label: 'Restaurants', icon: '', route: '/restaurants' },
          { label: 'Specialists', icon: '', route: '/specialists' },
          { label: 'My Bookings', icon: '', route: '/dashboard/food-enthusiast/bookings' },
          { label: 'Community', icon: '', route: '/community' },
          { label: 'Favorites', icon: '', route: '/dashboard/food-enthusiast/favorites' }
        ];

      case 'normal_user':
      default:
        return [
          { label: 'Dashboard', icon: '', route: '/dashboard/user' },
          { label: 'Restaurants', icon: '', route: '/restaurants' },
          { label: 'Specialists', icon: '', route: '/specialists' },
          { label: 'My Bookings', icon: '', route: '/dashboard/user/bookings' },
          { label: 'Favorites', icon: '', route: '/dashboard/user/favorites' },
          { label: 'Wallet', icon: '', route: '/dashboard/user/wallet' }
        ];
    }
  });

  constructor() {
    this.sidebarMedia?.addEventListener('change', this.resizeSidebars);
    // Track current URL for full-width page detection
    this.router.events.subscribe(e => {
      if (e instanceof NavigationEnd) {
        this.currentUrl.set(e.urlAfterRedirects);
      }
    });

    // Scroll tracking for navbar glass transition
    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', this.handleScroll);
    }

    // Effect to update authentication state
    effect(() => {
      const isAuth = this.authService.isAuthenticated();
      if (!isAuth) {
        // Close all menus when user logs out
        this.closeAllMenus();
      } else {
        // Load notifications and favorites only when user is authenticated
        this.notificationService.loadNotifications();
        this.favoritesService.initializeFavorites();
      }
    });
  }

  ngOnDestroy(): void {
    this.sidebarMedia?.removeEventListener('change', this.resizeSidebars);
    if (typeof window !== 'undefined') {
      window.removeEventListener('scroll', this.handleScroll);
    }
  }

  private handleScroll = (): void => {
    this.isScrolled.set(window.scrollY > 30);
  };

  // Toggle methods for interactive elements
  toggleProfileMenu(): void {
    this.showProfileMenu.set(!this.showProfileMenu());
    // Close other menus
    this.showSearchModal.set(false);
    this.showNotifications.set(false);
  }

  toggleSearch(): void {
    this.showSearchModal.set(!this.showSearchModal());
    // Close other menus
    this.showProfileMenu.set(false);
    this.showNotifications.set(false);
  }

  toggleNotifications(): void {
    this.showNotifications.set(!this.showNotifications());
    // Close other menus
    this.showProfileMenu.set(false);
    this.showSearchModal.set(false);
    this.showMobileMenu.set(false);
  }

  toggleMobileMenu(): void {
    this.showMobileMenu.set(!this.showMobileMenu());
    // Close other menus
    this.showProfileMenu.set(false);
    this.showSearchModal.set(false);
    this.showNotifications.set(false);
  }

  toggleCart(): void {
    this.cartService.toggleCartDrawer();
    // Close other menus
    this.closeAllMenus();
  }

  // Close all menus when clicking outside
  closeAllMenus(): void {
    this.showProfileMenu.set(false);
    this.showSearchModal.set(false);
    this.showNotifications.set(false);
    this.showMobileMenu.set(false);
  }

  // Get dashboard route based on user role
  getDashboardRoute(): string {
    const user = this.currentUser();
    if (!user) return '/dashboard/user';

    switch (user.role) {
      case 'itiyum_admin':
        return '/admin';
      case 'business_owner':
        return '/dashboard/business';
      case 'specialist':
        return '/dashboard/specialist';
      case 'food_enthusiast':
        return '/dashboard/food-enthusiast';
      case 'normal_user':
      default:
        return '/dashboard/user';
    }
  }

  // Global "Advertise Now" entry point (visible on every page).
  // Guests are sent to log in (with a post-login intent to reach their ads
  // page); authenticated users go straight to their role's ads dashboard.
  onAdvertiseNow(): void {
    const user = this.currentUser();
    if (!user) {
      try { localStorage.setItem('itiyum_redirect_url', 'ADS'); } catch { /* storage unavailable */ }
      this.router.navigate(['/login'], { queryParams: { intent: 'ads' } });
      return;
    }
    this.router.navigateByUrl(this.authService.getAdsRouteForRole(user.role));
  }

  // Logout functionality
  logout(): void {
    // Use AuthService for proper logout
    this.authService.logout();

    // Close profile menu
    this.showProfileMenu.set(false);

    // Redirect to home page
    this.router.navigate(['/']);
  }

  // Search functionality
  onSearchInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const query = input.value;
    this.searchQuery.set(query);

    if (query.trim().length >= 2) {
      // Perform search via service
      this.searchService.search(query).subscribe();
    } else {
      // Clear results if query is too short
      this.searchService.clearSearch();
    }
  }

  navigateToResult(result: any): void {
    this.router.navigate([result.link]);
    this.showSearchModal.set(false);
    this.searchQuery.set('');
    this.searchService.clearSearch();
  }

  clearSearch(): void {
    this.searchQuery.set('');
    this.searchService.clearSearch();
  }

  searchSuggestion(query: string): void {
    this.searchQuery.set(query);
    this.searchService.search(query).subscribe();
  }

  // Notification functionality
  markAsRead(notificationId: string): void {
    this.notificationService.markAsRead(notificationId).subscribe();
  }

  markAllAsRead(): void {
    this.notificationService.markAllAsRead();
  }

  deleteNotification(notificationId: string): void {
    this.notificationService.deleteNotification(notificationId).subscribe();
  }

  getTimeAgo(timestamp?: Date | string): string {
    return this.notificationService.getTimeAgo(timestamp);
  }

  navigateToNotificationAction(notification: any): void {
    if (notification.action_url) {
      this.router.navigate([notification.action_url]);
      this.showNotifications.set(false);
      this.markAsRead(notification.id);
    }
  }
}
