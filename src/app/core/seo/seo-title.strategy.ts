import { Injectable, inject } from '@angular/core';
import { RouterStateSnapshot, TitleStrategy } from '@angular/router';

import { SeoConfig, SeoService } from '../services/seo.service';

/**
 * Applies SEO metadata for every navigation. Route definitions can declare
 * `data: { seo: { title, description, ... } }`; the deepest declaration wins.
 * Pages with dynamic content (restaurants, blog posts, specialists) refine it
 * further by calling SeoService.update() once their real data has loaded.
 */
@Injectable({ providedIn: 'root' })
export class SeoTitleStrategy extends TitleStrategy {
  private readonly seo = inject(SeoService);

  /** Paths that must never be indexed (authenticated / transactional areas). */
  private readonly noIndexPrefixes = [
    '/dashboard',
    '/admin',
    '/business',
    '/login',
    '/register',
    '/forgot-password',
    '/reset-password',
    '/checkout',
    '/order-confirmation',
    '/payment',
    '/booking',
    '/messages',
    '/social'
  ];

  override updateTitle(snapshot: RouterStateSnapshot): void {
    const config = this.collectSeoConfig(snapshot);
    const path = this.normalizePath(snapshot.url);
    const isPrivate = this.noIndexPrefixes.some(
      prefix => path === prefix || path.startsWith(`${prefix}/`)
    );

    this.seo.update({
      ...config,
      canonicalPath: path,
      robots: isPrivate ? 'noindex,nofollow' : (config.robots || 'index,follow')
    });
  }

  private collectSeoConfig(snapshot: RouterStateSnapshot): SeoConfig {
    let route = snapshot.root;
    let config: SeoConfig = {};

    while (route?.firstChild) {
      route = route.firstChild;
      const seo = route.data?.['seo'] as SeoConfig | undefined;
      if (seo) {
        config = { ...config, ...seo };
      }
    }

    return config;
  }

  private normalizePath(url: string): string {
    const clean = (url || '/').split('?')[0].split('#')[0];
    return clean || '/';
  }
}
