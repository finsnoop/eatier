import { Component, OnDestroy, OnInit, PLATFORM_ID, inject, signal, computed } from '@angular/core';
import { LucideAngularModule, Target, Star, Handshake, Globe, Calendar, MessageCircle, Bell, BarChart3, Mail, Crown, Award, Layers } from 'lucide-angular';

import { AdManagementService, AdTier, AdPlacement } from '../../core/services/ad-management.service';
import { AuthService } from '../../core/services/auth.service';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { InlineAdComponent } from '../../shared/components/ads/inline-ad/inline-ad.component';
import { PublicStatsService } from '../../core/services/public-stats.service';
import { Router, RouterModule } from '@angular/router';
import { AD_SPACES, getAdSpaceByPlacement } from '../../core/services/ad-spaces';

interface AdTierCard {
  id: string;
  name: string;
  title: string;
  description: string;
  features: string[];
  capabilities: string[];
  priceDaily: string;
  priceWeekly: string;
  priceMonthly: string;
  placementCount: number;
  badge: string;
}

interface AdPlacementCard {
  key: string;
  label: string;
  description: string;
  dimensions: string;
  location: string;
  tiers: number;
}

@Component({
  selector: 'app-grow',
  standalone: true,
  imports: [CommonModule, RouterModule, LucideAngularModule, InlineAdComponent],
  templateUrl: './grow.component.html',
  styleUrl: './grow.component.scss'
})
export class GrowComponent implements OnInit, OnDestroy {
  private authService = inject(AuthService);
  private router = inject(Router);
  private publicStatsService = inject(PublicStatsService);
  private adManagement = inject(AdManagementService);
  private platformId = inject(PLATFORM_ID);

  // Lucide Icons
  readonly Target = Target;
  readonly Star = Star;
  readonly Handshake = Handshake;
  readonly Globe = Globe;
  readonly Calendar = Calendar;
  readonly MessageCircle = MessageCircle;
  readonly Bell = Bell;
  readonly BarChart3 = BarChart3;
  readonly Mail = Mail;
  readonly Crown = Crown;
  readonly Award = Award;
  readonly Layers = Layers;

  isAuthenticated = this.authService.isAuthenticated;
  currentUser = this.authService.currentUser;

  // Carousel state
  currentSlide = signal<number>(0);
  private carouselInterval: any;

  carouselSlides = [
    {
      image: 'https://images.unsplash.com/photo-1460925895917-afdab827c52f?w=1600&h=900&fit=crop',
      title: 'Reach Your Target Audience',
      overlay: 'linear-gradient(135deg, rgba(0,0,0,0.55) 0%, rgba(15,23,42,0.4) 50%, rgba(0,0,0,0.6) 100%)'
    },
    {
      image: 'https://images.unsplash.com/photo-1551288049-bebda4e38f71?w=1600&h=900&fit=crop',
      title: 'Track Your Success',
      overlay: 'linear-gradient(135deg, rgba(0,0,0,0.5) 0%, rgba(30,41,59,0.35) 50%, rgba(0,0,0,0.55) 100%)'
    },
    {
      image: 'https://images.unsplash.com/photo-1556761175-b413da4baf72?w=1600&h=900&fit=crop',
      title: 'Grow Your Business',
      overlay: 'linear-gradient(135deg, rgba(0,0,0,0.55) 0%, rgba(15,23,42,0.3) 50%, rgba(0,0,0,0.6) 100%)'
    }
  ];

  // Stats will be populated from database
  stats = signal<Array<{ value: string; label: string }>>([
    { value: '0', label: 'Active Users' },
    { value: '0', label: 'Restaurants' },
    { value: '0', label: 'Reviews' }
  ]);

  // Real ad tiers loaded from the backend (kept in sync with the in-app flow)
  adTiers = signal<AdTierCard[]>([]);
  adPlacements = signal<AdPlacementCard[]>([]);
  isLoadingOptions = signal(true);

