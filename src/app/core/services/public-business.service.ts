import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';

/**
 * A cuisine from the relational catalog (GET /api/catalog/cuisines).
 */
export interface BusinessCuisine {
  slug: string;
  name: string;
}

/**
 * One day's opening hours, as returned by /api/businesses.
 *
 * The API sends camelCase with 'HH:MM' times so these drop straight into an
 * <input type="time">. This mirrors the `BusinessHours` shape the owner-facing
 * PUT /api/business-owner/hours accepts, so the value can be round-tripped.
 */
export interface PublicBusinessHour {
  dayOfWeek: number; // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
  openTime: string | null;
  closeTime: string | null;
  isClosed: boolean;
}

export interface PublicBusiness {
  id: string;
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  businessName: string;
  businessType: string;
  slug?: string; // URL-friendly identifier (e.g., 'joes-pizza-kampala')
  /** Legacy slug array, mirrored from business_cuisines by a database trigger. */
  cuisineTypes?: string[];
  /**
   * Catalog-backed cuisines with display names, e.g. [{ slug: 'italian', name: 'Italian' }].
   * Prefer this over `cuisineTypes` when rendering. See migration 050.
   */
  cuisines?: BusinessCuisine[];
  email: string;
  phone: string;
  country: string;
  address: string;
  sustainabilityEthos?: string;
  /**
   * Legacy single open/close window. Nothing in the owner UI writes these columns, so
   * they are normally null - use `hours` to decide whether a business is open.
   */
  opensAt?: string | null;
  closesAt?: string | null;
  /** The per-day hours the owner set in the dashboard. Null when never set. */
  hours?: PublicBusinessHour[] | null;
  /** Denormalised from the reviews table; was selected but dropped by the API mapper. */
  averageRating?: number;
  totalReviews?: number;
  facilities?: string[];
  locationLinks?: string[];
  bio?: string;
  profilePhotos?: string[];
  backgroundImage?: string;
  accountStatus: string;
  /**
   * Industry-standard price tier, derived from menu item prices by the
   * `classify_business_price` trigger (migration 050). Null when the business has
   * no priced menu. Owners cannot set this directly, so two owners cannot
   * disagree about what "expensive" means.
   */
  priceRange?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BusinessListResponse {
  businesses: PublicBusiness[];
  /** Total rows matching the CURRENT filters, not the whole table. */
  total: number;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
}

@Injectable({
  providedIn: 'root'
})
export class PublicBusinessService {
  private http = inject(HttpClient);
  private apiUrl = `${environment.apiUrl}/businesses`;

getBusinesses(params?: {
      page?: number;
      limit?: number;
      type?: string;
      country?: string;
      /** One cuisine slug, or several separated by commas. Filtered server-side. */
      cuisine?: string;
      /** Repeated query-parameter form of `cuisine`. */
      cuisines?: string[];
      /** Industry-standard price tier slug: budget | moderate | premium | luxury. */
      priceRange?: string;
      /** Free-text search over name, description, address, city and cuisine name. */
      search?: string;
    }): Observable<BusinessListResponse> {
      const queryParams = new URLSearchParams();
      if (params) {
        Object.entries(params).forEach(([key, value]) => {
          if (value === undefined || value === null || value === '') return;
          if (Array.isArray(value)) {
            value.forEach((v) => queryParams.append(key, v));
          } else {
            queryParams.append(key, String(value));
          }
        });
      }

    const url = queryParams.toString()
      ? `${this.apiUrl}?${queryParams.toString()}`
      : this.apiUrl;

    return this.http.get<BusinessListResponse>(url);
  }

  getBusinessById(businessId: string): Observable<{ business: PublicBusiness }> {
    return this.http.get<{ business: PublicBusiness }>(`${this.apiUrl}/${businessId}`);
  }
}

