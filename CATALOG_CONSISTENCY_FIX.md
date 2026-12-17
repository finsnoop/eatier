# Catalog Consistency Fix

## Problem
Users reported that the filter options shown to visitors on public pages (restaurants, specialists) were different from the options available to business owners when setting up their profiles. This created a mismatch where:
- Visitors could filter by options that owners couldn't select
- Owners could select options that weren't available in public filters
- Price ranges used inconsistent naming (expensive/fine_dining vs premium/luxury)

## Root Cause
Multiple components had hardcoded catalog data (cuisines, business types, price ranges) instead of loading from the centralized CatalogService. This led to:
1. Data drift between different parts of the application
2. Inconsistent user experience
3. Difficulty maintaining catalog data

## Solution
Updated all components to load catalog data from the centralized CatalogService, which fetches from the backend API endpoints:
- `/api/catalog/cuisines`
- `/api/catalog/business-types`
- `/api/catalog/price-ranges`

## Files Modified

### 1. Business Profile Component
**File:** `src/app/pages/business/profile/business-profile.component.ts`

**Changes:**
- Added `loadCatalogData()` method to load business types and cuisines from CatalogService
- Called in `ngOnInit()` to populate dropdown options
- Business owners now see the exact same options as visitors filtering on public pages

**Code Added:**
```typescript
private loadCatalogData(): void {
  // Load business types from catalog
  this.catalog.getBusinessTypes()
    .pipe(takeUntil(this.destroy$), catchError(error => {
      console.error('Error loading business types:', error);
      return of([]);
    }))
    .subscribe(types => {
      this.businessTypes.set(types);
    });

  // Load cuisines from catalog
  this.catalog.getCuisines()
    .pipe(takeUntil(this.destroy$), catchError(error => {
      console.error('Error loading cuisines:', error);
      return of([]);
    }))
    .subscribe(cuisines => {
      this.cuisineOptions.set(cuisines);
      // Group cuisines by region for the searchable picker
      const grouped = new Map<string, CatalogCuisine[]>();
      cuisines.forEach(c => {
        const region = c.region || 'Other';
        if (!grouped.has(region)) grouped.set(region, []);
        grouped.get(region)!.push(c);
      });
      this.cuisineRegions.set(
        Array.from(grouped.entries())
          .map(([region, cuisines]) => ({ region, cuisines }))
          .sort((a, b) => a.region.localeCompare(b.region))
      );
    });
}
```

### 2. User Favorites Component
**File:** `src/app/pages/user/favorites/user-favorites.component.ts`

**Changes:**
- Imported CatalogService
- Changed `cuisineOptions` from hardcoded array to signal
- Added `loadCuisines()` method to load from CatalogService
- Updated `ngOnInit()` to call `loadCuisines()`
- Updated template to use signal: `cuisineOptions()`

**Before:**
```typescript
cuisineOptions = [
  'All Cuisines', 'Italian', 'Japanese', 'American', 'Mexican', 'Chinese',
  'French', 'Indian', 'Thai', 'Mediterranean', 'Korean'
];
```

**After:**
```typescript
cuisineOptions = signal<string[]>(['All Cuisines']);

private loadCuisines(): void {
  this.catalogService.getCuisines()
    .pipe(catchError(() => of([] as CatalogCuisine[])))
    .subscribe(cuisines => {
      const cuisineNames = cuisines.map(c => c.name);
      this.cuisineOptions.set(['All Cuisines', ...cuisineNames]);
    });
}
```

### 3. Price Range Type Definitions
**Files:**
- `src/app/shared/models/user.model.ts`
- `src/app/services/database.service.ts`
- `src/app/core/services/public-business.service.ts`

**Changes:**
Updated price range type definitions to use consistent naming:
- Changed `'expensive'` → `'premium'`
- Changed `'fine_dining'` → `'luxury'`

**Before:**
```typescript
priceRange: 'budget' | 'moderate' | 'expensive' | 'fine_dining';
```

**After:**
```typescript
priceRange: 'budget' | 'moderate' | 'premium' | 'luxury';
```

### 4. User Favorites Price Range Options
**File:** `src/app/pages/user/favorites/user-favorites.component.ts`

**Changes:**
Updated hardcoded price range options to match the new naming convention.

**Before:**
```typescript
priceRangeOptions = [
  { value: 'all', label: 'All Price Ranges' },
  { value: 'budget', label: '$ Budget' },
  { value: 'moderate', label: '$$ Moderate' },
  { value: 'expensive', label: '$$$ Expensive' },
  { value: 'fine_dining', label: '$$$$ Fine Dining' }
];
```

**After:**
```typescript
priceRangeOptions = [
  { value: 'all', label: 'All Price Ranges' },
  { value: 'budget', label: '$ Budget' },
  { value: 'moderate', label: '$$ Moderate' },
  { value: 'premium', label: '$$$ Premium' },
  { value: 'luxury', label: '$$$$ Luxury' }
];
```

## Backend Endpoints
The CatalogService fetches data from these backend endpoints:
- `GET /api/catalog/cuisines` - Returns all active cuisines
- `GET /api/catalog/business-types` - Returns all business types
- `GET /api/catalog/price-ranges` - Returns price range bands (scoped by restaurant/specialist)

These endpoints are defined in `backend/routes/catalog.js` and fetch from the database tables:
- `cuisines` table
- `business_types` table
- `price_range_bands` table

## Benefits
1. **Single Source of Truth**: All catalog data comes from the database via API
2. **Consistency**: Visitors and owners see the same options
3. **Maintainability**: Update catalog in one place (database), changes propagate everywhere
4. **Type Safety**: TypeScript types ensure consistency across the application
5. **Scalability**: Easy to add new catalog items without code changes

## Testing
After deployment, verify:
1. Business owners can see all cuisines and business types when editing their profile
2. Visitors can filter by the same cuisines and business types on public pages
3. Price range filters use consistent naming (budget/moderate/premium/luxury)
4. Adding a new cuisine to the database makes it available in all dropdowns

## Migration Notes
- No database migration required
- Existing data remains valid
- Price range values in database already use the correct slugs (budget/moderate/premium/luxury)
- Type definitions updated to match database reality

## Future Improvements
Consider adding:
1. Admin interface to manage catalog items (cuisines, business types)
2. Catalog item activation/deactivation without deletion
3. Catalog item ordering/sorting
4. Catalog item icons/images
5. Multi-language support for catalog items
