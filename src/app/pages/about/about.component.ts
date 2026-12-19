import { ViewedAdDirective, CreativeComponent } from '../../shared/components/ads/creative.component';
import { InlineAdComponent } from '../../shared/components/ads/inline-ad/inline-ad.component';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Component, DestroyRef, OnInit, afterNextRender, inject, signal } from '@angular/core';

import { CommonModule } from '@angular/common';
import { PublicStatsService } from '../../core/services/public-stats.service';
import { AdServingService, Ad } from '../../core/services/ad-serving.service';
import { Router, RouterModule } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { PublicBusinessService } from '../../core/services/public-business.service';
import { LucideAngularModule, Zap, Store, UtensilsCrossed, User, ChefHat, CheckCircle, Shield, BookOpen, MessageCircle, GraduationCap, Handshake, Calendar, BarChart3, Megaphone, Globe, Heart, Target, Award, AlertTriangle, XCircle, MessageSquare, Mail, Phone, MapPin, Send, Star } from 'lucide-angular';

interface UserGroup {
  id: string;
  title: string;
  icon: any;
  description: string;
  features: string[];
}

interface CarouselSlide {
  image: string;
  label: string;
  title: string;
  subtitle: string;
  link?: string;
  action?: string;
  isAd?: boolean;
  ad?: Ad;
}

@Component({
  selector: 'app-about',
  standalone: true,
  imports: [ViewedAdDirective, CreativeComponent, InlineAdComponent, CommonModule, RouterModule, FormsModule, LucideAngularModule],
  templateUrl: './about.component.html',
  styleUrl: './about.component.scss'
})
export class AboutComponent implements OnInit {
  private publicStatsService = inject(PublicStatsService);
  private adServing = inject(AdServingService);
  private router = inject(Router);
  private publicBusinesses = inject(PublicBusinessService);

  // Home search ("restaurant, cuisine or city") and a strip of real, bookable places
  heroQuery = '';
  featured = signal<Array<{ id: string; slug?: string; name: string; cuisine: string; city: string; rating: number; reviews: number; image: string | null }>>([]);

  placeMeta(p: { cuisine: string; city: string }): string {
    return [p.cuisine, p.city].filter(v => !!v).join(' · ');
  }

  searchRestaurants(): void {
    const q = this.heroQuery.trim();
    this.router.navigate(['/restaurants'], q ? { queryParams: { q } } : {});
  }

  private loadFeatured(): void {
    this.publicBusinesses.getBusinesses({ limit: 6 }).subscribe({
      next: (res: any) => {
        const list = (res?.businesses || res || []) as any[];
        const cap = (v: string) => (v ? v.charAt(0).toUpperCase() + v.slice(1) : v);
        this.featured.set(list.slice(0, 12).map(b => ({
          id: b.id, slug: b.slug,
          name: b.businessName || b.name,
          cuisine: cap(b.cuisines?.[0]?.name || b.cuisineTypes?.[0] || b.businessType || ''),
          city: b.city || (b.address || '').split(',').pop()?.trim() || '',
          rating: Number(b.averageRating) || 0,
          reviews: Number(b.totalReviews) || 0,
          image: b.backgroundImage || b.coverImageUrl || b.profilePhotos?.[0] || null
        }))
          // Well-reviewed places first, then the rest
          .sort((a, b) => (b.reviews > 0 ? 1 : 0) - (a.reviews > 0 ? 1 : 0) || b.rating - a.rating || b.reviews - a.reviews)
          .slice(0, 6));
      },
      error: () => this.featured.set([])
    });
  }

  currentSlide = signal<number>(0);
  readonly paused = signal(false);

  private slideTimer?: number;

  constructor() {
    const destroy = inject(DestroyRef);
    afterNextRender(() => {
      const updateTimer = () => this.scheduleSlide();
      document.addEventListener('visibilitychange', updateTimer);
      updateTimer();
      destroy.onDestroy(() => {
        window.clearTimeout(this.slideTimer);
        document.removeEventListener('visibilitychange', updateTimer);
      });
    });
  }

  togglePlayback(): void {
    this.paused.update(value => !value);
    this.scheduleSlide();
  }

  private scheduleSlide(): void {
    window.clearTimeout(this.slideTimer);
    if (!this.paused() && !document.hidden) {
      const ad = this.carouselSlides[this.currentSlide()]?.ad;
      const duration = ad ? Number(ad.placement_rotation_interval_ms) || 10000 : 6000;
      this.slideTimer = window.setTimeout(() => this.nextSlide(), duration);
    }
  }

