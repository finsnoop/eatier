# Country Dropdown Fix - Complete Solution

## Issue
The country dropdown on the restaurants page (`/restaurants`) was only showing "South Africa ()" with empty brackets, instead of showing all countries with their business counts.

## Root Causes

### 1. Backend Issue
The `/api/catalog/countries` endpoint was only returning countries that had businesses, by querying directly from the `businesses` table:
```sql
SELECT b.country AS code, b.country AS name, count(*)::int AS business_count
FROM businesses b
WHERE b.country IS NOT NULL ...
GROUP BY b.country
```

This meant only South Africa was returned because it was the only country with businesses.

### 2. Field Name Mismatch
The backend was returning `business_count` (snake_case) but the frontend expected `businessCount` (camelCase), causing the empty brackets.

## Solution

### Backend Fix (`backend/routes/catalog.js`)
Changed the `/countries` endpoint to:
1. Query from the `countries` table instead of `businesses` table
2. LEFT JOIN with businesses to get counts
3. Return all active countries, even those with 0 businesses
4. Map the response to use camelCase field names

```javascript
router.get('/countries', async (req, res) => {
  const result = await pool.query(
    `SELECT 
      c.code,
      c.name,
      COALESCE(counts.business_count, 0)::int AS business_count
    FROM countries c
    LEFT JOIN (
      SELECT country, COUNT(*) as business_count
      FROM businesses
      WHERE country IS NOT NULL 
        AND TRIM(country) <> ''
        AND account_status <> 'deleted'
      GROUP BY country
    ) counts ON c.name = counts.country
    WHERE c.is_active = true
    ORDER BY c.name`
  );
  
  res.json({ 
    countries: result.rows.map(r => ({
      code: r.code,
      name: r.name,
      businessCount: r.business_count  // camelCase
    }))
  });
});
```

### Frontend
The frontend was already correct - it uses `country.businessCount` in the template:
```html
<option [value]="country.code">{{ country.name }} ({{ country.businessCount }})</option>
```

## Results

### Before
- Only 1 country shown: "South Africa ()"
- Empty brackets due to field name mismatch
- Users couldn't filter by other countries

### After
- All 14 countries shown alphabetically
- Proper business counts displayed:
  - Botswana (0)
  - Ethiopia (0)
  - Ghana (0)
  - Kenya (0)
  - Mozambique (0)
  - Namibia (0)
  - Nigeria (0)
  - Rwanda (0)
  - South Africa (6)
  - Tanzania (0)
  - Uganda (0)
  - United Kingdom (0)
  - United States (0)
  - Zimbabwe (0)

## API Response Example
```json
{
  "countries": [
    {
      "code": "ZA",
      "name": "South Africa",
      "businessCount": 6
    },
    {
      "code": "KE",
      "name": "Kenya",
      "businessCount": 0
    }
    // ... 12 more countries
  ]
}
```

## Testing
- ✅ API returns all 14 countries
- ✅ Business counts are correct (South Africa = 6, others = 0)
- ✅ Field names are in camelCase
- ✅ Frontend displays correctly
- ✅ Deployed to production

## Files Modified
- `backend/routes/catalog.js` - Updated `/countries` endpoint

## Deployment
- ✅ Backend rebuilt and restarted
- ✅ Frontend deployed to CapRover
- ✅ Live on https://itiyum.com

## Benefits
1. **Better UX**: Users can now see all available countries
2. **Accurate Counts**: Each country shows how many businesses it has
3. **Future-Proof**: As businesses are added in other countries, counts update automatically
4. **Consistent**: Uses the countries table as the source of truth

## Notes
- Countries with 0 businesses are still shown to indicate they're available for future expansion
- The dropdown is sorted alphabetically by country name
- Only active countries (`is_active = true`) are returned
- Business counts exclude deleted businesses
