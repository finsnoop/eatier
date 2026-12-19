import { RegionalSearchComponent } from './regional-search.component';
import { DiscoverySearch } from '../../../shared/discovery-search';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { PublicBusiness, PublicBusinessHour, PublicBusinessService } from '../../../core/services/public-business.service';

import { BannerAdComponent } from '../../../shared/components/ads/banner-ad/banner-ad.component';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PublicStatsService } from '../../../core/services/public-stats.service';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { FavoritesService } from '../../../services/favorites.service';
import { AuthService } from '../../../core/services/auth.service';
import {
  CatalogCuisine,
  CatalogBusinessType,
  CatalogCountry,
  CatalogPriceRange,
  CatalogService,
  priceBandLabel,
  priceBandShortLabel
} from '../../../core/services/catalog.service';

interface Restaurant {
  id: string;
  name: string;
  cuisine: string;
  priceRange: string;
  rating: number;
  reviewCount: number;
  image: string;
  address: string;
  distance: string;
  isOpen: boolean;
  features: string[];
}

@Component({
  selector: 'app-restaurant-list',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    FormsModule,
    BannerAdComponent, RegionalSearchComponent
  ],
  templateUrl: './restaurant-list.component.html',
  styleUrls: ['./restaurant-list.component.scss']
})
export class RestaurantListComponent implements OnInit {
  private publicBusinessService = inject(PublicBusinessService);
  private publicStatsService = inject(PublicStatsService);
  private favoritesService = inject(FavoritesService);
  private authService = inject(AuthService);
  private catalog = inject(CatalogService);
  private route = inject(ActivatedRoute);

  private readonly discovery = new DiscoverySearch();
  searchQuery = signal<string>('');
  selectedCuisine = signal<string>('');
  selectedPriceRange = signal<string>('');
  selectedBusinessType = signal<string>('');
  selectedCountry = signal<string>('');
  loading = signal<boolean>(false);
  /** Total rows matching the current filters, straight from the API. */
  total = signal<number>(0);

  restaurants = signal<Restaurant[]>([]);
  stats = signal({
    restaurants: 0,
    cuisines: 0,
    reviews: 0,
    avgRating: 0
  });

  // Error state for when API fails
  loadError = signal<string | null>(null);

  /**
   * Cuisines come from the `cuisines` table via GET /api/catalog/cuisines.
   * The old hardcoded array held only 26 entries, listed some twice
   * (Chinese, Indian, Thai, French) and mixed in venue types such as
   * 'Fine Dining', 'Cafe' and 'Bakery' that can never match a cuisine value.
   */
  cuisineTypes = signal<CatalogCuisine[]>([]);
  cuisineRegions = signal<{ region: string; cuisines: CatalogCuisine[] }[]>([]);
  businessTypeOptions = signal<CatalogBusinessType[]>([]);
  countryOptions = signal<CatalogCountry[]>([]);
  priceBandOptions = signal<CatalogPriceRange[]>([]);

  /**
   * Price bands come from `price_range_bands` (ZAR only, symbol from the DB).
   * The old hardcoded list emitted '$'-based values while cards rendered 'R',
   * and the filter compared them with `===`, so it never matched.
   */
  priceRanges = computed(() => this.priceBandOptions());

  /** Full label for the filter dropdown: "Moderate · R100 – R250". */
  readonly priceBandLabel = priceBandLabel;

  /**
   * Display label for a restaurant's derived price tier.
   *
   * Resolved at render time from the catalog rather than stored on the card,
   * because the bands arrive asynchronously. Renders "Moderate · R100–R250"
   * instead of the raw slug or a meaningless "RR". A restaurant with no priced
   * menu has no tier at all, so nothing is shown rather than guessing one.
   */
  priceLabel(slug: string): string {
    if (!slug) return '';
    const band = this.priceBandOptions().find((b) => b.slug === slug);
    return band ? priceBandShortLabel(band) : '';
  }

  filteredRestaurants = signal<Restaurant[]>([]);

  // Pagination signals
  currentPage = signal<number>(1);
  pageSize = signal<number>(6);
  pageSizeOptions = [6, 12, 24, 48];

  // Computed: paginated restaurants
  paginatedRestaurants = computed(() => {
    const items = this.filteredRestaurants();
    const page = this.currentPage();
    const size = this.pageSize();
    const start = (page - 1) * size;
    const end = start + size;
    return items.slice(start, end);
  });

  // Computed: total pages
  totalPages = computed(() => {
    return Math.max(1, Math.ceil(this.filteredRestaurants().length / this.pageSize()));
  });

