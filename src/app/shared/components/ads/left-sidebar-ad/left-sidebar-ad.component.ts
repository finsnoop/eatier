import { Ad, AdServingService } from '../../../../core/services/ad-serving.service';
import { Component, Input, OnDestroy, OnInit, PLATFORM_ID, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { LucideAngularModule, Megaphone, Sparkles } from 'lucide-angular';
import { Subscription, interval } from 'rxjs';
import { getAdSpace } from '../../../../core/services/ad-spaces';

import { CommonModule, isPlatformBrowser } from '@angular/common';

// The space this component renders is defined once in the ad-space registry, so the
// placement it requests can never drift from the placement the campaign form sells.
const LEFT_SPACE = getAdSpace('sidebar_left')!;

@Component({
  selector: 'app-left-sidebar-ad',
  standalone: true,
  imports: [CommonModule, RouterLink, LucideAngularModule],
  templateUrl: './left-sidebar-ad.component.html',
  styleUrls: ['./left-sidebar-ad.component.scss']
})
export class LeftSidebarAdComponent implements OnInit, OnDestroy {
  readonly Megaphone = Megaphone;
  readonly Sparkles = Sparkles;
  @Input() placement: string = LEFT_SPACE.key;
  @Input() autoRotate: boolean = true; // Enable auto-rotation for standard ads
  @Input() rotationInterval: number = LEFT_SPACE.rotationIntervalMs; // 5 seconds (fast rotation for standard)
  @Input() limit: number = 5; // Show 5 ads stacked

  private adService = inject(AdServingService);
  private platformId = inject(PLATFORM_ID);
  private router = inject(Router);

  ads = signal<Ad[]>([]);
  currentAdIndex = signal<number>(0);
  currentAd = signal<Ad | null>(null);
  isTransitioning = signal<boolean>(false);

  private adsSubscription?: Subscription;
  private rotationSubscription?: Subscription;
  private activeRotationInterval: number = LEFT_SPACE.rotationIntervalMs;

  ngOnInit(): void {
    this.activeRotationInterval = this.rotationInterval;
    this.loadAds();

    if (this.autoRotate) {
      this.startRotation();
    }
  }

  // No placeholder ads - show empty state when no real ads exist
  hasNoAds = signal<boolean>(false);

  ngOnDestroy(): void {
    this.adsSubscription?.unsubscribe();
    this.rotationSubscription?.unsubscribe();
  }

  private loadAds(): void {
    this.adsSubscription = this.adService.getAdsByPlacement(this.placement, this.limit)
      .subscribe(ads => {
        if (ads.length > 0) {
          this.ads.set(ads);
          this.currentAd.set(ads[0]);
          this.trackImpression(ads[0].id);
          this.hasNoAds.set(false);
          this.applyPlacementCadence(ads[0]);
        } else {
          this.ads.set([]);
          this.currentAd.set(null);
          this.hasNoAds.set(true);
        }
      });
  }

  // The ad space a campaign was sold for carries its own rotation cadence in
  // ad_placements.rotation_interval_ms (left column = 5000ms). Honour it rather than
  // trusting the hardcoded default, so the two columns keep their distinct rhythm.
  private applyPlacementCadence(ad: Ad): void {
    const placementMs = ad.placement_rotation_interval_ms;
    if (!placementMs || placementMs <= 0 || placementMs === this.activeRotationInterval) return;

    this.activeRotationInterval = placementMs;
    if (this.autoRotate) {
      this.startRotation();
    }
  }

  private startRotation(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.rotationSubscription?.unsubscribe();
    this.rotationSubscription = interval(this.activeRotationInterval).subscribe(() => {
      this.nextAd();
    });
  }

  nextAd(): void {
    const ads = this.ads();
    if (ads.length === 0) return;

    this.isTransitioning.set(true);

    setTimeout(() => {
      const nextIndex = (this.currentAdIndex() + 1) % ads.length;
      this.currentAdIndex.set(nextIndex);
      this.currentAd.set(ads[nextIndex]);
      this.trackImpression(ads[nextIndex].id);

      setTimeout(() => {
        this.isTransitioning.set(false);
      }, 50);
    }, 500);
  }

  onAdClick(ad: Ad): void {
    this.adService.trackClick(ad.id);
    this.handleCtaAction(ad);
  }

  private handleCtaAction(ad: Ad): void {
    switch (ad.cta_type) {
      case 'book_now':
        if (ad.business_id) {
          this.router.navigate(['/restaurants', ad.business_id], { queryParams: { action: 'book' } });
        }
        break;
      case 'view_menu':
        if (ad.business_id) {
          this.router.navigate(['/restaurants', ad.business_id], { queryParams: { tab: 'menu' } });
        }
        break;
      case 'call_now':
        if (ad.phone) {
          window.location.href = `tel:${ad.phone}`;
        } else if (ad.business_id) {
          this.router.navigate(['/restaurants', ad.business_id], { queryParams: { tab: 'contact' } });
        }
        break;
      case 'visit_website':
        if (ad.website) {
          window.open(ad.website, '_blank', 'noopener,noreferrer');
        } else if (ad.cta_url) {
          window.open(ad.cta_url, '_blank', 'noopener,noreferrer');
        } else if (ad.business_id) {
          this.router.navigate(['/restaurants', ad.business_id]);
        }
        break;
      case 'get_deal':
      case 'order_now':
        if (ad.cta_url) {
          window.open(ad.cta_url, '_blank', 'noopener,noreferrer');
        } else if (ad.business_id) {
          this.router.navigate(['/restaurants', ad.business_id], { queryParams: { action: 'order' } });
        }
        break;
      default:
        if (ad.cta_url) {
          window.open(ad.cta_url, '_blank', 'noopener,noreferrer');
        } else if (ad.business_id) {
          this.router.navigate(['/restaurants', ad.business_id]);
        }
        break;
    }
  }

  private trackImpression(adId: string): void {
    this.adService.trackImpression(adId);
  }
}