  // Live-tier pricing helpers
  private readonly tierBadges: Record<string, string> = {
    basic: 'Starter',
    standard: 'Most Popular',
    premium: 'Best Value',
    featured: 'Maximum Reach'
  };

  /**
   * Placement copy is NOT hand-maintained here. It comes from the canonical ad-space
   * registry (src/app/core/services/ad-spaces.ts), which is the same source the serving
   * API and the ad components use.
   *
   * This page used to keep its own `placementMeta` map keyed by ad_placements.name with
   * the tier suffix stripped. It silently fell out of date: sidebar_left, sidebar_right
   * and grow_page had no entry, so the fallback printed the raw DB row - which is how
   * "Sidebar Left (Basic)" ended up next to a chip reading "all_pages", an internal
   * page_location value, on the page whose job is to sell the inventory. header_banner
   * kept claiming "Top of homepage" although the header renders on every page.
   */

  // Fallback so the page is never empty if the API is unavailable. Mirrors the
  // seeded ad_space_tiers / ad_placements rows.
  private readonly fallbackTiers: AdTierCard[] = [
    {
      id: 'basic', name: 'basic', title: 'Basic', description: 'Standard ad placement with basic visibility.',
      features: ['Standard visibility', 'Basic analytics'],
      capabilities: ['15s rotation'], priceDaily: 'R5', priceWeekly: 'R30', priceMonthly: 'R100',
      placementCount: AD_SPACES.length, badge: 'Starter'
    },
    {
      id: 'standard', name: 'standard', title: 'Standard', description: 'Enhanced visibility with better rotation.',
      features: ['Enhanced visibility', 'Detailed analytics', 'Animation support'],
      capabilities: ['Animations', '10s rotation'], priceDaily: 'R15', priceWeekly: 'R90', priceMonthly: 'R300',
      placementCount: AD_SPACES.length, badge: 'Most Popular'
    },
    {
      id: 'premium', name: 'premium', title: 'Premium', description: 'Premium placement with high visibility.',
      features: ['High visibility', 'Premium analytics', 'Video support', 'Animation support'],
      capabilities: ['Video', 'Animations', '7s rotation'], priceDaily: 'R35', priceWeekly: 'R210', priceMonthly: 'R700',
      placementCount: AD_SPACES.length, badge: 'Best Value'
    },
    {
      id: 'featured', name: 'featured', title: 'Featured', description: 'Top-tier featured placement with priority rotation.',
      features: ['Maximum visibility', 'Full analytics suite', 'Video support', 'Animation support', 'Priority rotation'],
      capabilities: ['Video', 'Animations', '5s priority rotation'], priceDaily: 'R75', priceWeekly: 'R450', priceMonthly: 'R1500',
      placementCount: AD_SPACES.length, badge: 'Maximum Reach'
    }
  ];

  private readonly fallbackPlacements: AdPlacementCard[] = AD_SPACES.map(space => ({
    key: space.key,
    label: space.label,
    description: space.description,
    dimensions: `${space.width}x${space.height}px`,
    location: space.appearsOn,
    tiers: 4
  }));

  // Grouped regions for the targeting section
  regions = [
    { name: 'Southern Africa', countries: ['South Africa', 'Botswana', 'Namibia', 'Zimbabwe'] },
    { name: 'West Africa', countries: ['Nigeria', 'Ghana', 'Senegal', 'Ivory Coast'] },
    { name: 'MENA', countries: ['UAE', 'Saudi Arabia', 'Egypt', 'Morocco'] },
    { name: 'Europe', countries: ['UK', 'France', 'Germany', 'Spain'] }
  ];

  // Convenience signal used by the template for the total placement count
  totalPlacements = computed(() => this.adPlacements().length);

  ngOnInit(): void {
    this.startCarousel();
    this.loadStatistics();
    this.loadAdOptions();
  }

  ngOnDestroy(): void {
    this.stopCarousel();
  }

