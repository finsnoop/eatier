import { Router } from '@angular/router';
import { Component, output, Directive, ElementRef, Input, OnChanges, OnDestroy, inject } from '@angular/core';
import { Ad, AdServingService } from '../../../core/services/ad-serving.service';
import { getAdSpace } from '../../../core/services/ad-spaces';

export function destination(ad: Partial<Ad>): string | null {
  if (ad.cta_type === 'call_now' && ad.phone && /^[+0-9 ()-]+$/.test(ad.phone)) return 'tel:' + ad.phone;
  const link = (ad.cta_url || ad.website || '').trim();
  try {
    const url = new URL(link, 'https://preview.invalid');
    if (link.startsWith('/') && url.origin === 'https://preview.invalid') return link;
    if (/^https?:\/\//i.test(link)) return url.href;
  } catch { /* No usable destination. */ }
  return null;
}

@Directive({ selector: '[viewedAd]', standalone: true })
export class ViewedAdDirective implements OnChanges, OnDestroy {
  @Input() viewedAd?: Ad | null;
  private host = inject(ElementRef);
  private service = inject(AdServingService);
  private observer?: IntersectionObserver;
  private timer?: ReturnType<typeof setTimeout>;
  private visible = false;
  private schedule = () => {
    clearTimeout(this.timer);
    const ad = this.viewedAd;
    if (this.visible && !document.hidden && ad) {
      this.timer = setTimeout(() => {
        if (!ad.end_date || Date.parse(ad.end_date) > Date.now()) {
          this.service.trackImpression(ad.id, ad.placement);
        }
      }, 1000);
    }
  };

  ngOnChanges() {
    this.ngOnDestroy();
    if (!this.viewedAd || typeof IntersectionObserver === 'undefined') return;
    document.addEventListener('visibilitychange', this.schedule);
    this.observer = new IntersectionObserver(([entry]) => {
      this.visible = entry.intersectionRatio >= 0.5;
      this.schedule();
    }, { threshold: 0.5 });
    this.observer.observe(this.host.nativeElement);
  }

  ngOnDestroy() {
    this.visible = false;
    clearTimeout(this.timer);
    this.observer?.disconnect();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.schedule);
  }
}

@Component({
  selector: 'app-creative',
  standalone: true,
  templateUrl: './creative.component.html',
  styleUrl: './creative.component.scss'
})
export class CreativeComponent {
  @Input({ required: true }) placement!: string;
  @Input() ad: Partial<Ad> = {};
  @Input() preview = false;
  readonly videoStarted = output<void>();

  sizeImage(image: HTMLImageElement) {
    image.hidden = false;
    const space = this.space;
    image.classList.toggle('artwork', !!space &&
      image.naturalWidth * space.height === image.naturalHeight * space.width);
  }
  private service = inject(AdServingService);
  get space() { return getAdSpace(this.placement); }
  get link() { return this.preview ? null : destination(this.ad); }
  private router = inject(Router);

  click(event: MouseEvent) {
    const link = this.link;
    if (!link || !this.ad.id || event.defaultPrevented) return;
    this.service.trackClick(this.ad.id);
    // Leave modifier clicks, phone links and external destinations to the browser.
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const url = new URL(link, document.baseURI);
    if (url.origin !== location.origin || /^\/(api|assets|uploads)\//.test(url.pathname)) return;
    event.preventDefault();
    void this.router.navigateByUrl(url.pathname + url.search + url.hash);
  }
}
