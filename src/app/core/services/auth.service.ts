import {
  AuthResponse,
  BusinessOwner,
  FoodEnthusiast,
  ItiyumAdmin,
  LoginCredentials,
  NormalUser,
  Specialist,
  User,
  UserRegistrationData,
  UserRole,
  UserStatus
} from '../../shared/models/user.model';
import { BehaviorSubject, Observable, EMPTY, throwError } from 'rxjs';
import { Injectable, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { catchError, map, tap } from 'rxjs/operators';

import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = environment.apiUrl;
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  private readonly TOKEN_KEY = 'itiyum_token';
  private readonly REFRESH_TOKEN_KEY = 'itiyum_refresh_token';
  private readonly USER_KEY = 'itiyum_user';
  private readonly REGISTERED_USERS_KEY = 'itiyum_registered_users';

  private currentUserSubject = new BehaviorSubject<User | null>(null);
  private isLoadingSubject = new BehaviorSubject<boolean>(false);

  // Signals for reactive state management
  private _currentUser = signal<User | null>(null);
  private _isAuthenticated = signal<boolean>(false);
  private _isLoading = signal<boolean>(false);

  // Public computed signals
  public currentUser = this._currentUser.asReadonly();
  public isAuthenticated = this._isAuthenticated.asReadonly();
  public isLoading = this._isLoading.asReadonly();
  public userRole = computed(() => this._currentUser()?.role || null);
  public isItiyumAdmin = computed(() => this._currentUser()?.role === UserRole.EATIER);
  public isBusinessOwner = computed(() => this._currentUser()?.role === UserRole.BUSINESS);
  public isFoodEnthusiast = computed(() => this._currentUser()?.role === UserRole.FOOD_ENTHUSIAST);
  public isNormalUser = computed(() => this._currentUser()?.role === UserRole.NORMAL_USER);
  public isSpecialist = computed(() => this._currentUser()?.role === UserRole.SPECIALIST);

  // Observable streams for components that need them
  public currentUser$ = this.currentUserSubject.asObservable();
  public isLoading$ = this.isLoadingSubject.asObservable();

  constructor() {
    this.initializeAuth();
    localStorage.removeItem(this.REGISTERED_USERS_KEY);
  }

  /**
   * SECURITY: the session lives only in httpOnly cookies set by the API, which page
   * scripts cannot read. Nothing token-like is kept in localStorage any more; only the
   * non-sensitive profile is cached so the UI can render immediately. The session is
   * then confirmed with the server (this also picks up OAuth sign-ins, which only set
   * the cookie).
   */
  private initializeAuth(): void {
    if (!this.isBrowser) return;

    // Purge tokens stored by earlier versions of the app
    localStorage.removeItem(this.TOKEN_KEY);
    localStorage.removeItem(this.REFRESH_TOKEN_KEY);
    localStorage.removeItem('auth_token');
    localStorage.removeItem('token');

    const userJson = localStorage.getItem(this.USER_KEY);
    if (userJson) {
      try {
        this.setCurrentUser(this.transformBackendUserToFrontend(JSON.parse(userJson)));
      } catch (error) {
        this.clearAuthData();
      }
    }

    this.http.post<AuthResponse>(`${this.apiUrl}/auth/refresh`, {}, { withCredentials: true }).subscribe({
      next: (response) => this.handleAuthSuccess(response),
      error: (err) => {
        // Only a definite "not signed in" clears the cached profile; network errors don't.
        if (err?.status === 401 || err?.status === 403) {
          this.clearAuthData();
          this.setCurrentUser(null);
        }
      }
    });
  }

  // Load registered users from localStorage
  login(credentials: LoginCredentials): Observable<AuthResponse> {
    this.setLoading(true);

    // Call actual backend API
    return this.http.post<AuthResponse>(`${this.apiUrl}/auth/login`, credentials, {
      withCredentials: true // Include cookies for HTTP-only cookie handling
    }).pipe(
      tap(response => {
        this.handleAuthSuccess(response);
      }),
      catchError(error => {
        this.setLoading(false);
        const errorMessage = error.error?.error || error.error?.message || 'Login failed. Please try again.';
        return throwError(() => new Error(errorMessage));
      }),
      tap(() => this.setLoading(false))
    );
  }

  register(registrationData: UserRegistrationData): Observable<AuthResponse> {
    this.setLoading(true);

    // Call actual backend API
    return this.http.post<AuthResponse>(`${this.apiUrl}/auth/register`, registrationData, {
      withCredentials: true // Include cookies for HTTP-only cookie handling
    }).pipe(
      tap(response => {
        this.handleAuthSuccess(response);
      }),
      catchError(error => {
        this.setLoading(false);
        const errorMessage = error.error?.error || error.error?.message || 'Registration failed. Please try again.';
        return throwError(() => new Error(errorMessage));
      }),
      tap(() => this.setLoading(false))
    );
  }

  // Social Login Method
  loginWithSocialProvider(provider: 'google' | 'facebook' | 'microsoft' | 'apple' | 'twitter' | 'linkedin' | 'github' | 'instagram'): Observable<AuthResponse> {
    window.location.assign(this.apiUrl + '/auth/' + provider);
    return EMPTY;
  }

  logout(): void {
    this.http.post(this.apiUrl + '/auth/logout', {}, {withCredentials:true}).subscribe({error: () => {}});

    this.clearAuthData();
    this.setCurrentUser(null);
  }

  refreshToken(): Observable<AuthResponse> {
    // Call actual backend API - refresh token is in HTTP-only cookie
    return this.http.post<AuthResponse>(`${this.apiUrl}/auth/refresh`, {}, {
      withCredentials: true // Include cookies for HTTP-only cookie handling
    }).pipe(
      tap(response => {
        this.handleAuthSuccess(response);
      }),
      catchError(error => {
        console.error('Token refresh failed:', error);
        this.logout();
        return throwError(() => new Error('Session expired. Please login again.'));
      })
    );
  }

  forgotPassword(email: string): Observable<{ message?: string }> {
    return this.http.post<{ message?: string }>(
      `${this.apiUrl}/auth/forgot-password`,
      { email },
      { withCredentials: true }
    ).pipe(
      catchError(error => {
        const errorMessage = error.error?.error || error.error?.message || 'Something went wrong. Please try again.';
        return throwError(() => new Error(errorMessage));
      })
    );
  }

  resetPassword(token: string, password: string): Observable<{ message?: string }> {
    return this.http.post<{ message?: string }>(
      `${this.apiUrl}/auth/reset-password`,
      { token, password },
      { withCredentials: true }
    ).pipe(
      catchError(error => {
        const errorMessage = error.error?.error || error.error?.message || 'Failed to reset password. Please try again.';
        return throwError(() => new Error(errorMessage));
      })
    );
  }

  hasPermission(permission: string): boolean {
    const user = this._currentUser();
    if (!user) return false;

    // Define role-based permissions
    const rolePermissions: Record<UserRole, string[]> = {
      [UserRole.EATIER]: ['*'], // Itiyum admin has all permissions
      [UserRole.BUSINESS]: [
        'restaurant.create',
        'restaurant.update',
        'restaurant.delete',
        'menu.create',
        'menu.update',
        'menu.delete',
        'analytics.view',
        'subscription.manage',
        'reviews.respond',
        'business.profile.manage',
        'business.insights.view'
      ],
      [UserRole.FOOD_ENTHUSIAST]: [
        'restaurant.view',
        'restaurant.search',
        'restaurant.explore',
        'review.create',
        'review.update',
        'review.delete',
        'review.feature',
        'favorite.manage',
        'social.follow',
        'social.share',
        'badges.earn',
        'goals.set'
      ],
      [UserRole.NORMAL_USER]: [
        'restaurant.view',
        'restaurant.search',
        'restaurant.nearby',
        'review.create',
        'review.view',
        'favorite.manage',
        'orders.place',
        'addresses.save'
      ],
      [UserRole.SPECIALIST]: [
        'restaurant.view',
        'restaurant.search',
        'profile.manage',
        'services.advertise',
        'booking.manage',
        'portfolio.manage',
        'pricing.set',
        'availability.manage',
        'verification.submit'
      ]
    };

    const userPermissions = rolePermissions[user.role] || [];
    return userPermissions.includes('*') || userPermissions.includes(permission);
  }

  /**
   * Resolve the ad-management route for a role. Used by the global
   * "Advertise Now" entry point so users always land on their own ads page.
   */
  getAdsRouteForRole(role?: string | null): string {
    switch (role) {
      case UserRole.SPECIALIST:
        return '/dashboard/specialist/ads';
      case UserRole.BUSINESS:
        return '/dashboard/business/ads';
      case UserRole.FOOD_ENTHUSIAST:
        return '/dashboard/food-enthusiast/overview';
      case UserRole.EATIER:
        return '/admin/ads';
      case UserRole.NORMAL_USER:
      default:
        return '/dashboard/user/overview';
    }
  }

  canAccessRoute(route: string): boolean {
    const user = this._currentUser();
    if (!user) return false;

    // Define route access rules
    const routeAccess: Record<string, UserRole[]> = {
      '/admin': [UserRole.EATIER],
      '/dashboard/business': [UserRole.BUSINESS],
      '/dashboard/food-enthusiast': [UserRole.FOOD_ENTHUSIAST],
      '/dashboard/user': [UserRole.NORMAL_USER],
      '/dashboard/specialist': [UserRole.SPECIALIST],
      '/restaurants': [UserRole.FOOD_ENTHUSIAST, UserRole.NORMAL_USER, UserRole.BUSINESS, UserRole.SPECIALIST],
      '/analytics': [UserRole.BUSINESS, UserRole.EATIER],
      '/subscription': [UserRole.BUSINESS],
      '/explore': [UserRole.FOOD_ENTHUSIAST, UserRole.NORMAL_USER],
      '/services': [UserRole.SPECIALIST],
      '/bookings': [UserRole.SPECIALIST, UserRole.NORMAL_USER, UserRole.FOOD_ENTHUSIAST]
    };

    const path = route.split(/[?#]/)[0];
    if (/^\/dashboard\/(user|food-enthusiast)\/ads(?:\/|$)/.test(path)) return false;
    const base = Object.keys(routeAccess).find(prefix => path === prefix || path.startsWith(prefix + '/'));
    const allowedRoles = base && routeAccess[base];
    return allowedRoles ? allowedRoles.includes(user.role) : true;
  }

  private handleAuthSuccess(response: AuthResponse): void {
    // Tokens are carried by httpOnly cookies set by the API; they are never stored here.

    // Transform backend response to proper frontend User type
    const transformedUser = this.transformBackendUserToFrontend(response.user);

    // Store user information
    localStorage.setItem(this.USER_KEY, JSON.stringify(transformedUser));

    // Store user_id and user_email separately for payment and other services
    localStorage.setItem('user_id', transformedUser.id);
    localStorage.setItem('user_email', transformedUser.email);

    // Update current user state
    this.setCurrentUser(transformedUser);

  }

  /**
   * Transform backend user response to proper frontend User type
   * The backend returns a flat user object, we need to transform it to the proper typed structure
   */
  private transformBackendUserToFrontend(backendUser: any): User {
    const baseUser = {
      id: backendUser.id,
      email: backendUser.email,
      firstName: backendUser.firstName || backendUser.first_name || '',
      lastName: backendUser.lastName || backendUser.last_name || '',
      phone: backendUser.phone,
      avatar: backendUser.profilePhoto || backendUser.avatar || backendUser.avatar_url,
      status: this.mapAccountStatus(backendUser.accountStatus || backendUser.account_status),
      createdAt: backendUser.createdAt ? new Date(backendUser.createdAt) : new Date(),
      updatedAt: backendUser.updatedAt ? new Date(backendUser.updatedAt) : new Date(),
      emailVerified: backendUser.emailVerified ?? true,
      phoneVerified: backendUser.phoneVerified ?? false
    };

    // Normalize role string to UserRole enum
    const role = this.normalizeRole(backendUser.role);

    switch (role) {
      case UserRole.EATIER:
        return {
          ...baseUser,
          role: UserRole.EATIER,
          permissions: backendUser.permissions || ['*'],
          managedAccounts: backendUser.managedAccounts || {
            totalBusinesses: 0,
            totalUsers: 0,
            totalSpecialists: 0,
            pendingVerifications: 0
          },
          systemAccess: backendUser.systemAccess || {
            canManageUsers: true,
            canManageBusinesses: true,
            canManageContent: true,
            canViewAnalytics: true,
            canManageSubscriptions: true
          }
        } as ItiyumAdmin;

      case UserRole.BUSINESS:
        return {
          ...baseUser,
          role: UserRole.BUSINESS,
          businessId: backendUser.businessId,
          businessName: backendUser.businessName || '',
          businessType: backendUser.businessType || 'restaurant',
          subscriptionStatus: backendUser.subscriptionStatus || 'trial',
          businessVerified: backendUser.businessVerified || false,
          businessProfile: backendUser.businessProfile || {
            description: '',
            cuisine: [],
            priceRange: 'moderate',
            location: {
              address: '',
              city: '',
              state: '',
              country: ''
            },
            operatingHours: {},
            contact: {
              phone: ''
            },
            amenities: [],
            photos: []
          },
          menuManagement: backendUser.menuManagement || {
            hasDigitalMenu: false,
            menuCategories: [],
            totalItems: 0
          },
          analytics: backendUser.analytics || {
            totalReviews: 0,
            averageRating: 0,
            monthlyViews: 0,
            favoriteCount: 0
          }
        } as BusinessOwner;

      case UserRole.FOOD_ENTHUSIAST:
        return {
          ...baseUser,
          role: UserRole.FOOD_ENTHUSIAST,
          enthusiastProfile: backendUser.enthusiastProfile || {
            bio: '',
            expertise: [],
            yearsOfExperience: 0,
            certifications: []
          },
          preferences: backendUser.preferences || {
            cuisineTypes: [],
            dietaryRestrictions: [],
            priceRange: 'moderate',
            adventurousness: 'moderate'
          },
          activity: backendUser.activity || {
            favoriteRestaurants: [],
            reviewCount: 0,
            averageRating: 0,
            photosShared: 0,
            followersCount: 0,
            followingCount: 0,
            badgesEarned: []
          },
          reviewingStats: backendUser.reviewingStats || {
            totalReviews: 0,
            helpfulVotes: 0,
            featuredReviews: 0,
            reviewerRank: 'newcomer'
          },
          explorationGoals: backendUser.explorationGoals || {
            cuisinesToTry: [],
            restaurantsWishlist: [],
            monthlyGoal: 5
          }
        } as FoodEnthusiast;

      case UserRole.SPECIALIST:
        return {
          ...baseUser,
          role: UserRole.SPECIALIST,
          specialistType: backendUser.specialistType || 'chef',
          professionalProfile: backendUser.professionalProfile || {
            title: '',
            bio: '',
            specialties: [],
            experience: 0,
            certifications: [],
            languages: ['English'],
            skills: []
          },
          services: backendUser.services || {
            privateChef: false,
            eventCatering: false,
            consultations: false,
            classes: false,
            substituteCoverage: false,
            specialEvents: false
          },
          pricing: backendUser.pricing || {},
          availability: backendUser.availability || {
            days: [],
            hours: { start: '09:00', end: '18:00' },
            advanceNotice: 2,
            maxBookingsPerWeek: 10
          },
          serviceArea: backendUser.serviceArea || {
            radius: 25,
            location: {
              city: '',
              state: '',
              country: ''
            },
            willingToTravel: true
          },
          portfolio: backendUser.portfolio || {
            images: [],
            videos: [],
            description: '',
            testimonials: []
          },
          businessMetrics: backendUser.businessMetrics || {
            rating: 0,
            reviewCount: 0,
            bookingCount: 0,
            repeatClientRate: 0,
            responseTime: 24
          },
          verification: backendUser.verification || {
            identityVerified: false,
            backgroundCheckPassed: false,
            insuranceVerified: false,
            certificationVerified: false
          }
        } as Specialist;

      case UserRole.NORMAL_USER:
      default:
        return {
          ...baseUser,
          role: UserRole.NORMAL_USER,
          preferences: backendUser.preferences || {
            cuisineTypes: [],
            dietaryRestrictions: [],
            priceRange: 'moderate',
            maxDistance: 10
          },
          activity: backendUser.activity || {
            favoriteRestaurants: [],
            recentSearches: [],
            reviewCount: 0,
            ordersCount: 0
          },
          quickAccess: backendUser.quickAccess || {
            frequentOrders: [],
            savedAddresses: []
          }
        } as NormalUser;
    }
  }

  /**
   * Map backend account status to UserStatus enum
   */
  private mapAccountStatus(status: string): UserStatus {
    switch (status?.toLowerCase()) {
      case 'active': return UserStatus.ACTIVE;
      case 'inactive': return UserStatus.INACTIVE;
      case 'suspended': return UserStatus.SUSPENDED;
      case 'pending_verification': return UserStatus.PENDING_VERIFICATION;
      default: return UserStatus.ACTIVE;
    }
  }

  /**
   * Normalize role string from backend to UserRole enum
   */
  private normalizeRole(role: string): UserRole {
    if (!role) return UserRole.NORMAL_USER;

    const normalizedRole = role.toLowerCase().replace(/\s+/g, '_');

    switch (normalizedRole) {
      case 'itiyum_admin':
      case 'eatier':
      case 'admin':
        return UserRole.EATIER;
      case 'business_owner':
      case 'business':
        return UserRole.BUSINESS;
      case 'food_enthusiast':
        return UserRole.FOOD_ENTHUSIAST;
      case 'specialist':
      case 'chef':
        return UserRole.SPECIALIST;
      case 'normal_user':
      case 'user':
      default:
        return UserRole.NORMAL_USER;
    }
  }

  private clearAuthData(): void {
    localStorage.removeItem(this.TOKEN_KEY);
    localStorage.removeItem(this.REFRESH_TOKEN_KEY);
    localStorage.removeItem(this.USER_KEY);
    // Also remove compatibility keys
    localStorage.removeItem('auth_token');
    localStorage.removeItem('user_id');
    localStorage.removeItem('itiyum_active_business'); // selected venue belongs to this session's owner
    localStorage.removeItem('user_email');
  }

  private setCurrentUser(user: User | null): void {
    this._currentUser.set(user);
    this._isAuthenticated.set(!!user);
    this.currentUserSubject.next(user);
  }

  private setLoading(loading: boolean): void {
    this._isLoading.set(loading);
    this.isLoadingSubject.next(loading);
  }

}
