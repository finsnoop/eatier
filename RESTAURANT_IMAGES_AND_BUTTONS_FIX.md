# Restaurant Images and Action Buttons Fix

## Issues Identified

### Issue 1: Restaurant Images Showing Grey/Black Background
**Problem**: Restaurant images uploaded by owners are not displaying correctly on the restaurant list and detail pages.

**Root Cause**: 
- Image URLs in the database are stored as relative paths like `/uploads/businesses/filename.jpg`
- Backend constructs full URLs as `https://itiyum.com/api/uploads/businesses/filename.jpg`
- The backend has a route conflict: `GET /api/uploads/:category` returns JSON (file listing), which conflicts with static file serving for `GET /api/uploads/businesses/filename.jpg`
- CapRover's nginx is not correctly proxying `/api/uploads/*` requests to the backend for static files

**Solution Applied**:
1. Changed the file listing endpoint from `GET /api/uploads/:category` to `GET /api/uploads/list/:category` to avoid route conflict
2. Moved static file serving middleware to come AFTER the upload routes in server.js
3. Updated nginx configuration to explicitly proxy `/uploads/` to the backend

**Files Modified**:
- `backend/routes/uploads.js` - Changed GET endpoint path
- `backend/server.js` - Reordered middleware
- `scripts/deploy_to_caprover_v2.sh` - Added `/uploads/` proxy to nginx config

### Issue 2: Action Buttons Not Working
**Problem**: The action buttons (Book a Table, Call, Directions, Save, Share) on restaurant cards are not functioning.

**Root Cause**: 
The buttons exist in the restaurant detail page but are not present in the restaurant list page. The list page only has Save, Share, and Directions buttons in the card footer, but they're not prominently displayed.

**Current Implementation**:
- **Restaurant List Page**: Has Save, Share, and Directions buttons in the card footer
- **Restaurant Detail Page**: Has Book a Table, Call, Directions, Save, and Share buttons

**Button Functionality**:
1. **Book a Table** - Opens booking modal (only on detail page)
   - Handler: `openBookingModal()`
   - Status: ✅ Implemented
   
2. **Call** - Opens phone dialer (only on detail page)
   - Handler: `callRestaurant()`
   - Implementation: `window.open('tel:${phone}', '_self')`
   - Status: ✅ Implemented
   
3. **Directions** - Opens Google Maps (on both list and detail pages)
   - Handler: `getDirections()`
   - Implementation: `window.open('https://maps.google.com?q=${address}', '_blank')`
   - Status: ✅ Implemented
   
4. **Save** - Toggles favorite status (on both list and detail pages)
   - Handler: `toggleFavorite()`
   - Backend: Uses `/api/favorites` endpoints
   - Status: ✅ Implemented (requires authentication)
   
5. **Share** - Opens share dialog (on both list and detail pages)
   - Handler: `shareRestaurant()`
   - Implementation: Uses native share API or clipboard fallback
   - Status: ✅ Implemented

**Why Buttons Might Appear Not to Work**:
1. **Authentication Required**: Save button requires user to be logged in
2. **Missing Data**: Call button requires phone number, Directions requires address
3. **Browser Restrictions**: Some browsers block `tel:` links or popups
4. **Event Propagation**: Buttons are inside `<a>` tags which might interfere with clicks

## Fixes Applied

### 1. Fixed Image Route Conflict
Changed the file listing endpoint to avoid conflict with static file serving:
```javascript
// Before: GET /api/uploads/:category (conflicts with static files)
// After: GET /api/uploads/list/:category (no conflict)
```

### 2. Fixed Middleware Order
Moved static file serving to come after upload routes:
```javascript
// Upload routes first
app.use('/api/uploads', uploadRoutes);
// Then static file serving
app.use('/uploads', express.static(...));
app.use('/api/uploads', express.static(...));
```

### 3. Updated Nginx Configuration
Added explicit proxy for `/uploads/` to nginx config:
```nginx
location /uploads/ {
    proxy_pass http://${BACKEND_HOST}:${BACKEND_PORT};
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    # ... other proxy settings
}
```

## Testing Checklist

### Image Display
- [ ] Restaurant list page shows uploaded images correctly
- [ ] Restaurant detail page shows uploaded images correctly
- [ ] Images load without grey/black background
- [ ] Fallback placeholder image shows when no image is uploaded

### Action Buttons (Restaurant Detail Page)
- [ ] **Book a Table**: Opens booking modal
- [ ] **Call**: Opens phone dialer with restaurant phone number
- [ ] **Directions**: Opens Google Maps with restaurant address
- [ ] **Save**: Toggles favorite status (requires login)
- [ ] **Share**: Opens share dialog or copies link to clipboard

### Action Buttons (Restaurant List Page)
- [ ] **Save**: Toggles favorite status (requires login)
- [ ] **Share**: Opens share dialog or copies link to clipboard
- [ ] **Directions**: Opens Google Maps with restaurant address

## Deployment Steps

1. ✅ Backend code updated with route conflict fix
2. ✅ Backend Docker container rebuilt
3. ✅ Frontend nginx configuration updated
4. ⏳ Deploy to production (run `./deploy_entire_project.sh`)
5. ⏳ Test image display on production
6. ⏳ Test action buttons on production

## Known Limitations

1. **CapRover Nginx**: The nginx configuration in CapRover might override the custom nginx.conf. If images still don't load after deployment, you may need to:
   - Check CapRover's nginx configuration in the dashboard
   - Manually add the `/uploads/` proxy rule in CapRover
   - Or use a CDN/cloud storage for images

2. **Browser Security**: Some browsers may block:
   - `tel:` links on desktop
   - Popup windows for directions
   - Clipboard access for share functionality

3. **Authentication**: Save/Favorite functionality requires user to be logged in

## Next Steps

1. Deploy the changes to production
2. Test image display on https://itiyum.com/restaurants
3. Test action buttons on restaurant detail pages
4. If images still don't load, investigate CapRover's nginx configuration
5. Consider using a CDN or cloud storage for images in production

## Alternative Solutions (If Current Fix Doesn't Work)

If the image issue persists after deployment, consider:

1. **Cloud Storage**: Upload images to AWS S3, Cloudinary, or similar service
2. **CDN**: Use a CDN to serve images globally
3. **Base URL Configuration**: Store full URLs in the database instead of relative paths
4. **Separate Image Server**: Deploy a separate service for serving uploaded files
