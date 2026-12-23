import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { Injectable, PLATFORM_ID, inject } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';

export interface SeoConfig {
  /** Page title (without the site suffix). */
  title?: string;
  description?: string;
  keywords?: string;
  /** Root-relative path (e.g. '/restaurants/123') or an absolute URL. */
  canonicalPath?: string;
  /** Absolute image URL used for Open Graph / Twitter cards. */
  image?: string;
  type?: 'website' | 'article' | 'profile';
  /** Robots directive, e.g. 'index,follow' or 'noindex,nofollow'. */
  robots?: string;
  /** schema.org structured data injected into the document head. */
  jsonLd?: object | object[];
}

/**
 * Central SEO service. Manages the document title, meta description,
 * canonical URL, Open Graph / Twitter tags and JSON-LD structured data.
 *
 * All values are derived from real routing + API data; nothing is faked.
 */
@Injectable({ providedIn: 'root' })
export class SeoService {
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);
  private readonly doc = inject(DOCUMENT);
  private readonly platformId = inject(PLATFORM_ID);

  /** Canonical production origin, used when rendering on the server. */
  private readonly siteUrl = 'https://itiyum.com';

  private readonly siteName = 'Itiyum';
  private readonly defaultDescription =
    'Itiyum connects food lovers with restaurants, chefs and culinary specialists. Discover menus, read reviews, book tables and services, and grow your food business.';
  private readonly defaultImagePath = '/assets/images/itiyum-logo.jpeg';
  private readonly twitterHandle = '@itiyum';
  private readonly socialProfiles = [
    'https://x.com/itiyum',
    'https://www.facebook.com/share/1ZSogcT63w/',
    'https://www.instagram.com/itiyum',
    'https://www.tiktok.com/@itiyum',
    'https://www.youtube.com/@Itiyum',
    'https://www.linkedin.com/company/itiyum/'
  ];

  private readonly DEFAULT_JSONLD_ID = 'seo-jsonld-default';
  private readonly PAGE_JSONLD_ID = 'seo-jsonld-page';

  constructor() {
    this.initializeDefaults();
  }

  /** Site-wide defaults, applied once at startup. */
  initializeDefaults(): void {
    const origin = this.origin();
    this.setMeta('name', 'author', this.siteName);
    this.setMeta('name', 'robots', 'index,follow');
    this.setMeta('name', 'theme-color', '#ff8c00');
    this.setMeta('name', 'twitter:site', this.twitterHandle);
    this.setMeta('name', 'twitter:card', 'summary_large_image');
    this.setMeta('property', 'og:site_name', this.siteName);
    this.setMeta('property', 'og:locale', 'en_ZA');
    this.setCanonical('/');

    this.setJsonLd(
      [
        {
          '@context': 'https://schema.org',
          '@type': 'Organization',
          name: this.siteName,
          url: origin,
          logo: this.absoluteUrl(this.defaultImagePath),
          address: {
            '@type': 'PostalAddress',
            streetAddress: 'Beacon Rock, 301, 21 Lighthouse Rd',
            addressLocality: 'Durban',
            addressRegion: 'KwaZulu-Natal',
            postalCode: '4320',
            addressCountry: 'ZA'
          },
          telephone: '+27 31 576 0300',
          email: 'info@itiyum.com',
          sameAs: this.socialProfiles
        },
        {
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          name: this.siteName,
          url: origin
        }
      ],
      this.DEFAULT_JSONLD_ID
    );
  }

  /** Apply page-level SEO. Omitted fields fall back to sensible defaults. */
  update(config: SeoConfig): void {
    const origin = this.origin();
    const fullTitle = config.title ? `${config.title} | ${this.siteName}` : this.siteName;
    const description = config.description || this.defaultDescription;
    const image = config.image ? this.absoluteUrl(config.image) : this.absoluteUrl(this.defaultImagePath);

    this.title.setTitle(fullTitle);

    this.setMeta('name', 'description', description);
    this.setMeta('name', 'robots', config.robots || 'index,follow');
    if (config.keywords) {
      this.setMeta('name', 'keywords', config.keywords);
    } else {
      this.removeMeta('name', 'keywords');
    }

    // Open Graph
    this.setMeta('property', 'og:title', fullTitle);
    this.setMeta('property', 'og:description', description);
    this.setMeta('property', 'og:type', config.type || 'website');
    this.setMeta('property', 'og:url', config.canonicalPath ? this.absoluteUrl(config.canonicalPath) : origin);
    this.setMeta('property', 'og:image', image);

    // Twitter
    this.setMeta('name', 'twitter:title', fullTitle);
    this.setMeta('name', 'twitter:description', description);
    this.setMeta('name', 'twitter:image', image);

    if (config.canonicalPath) {
      this.setCanonical(config.canonicalPath);
    }

    if (config.jsonLd) {
      this.setJsonLd(config.jsonLd, this.PAGE_JSONLD_ID);
    } else {
      this.removeJsonLd(this.PAGE_JSONLD_ID);
    }
  }

  setJsonLd(data: object | object[], id: string = this.PAGE_JSONLD_ID): void {
    const idAttr = 'data-seo-jsonld';
    this.removeJsonLd(id);

    const script = this.doc.createElement('script');
    script.type = 'application/ld+json';
    script.setAttribute('id', id);
    script.setAttribute(idAttr, id);
    script.text = JSON.stringify(data);
    this.doc.head.appendChild(script);
  }

  removeJsonLd(id: string = this.PAGE_JSONLD_ID): void {
    const existing = this.doc.getElementById(id);
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
  }

  private setCanonical(pathOrUrl: string): void {
    const href = this.absoluteUrl(pathOrUrl);
    let link = this.doc.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
    if (!link) {
      link = this.doc.createElement('link');
      link.setAttribute('rel', 'canonical');
      this.doc.head.appendChild(link);
    }
    link.setAttribute('href', href);
  }

  private setMeta(attr: 'name' | 'property', key: string, content: string): void {
    if (!content) {
      this.removeMeta(attr, key);
      return;
    }
    this.meta.updateTag({ [attr]: key, content });
  }

  private removeMeta(attr: 'name' | 'property', key: string): void {
    this.meta.removeTag(`${attr}="${key}"`);
  }

  /** Resolve a path (or absolute URL) against the current origin. */
  absoluteUrl(pathOrUrl: string): string {
    if (!pathOrUrl) return this.origin();
    if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    const path = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
    return `${this.origin()}${path}`;
  }

  origin(): string {
    // During prerender there is no real origin (the builder uses an internal
    // placeholder), so emit the canonical production origin instead.
    if (!isPlatformBrowser(this.platformId)) return this.siteUrl;
    const loc = this.doc.location;
    if (loc && loc.origin && loc.origin !== 'null') return loc.origin;
    return this.siteUrl;
  }
}
