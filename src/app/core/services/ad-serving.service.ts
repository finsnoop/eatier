import { isPlatformBrowser } from '@angular/common';
import { merge, timer, Observable, shareReplay, switchMap, timeout, of } from 'rxjs';
import { Injectable, inject, PLATFORM_ID } from '@angular/core';
import { catchError, map } from 'rxjs/operators';

import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';
import { isKnownAdSpace, getAdSpace } from './ad-spaces';

export interface Ad {
  end_date?: string;
  id: string;
  title: string;
  description: string;
  image_url: string;
  video_url?: string;
  cta_text: string;
  cta_url: string;
  cta_type: 'book_now' | 'visit_website' | 'call_now' | 'learn_more' | 'get_deal' | 'view_menu' | 'order_now';
  ad_type: string;
  placement: string;
  impressions: number;
  clicks: number;
  advertiser_id: string;
  advertiser_type: string;
  advertiser_name: string;
  business_name?: string;
  business_id?: string;
  headline?: string;
  body_text?: string;
  phone?: string;
  website?: string;
  tier_name?: string;
  tier_priority?: number;
  rotation_speed_seconds?: number;
  /** Cadence and size of the ad space this ad was sold for, taken from ad_placements. */
  placement_rotation_interval_ms?: number;
  placement_width?: number;
  placement_height?: number;
  placement_position?: string;
}

export interface AdPlacement {
  id: string;
  name: string;
  display_name: string;
  description: string;
  page_location: string;
  position: string;
  width: number;
  height: number;
  tier_id: string;
  tier_name: string;
  price_daily: number;
  price_weekly: number;
  price_monthly: number;
}

export interface AdTier {
  id: string;
  name: string;
  display_name: string;
  description: string;
  base_price_daily: number;
  base_price_weekly: number;
  base_price_monthly: number;
  priority_weight: number;
  rotation_speed_seconds: number;
  supports_video: boolean;
  supports_animation: boolean;
  features: string[];
  placements?: AdPlacement[];
}

@Injectable({
  providedIn: 'root'
})
export class AdServingService {
  private browser = isPlatformBrowser(inject(PLATFORM_ID));
  private http = inject(HttpClient);
  private apiUrl = `${environment.apiUrl}/ads-public`;

  // Cache for ads by placement
  private adsCache = new Map<string, Observable<Ad[]>>();

  // Track which ads have been shown (for impression tracking)
  private shownAds = new Set<string>();

  /**
   * Get ads for a specific placement
   * @param placement The placement ID (e.g., 'homepage_banner', 'sidebar_ad')
   * @param limit Maximum number of ads to fetch
   */
  getAdsByPlacement(placement: string, limit: number = 5): Observable<Ad[]> {
    if (!this.browser || !isKnownAdSpace(placement)) return of([]);
    const key = getAdSpace(placement)!.key;
    const cacheKey = key + ':' + limit;
    if (!this.adsCache.has(cacheKey)) {
      const stream = timer(0, 30000).pipe(
        switchMap(() => this.http.get<{ ads: any[] }>(
          this.apiUrl + '/placements/' + encodeURIComponent(key) + '?limit=' + limit
        ).pipe(
          timeout(10000),
          map(response => this.transformAds(response.ads || [], key)),
          catchError(() => of([] as Ad[]))
        )),
        // Remove expired campaigns between fetches, including on a paused hero.
        switchMap(ads => {
          const now = Date.now();
          const delays = ads.map(ad => Date.parse(ad.end_date || '') - now)
            .filter(ms => ms > 0 && ms <= 30000);
          return merge(of(0), ...delays.map(ms => timer(ms + 1))).pipe(
            map(() => ads.filter(ad => !ad.end_date || Date.parse(ad.end_date) > Date.now()))
          );
        }),
        shareReplay({ bufferSize: 1, refCount: true })
      );
      this.adsCache.set(cacheKey, stream);
    }
    return this.adsCache.get(cacheKey)!;
  }

  private transformAds(ads: any[], placement: string): Ad[] {
    return ads.map(ad => ({
      id: ad.id,
      end_date: ad.end_date,
      title: ad.title,
      description: ad.description || ad.body_text || '',
      image_url: ad.image_url || ad.media_urls?.[0] || '',
      video_url: ad.video_url || ad.video_urls?.[0] || undefined,
      cta_text: ad.call_to_action || 'Learn More',
      cta_url: ad.cta_url || '',
      cta_type: ad.cta_type || 'learn_more',
      ad_type: ad.type || 'promoted',
      placement: placement,
      impressions: ad.impressions || 0,
      clicks: ad.clicks || 0,
      advertiser_id: ad.user_id || '',
      advertiser_type: 'business',
      advertiser_name: ad.business_name || '',
      business_name: ad.business_name,
      business_id: ad.business_id,
      headline: ad.headline,
      body_text: ad.body_text,
      phone: ad.cta_phone || ad.business_phone,
      website: ad.business_website || ad.cta_url,
      tier_name: ad.tier_name,
      tier_priority: ad.tier_priority,
      rotation_speed_seconds: ad.rotation_speed_seconds,
      placement_rotation_interval_ms: ad.placement_rotation_interval_ms,
      placement_width: ad.placement_width,
      placement_height: ad.placement_height,
      placement_position: ad.position
    }));
  }

  /**
   * Track ad impression
   * Called when an ad is displayed to the user
   */
  trackImpression(adId: string, placement?: string): void {
    // Only track each ad impression once per session
    if (this.shownAds.has(adId)) {
      return;
    }

    this.shownAds.add(adId);

    // Track impression via API
    this.http.post<{ success: boolean }>(`${this.apiUrl}/impressions/${adId}`, { placement })
      .pipe(
        catchError(error => {
          console.error('Error tracking impression:', error);
          return of(null);
        })
      )
      .subscribe(result => {
        if (!result?.success) this.shownAds.delete(adId);
      });
  }

  /**
   * Track ad click
   * Called when a user clicks on an ad
   */
  trackClick(adId: string): void {
    this.http.post<{ success: boolean }>(`${this.apiUrl}/clicks/${adId}`, {}, { keepalive: true })
      .pipe(
        catchError(error => {
          console.error('Error tracking click:', error);
          return [];
        })
      )
      .subscribe();
  }

  /**
   * Get all available ad placements
   */
  getAvailablePlacements(): Observable<AdPlacement[]> {
    return this.http.get<{ placements: AdPlacement[] }>(`${this.apiUrl}/placements`)
      .pipe(
        map(response => response.placements),
        catchError(error => {
          console.error('Error fetching placements:', error);
          return [];
        })
      );
  }

  /**
   * Get all ad tiers with pricing
   */
  getAdTiers(): Observable<AdTier[]> {
    return this.http.get<{ tiers: AdTier[] }>(`${this.apiUrl}/tiers`)
      .pipe(
        map(response => response.tiers),
        catchError(error => {
          console.error('Error fetching ad tiers:', error);
          return [];
        })
      );
  }

  /**
   * Clear the shown ads cache
   * Useful when user navigates or session changes
   */
  clearImpressionCache(): void {
    this.shownAds.clear();
  }
}