  readonly journeys = [
    { title: 'Restaurants', detail: 'Browse menus and book a table', link: '/restaurants', icon: UtensilsCrossed },
    { title: 'Chefs & specialists', detail: 'Plan a private dinner or event', link: '/specialists', icon: ChefHat },
    { title: 'For businesses', detail: 'Reach more diners', link: '/grow', icon: Store }
  ];


  // Lucide Icons
  readonly CheckCircle = CheckCircle;
  readonly Shield = Shield;
  readonly Star = Star;
  readonly BookOpen = BookOpen;
  readonly MessageCircle = MessageCircle;
  readonly GraduationCap = GraduationCap;
  readonly Handshake = Handshake;
  readonly Store = Store;
  readonly UtensilsCrossed = UtensilsCrossed;
  readonly Calendar = Calendar;
  readonly BarChart3 = BarChart3;
  readonly Megaphone = Megaphone;
  readonly Globe = Globe;
  readonly Heart = Heart;
  readonly Target = Target;
  readonly Award = Award;
  readonly AlertTriangle = AlertTriangle;
  readonly XCircle = XCircle;
  readonly MessageSquare = MessageSquare;
  readonly Mail = Mail;
  readonly Phone = Phone;
  readonly MapPin = MapPin;
  readonly Send = Send;

  // Stats will be populated from database
  stats = signal<Array<{ value: string; label: string }>>([]);

  // Original editorial slides, kept so ads can be re-interleaved without duplication
  private readonly contentSlides: CarouselSlide[] = [
    {
      image: 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=1600&h=900&fit=crop',
      label: 'The Itiyum dining guide',
      title: 'Find your next table',
      subtitle: 'Explore local menus, read diner reviews and book a restaurant for your next meal.',
    },
    {
      image: 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=1600&h=900&fit=crop',
      label: 'For Restaurants', link: '/grow', action: 'Grow your business',
      title: 'Digitise your restaurant',
      subtitle: 'Manage menus, accept bookings, connect with customers, and grow your online presence — all from one platform.',
    },
    {
      image: 'https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=1600&h=900&fit=crop',
      label: 'For Professionals', link: '/specialists', action: 'Meet the specialists',
      title: 'Showcase your craft',
      subtitle: 'Chefs, caterers, and culinary specialists — build your portfolio, set your rates, and get booked by clients.',
    },
    {
      image: 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=1600&h=900&fit=crop',
      label: 'For Businesses', link: '/grow', action: 'Explore advertising',
      title: 'Grow your brand',
      subtitle: 'Run targeted ad campaigns, get detailed analytics, and turn casual diners into loyal regulars.',
    },
    {
      image: 'https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=1600&h=900&fit=crop',
      label: 'For Enthusiasts',
      title: 'Savour every flavour',
      subtitle: 'Write reviews, create collections, earn badges, and become a trusted voice in your local food scene.',
    },
    {
      image: 'https://images.unsplash.com/photo-1556910103-1c02745aae4d?w=1600&h=900&fit=crop',
      label: 'Community', link: '/community', action: 'Explore the community',
      title: 'Join the table',
      subtitle: 'Connect with thousands of food lovers, share experiences, and be part of a growing culinary community.',
    }
  ];

  // Slides rendered by the carousel: editorial content plus client adverts
  carouselSlides: CarouselSlide[] = [...this.contentSlides];

  private readonly destroyRef = inject(DestroyRef);

  ngOnInit(): void {
    this.loadStatistics();
    this.loadFeatured();
    this.loadCarouselAds();
  }

  /**
   * Load real statistics from the database
   */
  loadStatistics(): void {
    this.publicStatsService.getStatistics().subscribe({
      next: (data) => {
        // Small launch-day numbers undersell the platform; show the strip once it is meaningful
        if ((Number(data.restaurants) || 0) < 25 && (Number(data.activeUsers) || 0) < 250) {
          this.stats.set([]);
          return;
        }
        this.stats.set([
          { value: this.formatNumber(data.activeUsers), label: 'Active Users' },
          { value: this.formatNumber(data.restaurants), label: 'Restaurants' },
          { value: this.formatNumber(data.reviews), label: 'Reviews' },
          { value: this.formatNumber(data.specialists), label: 'Specialists' }
        ]);
      },
      error: (error) => {
        console.error('Error loading statistics:', error);
        // Keep default values (0) on error
      }
    });
  }

