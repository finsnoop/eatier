import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, of } from 'rxjs';
import { catchError, map, shareReplay, tap } from 'rxjs/operators';
import { environment } from '../../../environments/environment';

export interface CatalogCuisine {
  id: number;
  slug: string;
  name: string;
  region: string | null;
  description: string | null;
  sortOrder?: number;
  businessCount?: number;
}

export interface CatalogBusinessType {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  businessCount: number;
}

/** Which page is asking for bands. Thresholds differ; tier names never do. */
export type PriceRangeScope = 'restaurant' | 'specialist';

export interface CatalogPriceRange {
  id: number;
  scope: PriceRangeScope;
  slug: string;
  name: string;
  /** ZAR symbol only: 'R' | 'RR' | 'RRR' | 'RRRR'. Never '$'.
   *  Kept for compatibility, but the UI labels deliberately do NOT lead with the
   *  R-count: a card reading "RR" told a user nothing. */
  symbol: string;
  minAmount: number;
  /** null = open-ended upper bound. */
  maxAmount: number | null;
  currencyCode: string;
  businessCount: number;
}

/**
 * Format a ZAR amount with thousands separators and no trailing ".00".
 *
 * The separator is produced explicitly rather than via toLocaleString, because
 * ICU renders en-ZA with a non-breaking space ("R3 000") in some builds and a
 * comma ("R3,000") in others. Depending on locale data would mean the same price
 * could be displayed two different ways depending on the user's browser, which is
 * precisely the inconsistency this replaced.
 */