  /**
   * Load the same ad tiers and placements shown to logged-in advertisers, so the
   * public /grow page always matches the in-app advertising options.
   */
  async loadAdOptions(): Promise<void> {
    this.isLoadingOptions.set(true);
    try {
      const [tiers, placements] = await Promise.all([
        this.adManagement.getAdTiers(),
        this.adManagement.getAdPlacements()
      ]);

      const placementCards = this.buildPlacementCards(placements);
      const placementCounts = this.countPlacementsByTier(placements);

      const tierCards = tiers.length
        ? tiers.map(t => this.buildTierCard(t, placementCounts[t.name] || placementCards.length))
        : this.fallbackTiers;

      this.adTiers.set(tierCards.length ? tierCards : this.fallbackTiers);
      this.adPlacements.set(placementCards.length ? placementCards : this.fallbackPlacements);
    } catch (error) {
      console.error('Error loading ad options:', error);
      this.adTiers.set(this.fallbackTiers);
      this.adPlacements.set(this.fallbackPlacements);
    } finally {
      this.isLoadingOptions.set(false);
    }
  }

  private buildTierCard(tier: AdTier, placementCount: number): AdTierCard {
    const capabilities: string[] = [];
    if (tier.supportsVideo) capabilities.push('Video support');
    if (tier.supportsAnimation) capabilities.push('Animation support');
    if (tier.priorityWeight >= 100) capabilities.push('Priority rotation');
    if (tier.rotationSpeedSeconds) capabilities.push(`${tier.rotationSpeedSeconds}s rotation`);

    return {
      id: tier.id,
      name: tier.name,
      title: tier.displayName || tier.name,
      description: tier.description || '',
      features: tier.features || [],
      capabilities,
      priceDaily: this.money(tier.basePriceDaily),
      priceWeekly: this.money(tier.basePriceWeekly),
      priceMonthly: this.money(tier.basePriceMonthly),
      placementCount,
      badge: this.tierBadges[tier.name] || 'Ad Tier'
    };
  }

  private buildPlacementCards(placements: AdPlacement[]): AdPlacementCard[] {
    const byKey = new Map<string, AdPlacementCard>();

    for (const p of placements) {
      // Match on the (position, page_location) pair the serving API filters on, so the
      // card always describes the space the buyer will actually receive impressions in.
      // `name` is not used for matching: it carries the tier suffix
      // (sidebar_left_premium) and is not stable across migrations.
      const space = getAdSpaceByPlacement(p.position, p.pageLocation);
      const key = space?.key ?? (p.name || '').replace(/_(basic|standard|premium|featured)$/i, '');

      const existing = byKey.get(key);
      if (existing) {
        existing.tiers += 1;
        continue;
      }

      byKey.set(key, {
        key,
        // Registry copy is buyer-facing and cannot drift from what is served. The DB
        // values are only a fallback, and page_location is deliberately not used for
        // `location` because it holds internal values such as 'all_pages'.
        label: space?.label ?? p.displayName ?? key,
        description: space?.description ?? p.description ?? '',
        dimensions: space
          ? `${space.width}x${space.height}px`
          : (p.width && p.height ? `${p.width}x${p.height}px` : ''),
        location: space?.appearsOn ?? '',
        tiers: 1
      });
    }

    // Stable order taken from the registry, so the cards read in the same sequence
    // everywhere the inventory is described. Any space the API returned that the registry
    // does not know about is appended rather than silently dropped, so an unexpected
    // placement becomes visible here instead of being mislabelled.
    const registryOrder = AD_SPACES.map(s => s.key);
    return Array.from(byKey.values()).sort((a, b) => {
      const ai = registryOrder.indexOf(a.key);
      const bi = registryOrder.indexOf(b.key);
      return (ai === -1 ? registryOrder.length : ai) - (bi === -1 ? registryOrder.length : bi);
    });
  }