  // Header campaigns belong to the site header, not to the separately sold hero.
  loadCarouselAds(): void {
    this.adServing.getAdsByPlacement('homepage_banner', 4)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(ads => this.rebuildCarousel(ads));
  }

  private rebuildCarousel(ads: Ad[]): void {
    const adSlides: CarouselSlide[] = ads.map(ad => ({
      image: ad.image_url || 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=1600&h=900&fit=crop',
      label: ad.advertiser_name || 'Sponsored',
      title: ad.headline || ad.title,
      subtitle: ad.body_text || ad.description || '',
      isAd: true,
      ad
    }));

    this.carouselSlides = this.interleaveAds(this.contentSlides, adSlides);

    // Keep the active index valid if the slide count shrank
    if (this.currentSlide() >= this.carouselSlides.length) {
      this.currentSlide.set(0);
    }
  }

  /**
   * Interleave ad slides among the editorial slides using a balanced merge, so
   * ads are evenly spread instead of dumped in a block at the end. This keeps
   * the carousel visibly moving rather than showing several sponsored slides
   * (often with the same fallback image) back to back.
   */
  private interleaveAds(content: CarouselSlide[], ads: CarouselSlide[]): CarouselSlide[] {
    if (!ads.length) return [...content];
    if (!content.length) return [...ads];

    const mixed: CarouselSlide[] = [];
    let ci = 0;
    let ai = 0;

    while (ci < content.length || ai < ads.length) {
      if (ai >= ads.length) {
        mixed.push(content[ci++]);
      } else if (ci >= content.length) {
        mixed.push(ads[ai++]);
      } else if (ai / ads.length < ci / content.length) {
        mixed.push(ads[ai++]);
      } else {
        mixed.push(content[ci++]);
      }
    }

    return mixed;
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

  nextSlide(): void {
    this.goToSlide((this.currentSlide() + 1) % this.carouselSlides.length);
  }

  prevSlide(): void {
    const count = this.carouselSlides.length;
    this.goToSlide((this.currentSlide() + count - 1) % count);
  }

  goToSlide(index: number): void {
    if (!this.carouselSlides[index]) return;
    this.currentSlide.set(index);

    this.scheduleSlide();
  }


  userGroups: UserGroup[] = [
    {
      id: 'normal_user',
      title: 'Regular Users',
      icon: User,
      description: 'Everyday users looking for great places to eat, make reservations, and enjoy seamless dining experiences.',
      features: [
        'Browse and search restaurants',
        'View menus and pricing',
        'Make table reservations',
        'Read reviews and ratings',
        'Save favorite places'
      ],
    },
    {
      id: 'business',
      title: 'Business Owners',
      icon: Store,
      description: 'Restaurants, cafes, and food businesses looking to digitize their operations and reach more customers.',
      features: [
        'Digital menu management with real-time updates',
        'Customer engagement through chat and bookings',
        'Advanced analytics and insights dashboard',
        'Advertising and promotional campaigns',
        'Review management and reputation building'
      ],
    },
    {
      id: 'food_enthusiast',
      title: 'Food Enthusiasts',
      icon: UtensilsCrossed,
      description: 'Passionate foodies who love exploring new cuisines, sharing reviews, and connecting with the culinary community.',
      features: [
        'Discover and explore local eateries',
        'Write reviews and share experiences',
        'Create and share food collections',
        'Connect with other food lovers',
        'Get personalized recommendations'
      ],
    },
    {
      id: 'specialist',
      title: 'Culinary Specialists',
      icon: ChefHat,
      description: 'Professional chefs, caterers, and food specialists offering their services for events and special occasions.',
      features: [
        'Showcase your culinary portfolio',
        'Manage availability and bookings',
        'Set service rates and packages',
        'Build your professional reputation',
        'Connect with clients for events'
      ],
    },
    {
      id: 'itiyum',
      title: 'Itiyum Admins',
      icon: Zap,
      description: 'Platform administrators with full control and oversight of the entire Itiyum ecosystem.',
      features: [
        'Complete platform oversight and management',
        'User and business verification',
        'Analytics and reporting dashboard',
        'Content moderation and quality control',
        'System configuration and settings'
      ],
    },
  ];
}