  // Track favorite restaurants (stored in localStorage)
  favorites = signal<Set<string>>(new Set());

  ngOnInit(): void {
    // Load favorites from localStorage
    this.loadFavorites();
    this.loadCatalogs();
    // Searches started from the home page arrive as ?q=
    const q = this.route.snapshot.queryParamMap.get('q');
    if (q) this.searchQuery.set(q.slice(0, 100));
    this.loadRestaurants();
    this.loadStatistics();
  }

  /** Fetch the reference data that backs every dropdown on this page. */
  private loadCatalogs(): void {
    this.catalog.getCuisines().subscribe(list => this.cuisineTypes.set(list));
    this.catalog.getCuisinesByRegion().subscribe(list => this.cuisineRegions.set(list));
    this.catalog.getBusinessTypes().subscribe(list => this.businessTypeOptions.set(list));
    this.catalog.getPriceRanges().subscribe(list => this.priceBandOptions.set(list));
    this.catalog.getCountries().subscribe(list => this.countryOptions.set(list));
  }

  /**
   * Load restaurants for the current filter selection.
   *
   * The page size is sent as `limit` so the API paginates for us; `page` is kept
   * 1 and slicing happens client-side within the fetched window, which keeps the
   * existing paginator component working while still filtering in SQL.
   */
  loadRestaurants(): void {
    this.loadError.set(null);
    this.loading.set(true);

    this.discovery.cancel();
    this.discovery.request = this.publicBusinessService.getBusinesses({
      limit: 100,
      cuisine: this.selectedCuisine() || undefined,
      priceRange: this.selectedPriceRange() || undefined,
      type: this.selectedBusinessType() || undefined,
      country: this.selectedCountry() || undefined,
      search: this.searchQuery().trim() || undefined
    }).subscribe({
      next: (response) => {
        const restaurants = response.businesses.map(business => this.mapBusinessToRestaurant(business));
        this.restaurants.set(restaurants);
        this.total.set(response.total ?? restaurants.length);
        this.updateFilters();
        this.loading.set(false);
      },
      error: (error) => {
        console.error('Error loading restaurants:', error);
        this.loadError.set('Unable to load restaurants. Please try again later.');
        this.restaurants.set([]);
        this.total.set(0);
        this.updateFilters();
        this.loading.set(false);
      }
    });
  }

  loadStatistics(): void {
    this.publicStatsService.getStatistics().subscribe({
      next: (data) => {
        this.stats.set({
          restaurants: data.restaurants,
          cuisines: 0, // Will be calculated from loaded restaurants
          reviews: data.reviews,
          avgRating: 0 // Will be calculated when reviews exist
        });
      },
      error: (error) => {
        console.error('Error loading statistics:', error);
      }
    });
  }

  private mapBusinessToRestaurant(business: PublicBusiness): Restaurant {
    // Get primary photo or use placeholder
    const image = business.profilePhotos && business.profilePhotos.length > 0
      ? business.profilePhotos[0]
      : 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=400&h=300&fit=crop';

    // Determine if open based on the hours the owner actually saved.
    const isOpen = this.isBusinessOpen(business.hours, business.opensAt, business.closesAt);

    // Map facilities to features
    const features = business.facilities || [];

    // Show every cuisine, joined. Previously this took only cuisineTypes[0], so a
    // business tagged ['Italian','Pizza'] was unreachable under "Pizza".
    // `cuisines` is the catalog-backed list with display names; cuisineTypes is the
    // legacy slug array kept as a fallback.
    const cuisineNames = (business.cuisines?.length
      ? business.cuisines.map(c => c.name)
      : (business.cuisineTypes ?? [])
    ).filter(Boolean);
    const cuisine = cuisineNames.length
      ? cuisineNames.join(', ')
      : 'Not set yet';

    return {
      id: business.id,
      name: business.businessName,
      cuisine,
      // Industry-standard tier derived from menu prices (migration 050). The symbol
      // comes from the price_range_bands catalog, so the card and the filter always
      // agree - previously the card rendered 'RR' while the dropdown compared '$'.
      priceRange: business.priceRange ?? '',
      // The API selected these columns all along and then dropped them from the response,
      // which is why every card showed "New" and "No reviews yet".
      rating: business.averageRating ?? 0,
      reviewCount: business.totalReviews ?? 0,
      image,
      address: business.address || 'Address not provided',
      distance: 'N/A', // Would need geolocation to calculate
      isOpen,
      features
    };
  }

