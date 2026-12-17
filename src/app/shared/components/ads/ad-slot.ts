import { Directive, Input, OnInit, PLATFORM_ID, inject, signal, DestroyRef } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Ad, AdServingService } from '../../../core/services/ad-serving.service';
import { getAdSpace } from '../../../core/services/ad-spaces';

@Directive()
export abstract class AdSlot implements OnInit {
  @Input() placement = '';
  @Input() limit = 5;
  @Input() rotationInterval = 8000;
  @Input() autoRotate = true;
  @Input() lane = 0;
  readonly current = signal<Ad | undefined>(undefined);
  private service = inject(AdServingService);
  private platform = inject(PLATFORM_ID);
  private destroy = inject(DestroyRef);
  private timer?: ReturnType<typeof setTimeout>;

  ngOnInit() {
    if (!isPlatformBrowser(this.platform)) return;
    this.destroy.onDestroy(() => clearTimeout(this.timer));
    this.service.getAdsByPlacement(this.placement, this.limit)
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe(ads => {
        // Split repeated slots into disjoint pools even when their timers drift.
        const pool = ads.filter((_, i) => !this.lane || i % 2 === this.lane - 1);
        const show = (index: number) => {
          clearTimeout(this.timer);
          const ad = pool[index];
          this.current.set(ad);
          if (!ad || !this.autoRotate || pool.length < 2) return;
          const cadence = Number(ad.placement_rotation_interval_ms) ||
            getAdSpace(this.placement)?.rotationIntervalMs || this.rotationInterval;
          this.timer = setTimeout(() => {
            show(document.hidden ? index : (index + 1) % pool.length);
          }, Math.max(1000, cadence));
        };
        const active = pool.findIndex(ad => ad.id === this.current()?.id);
        show(active < 0 ? 0 : (active + 1) % pool.length);
      });
  }
}