export function formatZar(amount: number): string {
  const rounded = Math.round(amount);
  const sign = rounded < 0 ? '-' : '';
  const digits = String(Math.abs(rounded));
  return `${sign}R${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

/**
 * The single price-band label used by every page.
 *
 * Previously the restaurant list offered "Budget ($)" / "Moderate ($$)" and the
 * specialist list offered "R Budget (Under R1,000)" - same idea, two formats, and
 * the restaurant version even used dollars. Both now render identically:
 *
 *   Budget · under R100        Moderate · R100 – R250
 *   Premium · R250 – R500      Luxury · R500 and up
 *
 * Tier names come from the database, so the wording can never drift again.
 */
export function priceBandLabel(band: CatalogPriceRange): string {
  if (band.maxAmount === null) {
    return `${band.name} · ${formatZar(band.minAmount)} and up`;
  }
  if (band.minAmount <= 0) {
    return `${band.name} · under ${formatZar(band.maxAmount)}`;
  }
  return `${band.name} · ${formatZar(band.minAmount)} – ${formatZar(band.maxAmount)}`;
}

/**
 * Compact form for dense UI such as a card badge.
 *
 * Mirrors priceBandLabel's wording exactly, including the "under R100" form for
 * the open-lower-bound tier - printing "R0–R100" on one surface and "under R100"
 * on another is the same inconsistency this replaced.
 * 
 * IMPORTANT: Always uses 'R' (ZAR) prefix, never uses the band.symbol field
 * which might contain legacy values like '$'.
 */
export function priceBandShortLabel(band: CatalogPriceRange): string {
  // Always use formatZar which guarantees 'R' prefix, never band.symbol
  if (band.maxAmount === null) return `${band.name} · ${formatZar(band.minAmount)}+`;
  if (band.minAmount <= 0) return `${band.name} · under ${formatZar(band.maxAmount)}`;
  return `${band.name} · ${formatZar(band.minAmount)}–${formatZar(band.maxAmount)}`;
}

export interface CatalogCountry {
  code: string;
  name: string;
  businessCount: number;
}

/**
 * Reference data for every catalog-backed dropdown.
 *
 * These lists used to be hardcoded arrays in each component, which is how the
 * Cuisine dropdown ended up offering "Fine Dining" (a business type) and how the
 * Price dropdown emitted '$' while the data used 'R' - the two could never
 * compare equal, so the filter always returned nothing.
 *
 * The authoritative data lives in the `cuisines`, `business_types`,
 * `price_range_bands` tables (migration 050). Cached for the session because
 * reference data changes rarely.
 */
@Injectable({ providedIn: 'root' })
export class CatalogService {
  private http = inject(HttpClient);
  private baseUrl = `${environment.apiUrl}/catalog`;

  private cuisines$?: Observable<CatalogCuisine[]>;
  private businessTypes$?: Observable<CatalogBusinessType[]>;
  private priceRanges$?: Observable<CatalogPriceRange[]>;
  private specialistPriceRanges$?: Observable<CatalogPriceRange[]>;
  private countries$?: Observable<CatalogCountry[]>;

  /** All active cuisines, alphabetically within their region. */
  getCuisines(): Observable<CatalogCuisine[]> {
    if (!this.cuisines$) {
      this.cuisines$ = this.http
        .get<{ cuisines: CatalogCuisine[] }>(`${this.baseUrl}/cuisines`)
        .pipe(
          map((r) => r.cuisines ?? []),
          catchError(() => of([] as CatalogCuisine[])),
          shareReplay({ bufferSize: 1, refCount: false })
        );
    }
    return this.cuisines$;
  }

  /** Venue types - deliberately separate from cuisines. */
  getBusinessTypes(): Observable<CatalogBusinessType[]> {
    if (!this.businessTypes$) {
      this.businessTypes$ = this.http
        .get<{ businessTypes: CatalogBusinessType[] }>(`${this.baseUrl}/business-types`)
        .pipe(
          map((r) => r.businessTypes ?? []),
          catchError(() => of([] as CatalogBusinessType[])),
          shareReplay({ bufferSize: 1, refCount: false })
        );
    }
    return this.businessTypes$;
  }

  /**
   * Industry-standard ZAR price bands.
   *
   * Cached per scope: restaurants are classified from the average available menu
   * price, specialists from their entry fee. Previously the specialist list kept
   * its own hardcoded array, so the two pages showed different tiers in different
   * formats even though both claimed to offer a "PRICE RANGE" filter.
   */
  getPriceRanges(scope: PriceRangeScope = 'restaurant'): Observable<CatalogPriceRange[]> {
    const key = scope === 'restaurant' ? 'priceRanges$' : 'specialistPriceRanges$';

    if (!this[key]) {
      this[key] = this.http
        .get<{ priceRanges: CatalogPriceRange[] }>(`${this.baseUrl}/price-ranges`, {
          params: { scope }
        })
        .pipe(
          map((r) => r.priceRanges ?? []),
          catchError(() => of([] as CatalogPriceRange[])),
          shareReplay({ bufferSize: 1, refCount: false })
        );
    }
    return this[key] as Observable<CatalogPriceRange[]>;
  }

  /** Only countries that actually have businesses, so the filter cannot dead-end. */
  getCountries(): Observable<CatalogCountry[]> {
    if (!this.countries$) {
      this.countries$ = this.http
        .get<{ countries: CatalogCountry[] }>(`${this.baseUrl}/countries`)
        .pipe(
          map((r) => r.countries ?? []),
          catchError(() => of([] as CatalogCountry[])),
          shareReplay({ bufferSize: 1, refCount: false })
        );
    }
    return this.countries$;
  }

  /**
   * Group cuisines by region for a `<optgroup>` layout. Preserves the catalog's
   * sort order, and puts uncategorised entries under "Other".
   */
  getCuisinesByRegion(): Observable<{ region: string; cuisines: CatalogCuisine[] }[]> {
    return this.getCuisines().pipe(
      map((cuisines) => {
        const groups = new Map<string, CatalogCuisine[]>();
        for (const c of cuisines) {
          const region = c.region?.trim() || 'Other';
          const bucket = groups.get(region);
          if (bucket) bucket.push(c);
          else groups.set(region, [c]);
        }
        return [...groups.entries()]
          .map(([region, list]) => ({ region, cuisines: list }))
          .sort((a, b) => a.region.localeCompare(b.region));
      })
    );
  }

  /** Resolve a cuisine slug to its display name, e.g. 'thai' -> 'Thai'. */
  cuisineName(slug: string | null | undefined): Observable<string | null> {
    if (!slug) return of(null);
    return this.getCuisines().pipe(
      map((list) => list.find((c) => c.slug === slug)?.name ?? null)
    );
  }
}