  /**
   * Format business type for display (e.g., 'food_truck' -> 'Food Truck')
   */
  private formatBusinessType(businessType?: string): string {
    if (!businessType) return 'Restaurant';
    return businessType
      .split('_')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  /**
   * Is this business open right now?
   *
   * Uses the per-day `business_hours` rows the owner sets in the dashboard. It previously
   * used businesses.opens_at / closes_at instead, which no owner-facing screen writes, so
   * the badge was effectively hardcoded.
   *
   * Falls back to the legacy single window only when there are no per-day rows at all, so
   * any business that does have the legacy columns populated keeps working.
   *
   * A business that has never set hours is treated as open: showing a closed badge for
   * every new listing would be worse than showing nothing, and "Closed" on every card
   * would read as broken rather than as information.
   */
  private isBusinessOpen(
    hours?: PublicBusinessHour[] | null,
    legacyOpensAt?: string | null,
    legacyClosesAt?: string | null
  ): boolean {
    if (!hours || hours.length === 0) {
      return this.isWithinWindow(legacyOpensAt, legacyClosesAt);
    }

    // JS getDay() is 0 = Sunday, which matches business_hours.day_of_week.
    const today = new Date().getDay();
    const todaysHours = hours.find(h => h.dayOfWeek === today);

    // The owner only configured some days. Treat an unconfigured day as open rather than
    // inventing a closure they never asked for.
    if (!todaysHours) return true;
    if (todaysHours.isClosed) return false;
    if (!todaysHours.openTime || !todaysHours.closeTime) return true;

    return this.isWithinWindow(todaysHours.openTime, todaysHours.closeTime);
  }

  /**
   * Whether 'now' falls inside an HH:MM window, handling windows that cross midnight
   * (a bar open 18:00-02:00 is open at 01:00 but not at 12:00).
   */
  private isWithinWindow(open?: string | null, close?: string | null): boolean {
    if (!open || !close) return true;

    const toMinutes = (value: string): number => {
      const [h, m] = value.split(':').map(Number);
      return h * 60 + m;
    };

    const now = new Date();
    const currentTime = now.getHours() * 60 + now.getMinutes();

    const openTime = toMinutes(open);
    const closeTime = toMinutes(close);

    if (openTime === closeTime) return true;

    // Overnight window, e.g. open 18:00, close 02:00.
    if (openTime > closeTime) {
      return currentTime >= openTime || currentTime <= closeTime;
    }

    return currentTime >= openTime && currentTime <= closeTime;
  }

  /** Search is executed by the API so it covers every business, not just page 1. */
  onSearchChange(query: string): void {
    this.searchQuery.set(query);
    this.discovery.schedule(this.searchQuery(), () => this.loadRestaurants());
  }

  onCuisineChange(cuisineSlug: string): void {
    this.selectedCuisine.set(cuisineSlug);
    this.loadRestaurants();
  }

  onPriceRangeChange(priceRange: string): void {
    this.selectedPriceRange.set(priceRange);
    this.loadRestaurants();
  }

  onBusinessTypeChange(businessType: string): void {
    this.selectedBusinessType.set(businessType);
    this.loadRestaurants();
  }

  onCountryChange(country: string): void {
    this.selectedCountry.set(country);
    this.loadRestaurants();
  }

  /**
   * Filters are applied in SQL, not in the browser.
   *
   * The old implementation fetched the first 100 businesses and then filtered
   * them with strict `===`. That made the cuisine/price filters unable to see
   * anything past page 1, compared a joined cuisine label against a single
   * cuisine, and compared 'RR' against '$' - so any filter produced zero results.
   */
private updateFilters(): void {
      // Results now come back pre-filtered from the API; there is no client-side
      // filtering left to do.
      this.filteredRestaurants.set(this.restaurants());
      this.currentPage.set(1);
    }

  getStarArray(rating: number): boolean[] {
    return Array(5).fill(false).map((_, i) => i < Math.floor(rating));
  }

  getStatusText(isOpen: boolean): string {
    return isOpen ? 'Open now' : 'Closed';
  }

  getStatusClass(isOpen: boolean): string {
    return isOpen ? 'open' : 'closed';
  }

  clearAllFilters(): void {
    this.searchQuery.set('');
    this.selectedCuisine.set('');
    this.selectedPriceRange.set('');
    this.selectedBusinessType.set('');
    this.selectedCountry.set('');
    this.loadRestaurants();
  }

  // ==================== PAGINATION FUNCTIONALITY ====================

  goToPage(page: number): void {
    if (page >= 1 && page <= this.totalPages()) {
      this.currentPage.set(page);
      // Scroll to top of restaurant grid
      this.scrollToGrid();
    }
  }

  nextPage(): void {
    if (this.currentPage() < this.totalPages()) {
      this.currentPage.set(this.currentPage() + 1);
      this.scrollToGrid();
    }
  }

  prevPage(): void {
    if (this.currentPage() > 1) {
      this.currentPage.set(this.currentPage() - 1);
      this.scrollToGrid();
    }
  }

  changePageSize(size: number): void {
    this.pageSize.set(size);
    this.currentPage.set(1); // Reset to first page
  }

  getPageNumbers(): number[] {
    const total = this.totalPages();
    const current = this.currentPage();
    const pages: number[] = [];

    // Show max 5 pages at a time
    let start = Math.max(1, current - 2);
    let end = Math.min(total, start + 4);
    start = Math.max(1, end - 4);

    for (let i = start; i <= end; i++) {
      pages.push(i);
    }

    return pages;
  }

  private scrollToGrid(): void {
    const grid = document.querySelector('.restaurant-grid');
    if (grid) {
      grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  // ==================== FAVORITES FUNCTIONALITY ====================

  private loadFavorites(): void {
    // Load favorites from the FavoritesService (which fetches from backend)
    this.favoritesService.favorites$.subscribe(favorites => {
      const favoriteIds = new Set(favorites.map(fav => fav.businessId));
      this.favorites.set(favoriteIds);
    });
  }

  private saveFavorites(): void {
    // No longer needed - favorites are saved via API calls
  }

  isFavorite(restaurantId: string): boolean {
    return this.favorites().has(restaurantId);
  }

  toggleFavorite(event: Event, restaurant: Restaurant): void {
    event.preventDefault();
    event.stopPropagation();

    // Check if user is authenticated
    if (!this.authService.isAuthenticated()) {
      // Could redirect to login or show a message
      console.warn('User must be logged in to save favorites');
      return;
    }

    const isFav = this.isFavorite(restaurant.id);

    if (isFav) {
      // Remove from favorites
      this.favoritesService.favorites$.subscribe(favorites => {
        const favorite = favorites.find(fav => fav.businessId === restaurant.id);
        if (favorite) {
          this.favoritesService.removeFromFavorites(favorite.id).subscribe({
            next: () => {
              // Update local state
              const current = this.favorites();
              const newFavorites = new Set(current);
              newFavorites.delete(restaurant.id);
              this.favorites.set(newFavorites);
            },
            error: (error) => {
              console.error('Error removing from favorites:', error);
            }
          });
        }
      }).unsubscribe();
    } else {
      // Add to favorites
      this.favoritesService.addToFavorites(restaurant.id).subscribe({
        next: () => {
          // Update local state
          const current = this.favorites();
          const newFavorites = new Set(current);
          newFavorites.add(restaurant.id);
          this.favorites.set(newFavorites);
        },
        error: (error) => {
          console.error('Error adding to favorites:', error);
        }
      });
    }
  }

  // ==================== SHARE FUNCTIONALITY ====================

  shareRestaurant(event: Event, restaurant: Restaurant): void {
    event.preventDefault();
    event.stopPropagation();

    const url = `${window.location.origin}/restaurants/${restaurant.id}`;
    const text = `Check out ${restaurant.name} on iTiYum!`;

    // Use native share if available
    if (navigator.share) {
      navigator.share({
        title: restaurant.name,
        text: text,
        url: url
      }).catch(err => {
        // User cancelled or share failed, fallback to clipboard
        this.copyToClipboard(url);
      });
    } else {
      // Fallback: copy link to clipboard
      this.copyToClipboard(url);
    }
  }

  private copyToClipboard(text: string): void {
    navigator.clipboard.writeText(text).then(() => {
      // Show a brief notification (could be replaced with a toast)
      alert('Link copied to clipboard!');
    }).catch(() => {
      // Fallback for older browsers
      const textArea = document.createElement('textarea');
      textArea.value = text;
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
      alert('Link copied to clipboard!');
    });
  }

  // ==================== DIRECTIONS FUNCTIONALITY ====================

  getDirections(event: Event, restaurant: Restaurant): void {
    event.preventDefault();
    event.stopPropagation();

    const address = encodeURIComponent(restaurant.address);
    window.open(`https://maps.google.com?q=${address}`, '_blank');
  }
}
