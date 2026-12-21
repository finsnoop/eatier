import { AuthGuard, GuestGuard, RoleGuard } from './core/guards/auth.guard';
import { RoleRedirectGuard } from './core/guards/role-redirect.guard';

import { LayoutComponent } from './core/layout.component';
import { Routes } from '@angular/router';

export const routes: Routes = [
    // Public routes with layout
    {
        path: '',
        component: LayoutComponent,
        children: [
            { path: '', redirectTo: 'about', pathMatch: 'full' },
            {
                path: 'about',
                loadComponent: () => import('./pages/about/about.component').then(m => m.AboutComponent),
                data: { seo: { title: 'About Us', description: 'Learn how Itiyum connects restaurants, chefs, culinary specialists and food lovers on one platform — and how you can grow with us.' } }
            },
            {
                path: 'grow',
                loadComponent: () => import('./pages/grow/grow.component').then(m => m.GrowComponent),
                data: { seo: { title: 'Advertise & Grow', description: 'Advertise your restaurant, service or brand on Itiyum. Choose from Basic to Featured tiers, target diners by region, and track real performance.' } }
            },
            {
                path: 'help',
                loadComponent: () => import('./pages/help-centre/help-centre.component').then(m => m.HelpCentreComponent),
                data: { seo: { title: 'Help Centre', description: 'Answers to common questions about accounts, bookings, menus, advertising and using the Itiyum platform.' } }
            },
            {
                path: 'feedback',
                loadComponent: () => import('./pages/feedback/feedback.component').then(m => m.FeedbackComponent),
                data: { seo: { title: 'Send Feedback', description: 'Share your feedback and help us improve the Itiyum experience for restaurants and diners.' } }
            },
            {
                path: 'community',
                loadComponent: () => import('./pages/community/community.component').then(m => m.CommunityComponent),
                data: { seo: { title: 'Community', description: 'Join the Itiyum community — discover posts, trending topics and featured chefs from across the food world.' } }
            },
            {
                path: 'faqs',
                loadComponent: () => import('./pages/faqs/faqs.component').then(m => m.FaqsComponent),
                data: { seo: { title: 'FAQs', description: 'Frequently asked questions about Itiyum accounts, restaurants, specialists, bookings and advertising.' } }
            },
            { path: 'legal/terms', loadComponent: () => import('./pages/legal/legal.component').then(m => m.LegalComponent), data: { page: 'terms', seo: { title: 'Terms of Service', description: 'The terms and conditions governing your use of the Itiyum platform.' } } },
            { path: 'legal/privacy', loadComponent: () => import('./pages/legal/legal.component').then(m => m.LegalComponent), data: { page: 'privacy', seo: { title: 'Privacy Policy', description: 'How Itiyum collects, uses and protects your personal information.' } } },
            { path: 'legal/cookies', loadComponent: () => import('./pages/legal/legal.component').then(m => m.LegalComponent), data: { page: 'cookies', seo: { title: 'Cookie Policy', description: 'How Itiyum uses cookies and similar technologies on the platform.' } } },
            { path: 'legal', redirectTo: 'legal/terms', pathMatch: 'full' },
            {
                path: 'careers',
                loadComponent: () => import('./pages/careers/careers.component').then(m => m.CareersComponent),
                data: { seo: { title: 'Careers', description: 'Build the future of food with Itiyum. Explore open roles and join our team.' } }
            },
            {
                path: 'accessibility',
                loadComponent: () => import('./pages/accessibility/accessibility.component').then(m => m.AccessibilityComponent),
                data: { seo: { title: 'Accessibility', description: 'Itiyum is committed to making food discovery accessible to everyone. Read our accessibility statement.' } }
            },
            {
                path: 'contact',
                loadComponent: () => import('./pages/contact/contact.component').then(m => m.ContactComponent),
                data: { seo: { title: 'Contact Us', description: 'Get in touch with the Itiyum team for support, partnerships and enquiries.' } }
            },
            {
                path: 'system-status',
                loadComponent: () => import('./pages/system-status/system-status.component').then(m => m.SystemStatusComponent),
                data: { seo: { title: 'System Status', description: 'Live availability and health of Itiyum platform services.' } }
            },

            // Public restaurant discovery
            {
                path: 'restaurants',
                loadComponent: () => import('./pages/restaurants/restaurant-list/restaurant-list.component').then(m => m.RestaurantListComponent),
                data: { seo: { title: 'Discover Restaurants', description: 'Browse restaurants on Itiyum — explore menus, cuisines, prices and reviews, and find your next meal.' } }
            },
            {
                path: 'restaurants/:id',
                loadComponent: () => import('./pages/restaurants/restaurant-detail/restaurant-detail.component').then(m => m.RestaurantDetailComponent),
                data: { seo: { title: 'Restaurant', description: 'View the menu, hours, location and reviews for this restaurant on Itiyum.' } }
            },

            // Checkout (requires authentication)
            {
                path: 'checkout/:cartId',
                loadComponent: () => import('./pages/checkout/checkout.component').then(m => m.CheckoutComponent)
            },

            // Order confirmation
            {
                path: 'order-confirmation/:orderId',
                loadComponent: () => import('./pages/checkout/order-confirmation/order-confirmation.component').then(m => m.OrderConfirmationComponent)
            },

            // Public specialist discovery
            {
                path: 'specialists',
                loadComponent: () => import('./pages/specialists/specialist-list/specialist-list.component').then(m => m.SpecialistListComponent),
                data: { seo: { title: 'Find Culinary Specialists', description: 'Hire chefs, caterers and culinary specialists on Itiyum. Compare services, prices and reviews for your next event.' } }
            },
            {
                path: 'specialists/:id',
                loadComponent: () => import('./pages/specialists/specialist-detail/specialist-detail.component').then(m => m.SpecialistDetailComponent),
                data: { seo: { title: 'Culinary Specialist', description: 'View services, availability, pricing and reviews for this culinary specialist on Itiyum.' } }
            },

            // Public blog routes
            {
                path: 'blog',
                loadComponent: () => import('./pages/blog/blog-list/blog-list.component').then(m => m.BlogListComponent),
                data: { seo: { title: 'Food Stories & Insights', description: 'Read the latest food stories, guides and insights from the Itiyum editorial team.' } }
            },
            {
                path: 'blog/:slug',
                loadComponent: () => import('./pages/blog/blog-post/blog-post.component').then(m => m.BlogPostComponent),
                data: { seo: { title: 'Article', description: 'Read this article on the Itiyum blog.' } }
            },

            // Pricing/Subscription page
            {
                path: 'pricing',
                loadComponent: () => import('./pages/subscribe/subscribe.component').then(m => m.SubscribeComponent),
                data: { seo: { title: 'Pricing & Plans', description: 'Compare Itiyum plans for restaurants, specialists and users. Choose the features and advertising budget that fit your goals.' } }
            },

            // Public user profile
            {
                path: 'profile/:id',
                loadComponent: () => import('./pages/user/public-profile/public-profile.component').then(m => m.PublicProfileComponent),
                data: { seo: { title: 'Profile', description: 'View this member profile on Itiyum.' } }
            },

            // Social page (requires authentication)
            {
                path: 'social',
                canActivate: [AuthGuard],
                loadComponent: () => import('./pages/user/social/user-social.component').then(m => m.UserSocialComponent)
            },

            // Messages page (requires authentication)
            {
                path: 'messages',
                canActivate: [AuthGuard],
                loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent)
            },
            {
                path: 'messages/:id',
                canActivate: [AuthGuard],
                loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent)
            },
        ]
    },

    // Payment callback route (no layout - standalone page)
    {
        path: 'payment/callback',
        loadComponent: () => import('./pages/payment/payment-callback.component').then(m => m.PaymentCallbackComponent)
    },

    // Guest payment page (no layout - standalone page)
    {
        path: 'payment/guest/:transactionId',
        loadComponent: () => import('./pages/payment/guest/guest-payment.component').then(m => m.GuestPaymentComponent)
    },

    // Booking confirmation page (public - no login required)
    {
        path: 'booking/:reference',
        loadComponent: () => import('./pages/booking/booking-confirmation.component').then(m => m.BookingConfirmationComponent)
    },

    // Delivery links (public, no layout): the diner's tracking page and the driver's job page
    { path: 'track/:token', loadComponent: () => import('./pages/delivery/track-delivery.component').then(m => m.TrackDeliveryComponent), data: { seo: { title: 'Track your delivery', robots: 'noindex,nofollow' } } },
    { path: 'driver/:token', loadComponent: () => import('./pages/delivery/driver-job.component').then(m => m.DriverJobComponent), data: { seo: { title: 'Delivery', robots: 'noindex,nofollow' } } },

    // Direct authentication routes (no layout)
    { path: 'login', canActivate: [GuestGuard], loadComponent: () => import('./auth/login/login.component').then(m => m.LoginComponent) },
    { path: 'register', canActivate: [GuestGuard], loadComponent: () => import('./auth/register/register.component').then(m => m.RegisterComponent) },
    { path: 'forgot-password', canActivate: [GuestGuard], loadComponent: () => import('./auth/forgot-password/forgot-password.component').then(m => m.ForgotPasswordComponent) },
    { path: 'reset-password', canActivate: [GuestGuard], loadComponent: () => import('./auth/reset-password/reset-password.component').then(m => m.ResetPasswordComponent) },

    // Authentication routes with /auth prefix (for backward compatibility)
    {
        path: 'auth',
        canActivate: [GuestGuard],
        children: [
            { path: '', redirectTo: '/login', pathMatch: 'full' },
            { path: 'login', redirectTo: '/login', pathMatch: 'full' },
            { path: 'register', redirectTo: '/register', pathMatch: 'full' },
            { path: 'forgot-password', redirectTo: '/forgot-password', pathMatch: 'full' },
            { path: 'reset-password', redirectTo: '/reset-password', pathMatch: 'full' }
        ]
    },

    // Generic /dashboard/* routes - Redirect to role-specific routes
    {
        path: 'dashboard',
        canActivate: [AuthGuard],
        children: [
            { path: 'social', canActivate: [RoleRedirectGuard], loadChildren: () => [] },
            { path: 'messages', canActivate: [RoleRedirectGuard], loadChildren: () => [] },
            { path: 'messages/:id', canActivate: [RoleRedirectGuard], loadChildren: () => [] },
            { path: 'bookings', canActivate: [RoleRedirectGuard], loadChildren: () => [] },
            { path: 'reviews', canActivate: [RoleRedirectGuard], loadChildren: () => [] },
            { path: 'wallet', canActivate: [RoleRedirectGuard], loadChildren: () => [] },
            { path: 'settings', canActivate: [RoleRedirectGuard], loadChildren: () => [] }
        ]
    },

    // Itiyum Admin Dashboard - Superuser managing all accounts
    {
        path: 'admin',
        canActivate: [AuthGuard, RoleGuard],
        data: { roles: ['itiyum_admin'] },
        loadComponent: () => import('./pages/user/dashboard/dashboard.component').then(m => m.UserDashboardComponent),
        children: [
            { path: '', redirectTo: 'overview', pathMatch: 'full' },
            { path: 'overview', loadComponent: () => import('./pages/admin/overview/admin-overview.component').then(m => m.AdminOverviewComponent) },
            { path: 'users', loadComponent: () => import('./pages/admin/users/admin-users.component').then(m => m.AdminUsersComponent) },
            { path: 'users/:id', loadComponent: () => import('./pages/admin/users/user-detail/user-detail.component').then(m => m.UserDetailComponent) },
            { path: 'businesses', loadComponent: () => import('./pages/admin/businesses/admin-businesses.component').then(m => m.AdminBusinessesComponent) },
            { path: 'businesses/:id', loadComponent: () => import('./pages/admin/businesses/business-detail/business-detail.component').then(m => m.BusinessDetailComponent) },
            { path: 'bookings', loadComponent: () => import('./pages/admin/bookings/admin-bookings.component').then(m => m.AdminBookingsComponent) },
            { path: 'ads/:adId/edit', loadComponent: () => import('./pages/ads/ad-creation/ad-creation.component').then(m => m.AdCreationComponent) },
            { path: 'ads/create', loadComponent: () => import('./pages/ads/ad-creation/ad-creation.component').then(m => m.AdCreationComponent) },
            { path: 'ads', loadComponent: () => import('./pages/admin/ads/admin-ads.component').then(m => m.AdminAdsComponent) },
            { path: 'analytics', loadComponent: () => import('./pages/admin/analytics/admin-analytics.component').then(m => m.AdminAnalyticsComponent) },
            { path: 'reports', loadComponent: () => import('./pages/admin/reports/admin-reports.component').then(m => m.AdminReportsComponent) },
            { path: 'social', loadComponent: () => import('./pages/user/social/user-social.component').then(m => m.UserSocialComponent) },
            { path: 'settings', loadComponent: () => import('./pages/admin/settings/admin-settings.component').then(m => m.AdminSettingsComponent) },
            { path: 'blog', loadComponent: () => import('./pages/admin/blog-management/blog-management.component').then(m => m.BlogManagementComponent) },
            { path: 'billing', loadComponent: () => import('./pages/admin/billing/admin-billing.component').then(m => m.AdminBillingComponent) },
            { path: 'finance', loadComponent: () => import('./pages/admin/finance/admin-finance.component').then(m => m.AdminFinanceComponent) },
            { path: 'messages', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) },
            { path: 'messages/:id', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) }
        ]
    },

    // Business Dashboard - Short URL (preferred)
    {
        path: 'business',
        canActivate: [AuthGuard, RoleGuard],
        data: { roles: ['business_owner', 'business'] },
        loadComponent: () => import('./pages/business/dashboard/dashboard.component').then(m => m.DashboardComponent),
        children: [
            { path: '', redirectTo: 'overview', pathMatch: 'full' },
            { path: 'overview', loadComponent: () => import('./pages/business/overview/overview.component').then(m => m.OverviewComponent) },
            { path: 'profile', loadComponent: () => import('./pages/business/profile/business-profile.component').then(m => m.BusinessProfileComponent) },
            { path: 'orders', loadComponent: () => import('./pages/business/plan-features/business-orders.component').then(m => m.BusinessOrdersComponent) },
            { path: 'payments', loadComponent: () => import('./pages/business/money/business-payments.component').then(m => m.BusinessPaymentsComponent) },
            { path: 'billing', loadComponent: () => import('./pages/business/money/business-billing.component').then(m => m.BusinessBillingComponent) },
            { path: 'promotions', loadComponent: () => import('./pages/business/money/business-promotions.component').then(m => m.BusinessPromotionsComponent) },
            { path: 'requests', loadComponent: () => import('./pages/business/money/business-requests.component').then(m => m.BusinessRequestsComponent) },
            { path: 'delivery', loadComponent: () => import('./pages/business/money/business-delivery.component').then(m => m.BusinessDeliveryComponent) },
            { path: 'loyalty', loadComponent: () => import('./pages/business/plan-features/business-loyalty.component').then(m => m.BusinessLoyaltyComponent) },
            { path: 'marketing', loadComponent: () => import('./pages/business/plan-features/business-marketing.component').then(m => m.BusinessMarketingComponent) },
            { path: 'locations', loadComponent: () => import('./pages/business/plan-features/business-locations.component').then(m => m.BusinessLocationsComponent) },
            { path: 'brand', loadComponent: () => import('./pages/business/plan-features/business-brand.component').then(m => m.BusinessBrandComponent) },
            { path: 'integrations', loadComponent: () => import('./pages/business/plan-features/business-integrations.component').then(m => m.BusinessIntegrationsComponent) },
            { path: 'support', loadComponent: () => import('./pages/business/plan-features/support.component').then(m => m.SupportComponent) },
            { path: 'menu', loadComponent: () => import('./pages/business/menu/menu-management.component').then(m => m.MenuManagementComponent) },
            { path: 'bookings', loadComponent: () => import('./pages/business/bookings/business-bookings.component').then(m => m.BusinessBookingsComponent) },
            { path: 'reviews', loadComponent: () => import('./pages/business/reviews/business-reviews.component').then(m => m.BusinessReviewsComponent) },
            { path: 'insights', loadComponent: () => import('./pages/business/insights/business-insights.component').then(m => m.BusinessInsightsComponent) },
            { path: 'ads/:adId/edit', loadComponent: () => import('./pages/ads/ad-creation/ad-creation.component').then(m => m.AdCreationComponent) },
            { path: 'ads/create', loadComponent: () => import('./pages/ads/ad-creation/ad-creation.component').then(m => m.AdCreationComponent) },
            { path: 'ads', loadComponent: () => import('./pages/ads/ad-management/ad-management.component').then(m => m.AdManagementComponent) },
            { path: 'digital-card', loadComponent: () => import('./pages/business/digital-card/digital-card.component').then(m => m.DigitalCardComponent) },
            { path: 'analytics', loadComponent: () => import('./pages/business/analytics/business-analytics.component').then(m => m.BusinessAnalyticsComponent) },
            { path: 'accounts', loadComponent: () => import('./pages/business/accounts/accounts-center.component').then(m => m.AccountsCenterComponent) },
            { path: 'social', loadComponent: () => import('./pages/business/social/business-social.component').then(m => m.BusinessSocialComponent) },
            { path: 'messages', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) },
            { path: 'messages/:id', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) }
        ]
    },

    // Business Dashboard - Long URL (backward compatibility)
    {
        path: 'dashboard/business',
        canActivate: [AuthGuard, RoleGuard],
        data: { roles: ['business_owner', 'business'] },
        loadComponent: () => import('./pages/business/dashboard/dashboard.component').then(m => m.DashboardComponent),
        children: [
            { path: '', redirectTo: 'overview', pathMatch: 'full' },
            { path: 'overview', loadComponent: () => import('./pages/business/overview/overview.component').then(m => m.OverviewComponent) },
            { path: 'profile', loadComponent: () => import('./pages/business/profile/business-profile.component').then(m => m.BusinessProfileComponent) },
            { path: 'orders', loadComponent: () => import('./pages/business/plan-features/business-orders.component').then(m => m.BusinessOrdersComponent) },
            { path: 'payments', loadComponent: () => import('./pages/business/money/business-payments.component').then(m => m.BusinessPaymentsComponent) },
            { path: 'billing', loadComponent: () => import('./pages/business/money/business-billing.component').then(m => m.BusinessBillingComponent) },
            { path: 'promotions', loadComponent: () => import('./pages/business/money/business-promotions.component').then(m => m.BusinessPromotionsComponent) },
            { path: 'requests', loadComponent: () => import('./pages/business/money/business-requests.component').then(m => m.BusinessRequestsComponent) },
            { path: 'delivery', loadComponent: () => import('./pages/business/money/business-delivery.component').then(m => m.BusinessDeliveryComponent) },
            { path: 'loyalty', loadComponent: () => import('./pages/business/plan-features/business-loyalty.component').then(m => m.BusinessLoyaltyComponent) },
            { path: 'marketing', loadComponent: () => import('./pages/business/plan-features/business-marketing.component').then(m => m.BusinessMarketingComponent) },
            { path: 'locations', loadComponent: () => import('./pages/business/plan-features/business-locations.component').then(m => m.BusinessLocationsComponent) },
            { path: 'brand', loadComponent: () => import('./pages/business/plan-features/business-brand.component').then(m => m.BusinessBrandComponent) },
            { path: 'integrations', loadComponent: () => import('./pages/business/plan-features/business-integrations.component').then(m => m.BusinessIntegrationsComponent) },
            { path: 'support', loadComponent: () => import('./pages/business/plan-features/support.component').then(m => m.SupportComponent) },
            { path: 'notifications', loadComponent: () => import('./pages/business/notifications/notifications.component').then(m => m.NotificationsComponent) },
            { path: 'menu', loadComponent: () => import('./pages/business/menu/menu-management.component').then(m => m.MenuManagementComponent) },
            { path: 'bookings', loadComponent: () => import('./pages/business/bookings/business-bookings.component').then(m => m.BusinessBookingsComponent) },
            { path: 'reviews', loadComponent: () => import('./pages/business/reviews/business-reviews.component').then(m => m.BusinessReviewsComponent) },
            { path: 'insights', loadComponent: () => import('./pages/business/insights/business-insights.component').then(m => m.BusinessInsightsComponent) },
            { path: 'ads/:adId/edit', loadComponent: () => import('./pages/ads/ad-creation/ad-creation.component').then(m => m.AdCreationComponent) },
            { path: 'ads/create', loadComponent: () => import('./pages/ads/ad-creation/ad-creation.component').then(m => m.AdCreationComponent) },
            { path: 'ads', loadComponent: () => import('./pages/ads/ad-management/ad-management.component').then(m => m.AdManagementComponent) },
            { path: 'digital-card', loadComponent: () => import('./pages/business/digital-card/digital-card.component').then(m => m.DigitalCardComponent) },
            { path: 'analytics', loadComponent: () => import('./pages/business/analytics/business-analytics.component').then(m => m.BusinessAnalyticsComponent) },
            { path: 'accounts', loadComponent: () => import('./pages/business/accounts/accounts-center.component').then(m => m.AccountsCenterComponent) },
            { path: 'social', loadComponent: () => import('./pages/business/social/business-social.component').then(m => m.BusinessSocialComponent) },
            { path: 'messages', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) },
            { path: 'messages/:id', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) }
        ]
    },

    // Food Enthusiast Dashboard - Food lovers exploring cuisines, rating, reviewing
    {
        path: 'dashboard/food-enthusiast',
        canActivate: [AuthGuard, RoleGuard],
        data: { roles: ['food_enthusiast'] },
        loadComponent: () => import('./pages/user/dashboard/dashboard.component').then(m => m.UserDashboardComponent),
        children: [
            { path: '', redirectTo: 'overview', pathMatch: 'full' },
            { path: 'overview', loadComponent: () => import('./pages/food-enthusiast/overview/food-enthusiast-overview.component').then(m => m.FoodEnthusiastOverviewComponent) },
            { path: 'orders', loadComponent: () => import('./pages/user/orders/user-orders.component').then(m => m.UserOrdersComponent) },
            { path: 'bookings', loadComponent: () => import('./pages/food-enthusiast/bookings/food-enthusiast-bookings.component').then(m => m.FoodEnthusiastBookingsComponent) },
            { path: 'specialist-bookings', loadComponent: () => import('./pages/user/specialist-bookings/user-specialist-bookings.component').then(m => m.UserSpecialistBookingsComponent) },
            { path: 'reviews', loadComponent: () => import('./pages/food-enthusiast/reviews/food-enthusiast-reviews.component').then(m => m.FoodEnthusiastReviewsComponent) },
            { path: 'profile', loadComponent: () => import('./pages/user/profile/user-profile.component').then(m => m.UserProfileComponent) },
            { path: 'favorites', loadComponent: () => import('./pages/user/favorites/user-favorites.component').then(m => m.UserFavoritesComponent) },
            { path: 'social', loadComponent: () => import('./pages/user/social/user-social.component').then(m => m.UserSocialComponent) },
            { path: 'insights', loadComponent: () => import('./pages/user/insights/user-insights.component').then(m => m.UserInsightsComponent) },
            { path: 'digital-card', loadComponent: () => import('./pages/user/digital-card/user-digital-card.component').then(m => m.UserDigitalCardComponent) },
            { path: 'legacy-access', loadComponent: () => import('./pages/user/legacy-access/legacy-access.component').then(m => m.LegacyAccessComponent) },
            { path: 'accounts', loadComponent: () => import('./pages/user/accounts/user-accounts-center.component').then(m => m.UserAccountsCenterComponent) },
            { path: 'loyalty', loadComponent: () => import('./pages/user/loyalty/user-loyalty.component').then(m => m.UserLoyaltyComponent) },
            { path: 'support', loadComponent: () => import('./pages/business/plan-features/support.component').then(m => m.SupportComponent) },
            { path: 'social', loadComponent: () => import('./pages/user/social/user-social.component').then(m => m.UserSocialComponent) },
            { path: 'messages', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) },
            { path: 'messages/:id', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) }
        ]
    },

    // Normal User Dashboard - Regular people looking for nearby food options
    {
        path: 'dashboard/user',
        canActivate: [AuthGuard, RoleGuard],
        data: { roles: ['normal_user'] },
        loadComponent: () => import('./pages/user/dashboard/dashboard.component').then(m => m.UserDashboardComponent),
        children: [
            { path: '', redirectTo: 'overview', pathMatch: 'full' },
            { path: 'overview', loadComponent: () => import('./pages/user/overview/overview.component').then(m => m.UserOverviewComponent) },
            { path: 'profile', loadComponent: () => import('./pages/user/profile/user-profile.component').then(m => m.UserProfileComponent) },
            { path: 'favorites', loadComponent: () => import('./pages/user/favorites/user-favorites.component').then(m => m.UserFavoritesComponent) },
            { path: 'reviews', loadComponent: () => import('./pages/user/reviews/user-reviews.component').then(m => m.UserReviewsComponent) },
            { path: 'insights', loadComponent: () => import('./pages/user/insights/user-insights.component').then(m => m.UserInsightsComponent) },
            { path: 'digital-card', loadComponent: () => import('./pages/user/digital-card/user-digital-card.component').then(m => m.UserDigitalCardComponent) },
            { path: 'legacy-access', loadComponent: () => import('./pages/user/legacy-access/legacy-access.component').then(m => m.LegacyAccessComponent) },
            { path: 'accounts', loadComponent: () => import('./pages/user/accounts/user-accounts-center.component').then(m => m.UserAccountsCenterComponent) },
            { path: 'loyalty', loadComponent: () => import('./pages/user/loyalty/user-loyalty.component').then(m => m.UserLoyaltyComponent) },
            { path: 'support', loadComponent: () => import('./pages/business/plan-features/support.component').then(m => m.SupportComponent) },
            { path: 'bookings', loadComponent: () => import('./pages/user/bookings/bookings.component').then(m => m.BookingsComponent) },
            { path: 'specialist-bookings', loadComponent: () => import('./pages/user/specialist-bookings/user-specialist-bookings.component').then(m => m.UserSpecialistBookingsComponent) },
            { path: 'preferences', loadComponent: () => import('./pages/user/preferences/user-preferences.component').then(m => m.UserPreferencesComponent) },
            { path: 'orders', loadComponent: () => import('./pages/user/orders/user-orders.component').then(m => m.UserOrdersComponent) },
            { path: 'wallet', loadComponent: () => import('./pages/user/wallet/user-wallet.component').then(m => m.UserWalletComponent) },
            { path: 'promotions', loadComponent: () => import('./pages/user/promotions/user-promotions.component').then(m => m.UserPromotionsComponent) },
            { path: 'social', loadComponent: () => import('./pages/user/social/user-social.component').then(m => m.UserSocialComponent) },
            { path: 'messages', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) },
            { path: 'messages/:id', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) }
        ]
    },

    // Specialist Dashboard - Individual chefs, waiters advertising private services
    {
        path: 'dashboard/specialist',
        canActivate: [AuthGuard, RoleGuard],
        data: { roles: ['specialist'] },
        loadComponent: () => import('./pages/user/dashboard/dashboard.component').then(m => m.UserDashboardComponent),
        children: [
            { path: '', redirectTo: 'overview', pathMatch: 'full' },
            { path: 'overview', loadComponent: () => import('./pages/specialist/overview/specialist-overview.component').then(m => m.SpecialistOverviewComponent) },
            { path: 'services', loadComponent: () => import('./pages/specialist/services/services-management.component').then(m => m.ServicesManagementComponent) },
            { path: 'portfolio', loadComponent: () => import('./pages/specialist/portfolio/portfolio-management.component').then(m => m.PortfolioManagementComponent) },
            { path: 'availability', loadComponent: () => import('./pages/specialist/availability/availability-management.component').then(m => m.AvailabilityManagementComponent) },
            { path: 'ads/:adId/edit', loadComponent: () => import('./pages/ads/ad-creation/ad-creation.component').then(m => m.AdCreationComponent) },
            { path: 'ads/create', loadComponent: () => import('./pages/ads/ad-creation/ad-creation.component').then(m => m.AdCreationComponent) },
            { path: 'ads', loadComponent: () => import('./pages/ads/ad-management/ad-management.component').then(m => m.AdManagementComponent) },
            { path: 'profile', loadComponent: () => import('./pages/user/profile/user-profile.component').then(m => m.UserProfileComponent) },
            { path: 'insights', loadComponent: () => import('./pages/user/insights/user-insights.component').then(m => m.UserInsightsComponent) },
            { path: 'digital-card', loadComponent: () => import('./pages/user/digital-card/user-digital-card.component').then(m => m.UserDigitalCardComponent) },
            { path: 'legacy-access', loadComponent: () => import('./pages/user/legacy-access/legacy-access.component').then(m => m.LegacyAccessComponent) },
            { path: 'accounts', loadComponent: () => import('./pages/user/accounts/user-accounts-center.component').then(m => m.UserAccountsCenterComponent) },
            { path: 'loyalty', loadComponent: () => import('./pages/user/loyalty/user-loyalty.component').then(m => m.UserLoyaltyComponent) },
            { path: 'support', loadComponent: () => import('./pages/business/plan-features/support.component').then(m => m.SupportComponent) },
            { path: 'bookings', loadComponent: () => import('./pages/user/bookings/bookings.component').then(m => m.BookingsComponent) },
            { path: 'wallet', loadComponent: () => import('./pages/user/wallet/user-wallet.component').then(m => m.UserWalletComponent) },
            { path: 'social', loadComponent: () => import('./pages/specialist/social/specialist-social.component').then(m => m.SpecialistSocialComponent) },
            { path: 'messages', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) },
            { path: 'messages/:id', loadComponent: () => import('./pages/messages/messages.component').then(m => m.MessagesComponent) }
        ]
    },

    // Error pages
    { path: 'unauthorized', loadComponent: () => import('./shared/unauthorized/unauthorized.component').then(m => m.UnauthorizedComponent) },
    { path: '**', loadComponent: () => import('./shared/not-found/not-found.component').then(m => m.NotFoundComponent) }
];