  private countPlacementsByTier(placements: AdPlacement[]): Record<string, number> {
    return placements.reduce((acc, p) => {
      const tier = (p.tierName || '').toLowerCase();
      if (tier) acc[tier] = (acc[tier] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
  }

  private money(value: number): string {
    const n = Number(value) || 0;
    return `R${n % 1 === 0 ? n : n.toFixed(2)}`;
  }

  /**
   * Load real statistics from the database
   */
  loadStatistics(): void {
    this.publicStatsService.getStatistics().subscribe({
      next: (data) => {
        this.stats.set([
          { value: this.formatNumber(data.activeUsers), label: 'Active Users' },
          { value: this.formatNumber(data.restaurants), label: 'Restaurants' },
          { value: this.formatNumber(data.reviews), label: 'Reviews' }
        ]);
      },
      error: (error) => {
        console.error('Error loading statistics:', error);
        // Keep default values (0) on error
      }
    });
  }

  /**
   * Format numbers for display (e.g., 1234 -> "1.2K+")
   */
  formatNumber(num: number): string {
    if (num === 0) return '0';
    if (num < 1000) return num.toString();
    if (num < 10000) return `${(num / 1000).toFixed(1)}K+`;
    if (num < 1000000) return `${Math.floor(num / 1000)}K+`;
    return `${(num / 1000000).toFixed(1)}M+`;
  }

  startCarousel(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.stopCarousel();
    this.carouselInterval = setInterval(() => {
      this.nextSlide();
    }, 5000);
  }

  stopCarousel(): void {
    if (this.carouselInterval) {
      clearInterval(this.carouselInterval);
      this.carouselInterval = null;
    }
  }

  nextSlide(): void {
    const total = this.carouselSlides.length;
    if (total === 0) return;
    this.currentSlide.update(current => (current + 1) % total);
  }

  prevSlide(): void {
    const total = this.carouselSlides.length;
    if (total === 0) return;
    this.currentSlide.update(current => (current - 1 + total) % total);
  }

  goToSlide(index: number): void {
    this.currentSlide.set(index);
  }

  canAdvertise(): boolean {
    const user = this.currentUser();
    if (!user) return false;
    return user.role === 'business_owner' || user.role === 'specialist';
  }

  navigateToManageAds(): void {
    const user = this.currentUser();
    if (!user) {
      this.goToAuth('ADS');
      return;
    }
    this.router.navigateByUrl(this.authService.getAdsRouteForRole(user.role));
  }

  navigateToCreateAd(): void {
    const user = this.currentUser();
    if (!user) {
      this.goToAuth('ADS');
      return;
    }

    // Navigate to the Create Ad page for the user's ads dashboard.
    this.router.navigateByUrl(this.authService.getAdsRouteForRole(user.role) + '/create');
  }

  navigateToDashboard(): void {
    const user = this.currentUser();
    if (!user) {
      this.goToAuth();
      return;
    }

    switch (user.role as string) {
      case 'business_owner':
      case 'business':
        this.router.navigate(['/business/overview']);
        break;
      case 'specialist':
        this.router.navigate(['/dashboard/specialist']);
        break;
      default:
        this.router.navigate(['/dashboard/user']);
    }
  }

  private goToAuth(intent?: string): void {
    if (intent) {
      try { localStorage.setItem('itiyum_redirect_url', intent); } catch { /* storage unavailable */ }
    }
    this.router.navigate(['/login'], intent ? { queryParams: { intent: 'ads' } } : {});
  }

  getTierIcon(tierName: string): any {
    switch (tierName) {
      case 'basic': return this.Target;
      case 'standard': return this.Star;
      case 'premium': return this.Award;
      case 'featured': return this.Crown;
      default: return this.Handshake;
    }
  }

  getFeatureIcon(index: number): any {
    const icons = [this.Calendar, this.MessageCircle, this.Bell, this.BarChart3];
    return icons[index] || this.Calendar;
  }

  getAccentColor(index: number): string {
    const colors = ['#89C4D9', '#8FC9A3', '#FFB88C', '#F5D760', '#F0B5BA'];
    return colors[index % colors.length];
  }
}
