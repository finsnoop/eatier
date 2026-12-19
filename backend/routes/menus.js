const express = require('express');
const pool = require('../config/database');
const { v4: uuidv4 } = require('uuid');
const { authenticateToken, requireBusinessOwner, requireOwnedBusiness } = require('../middleware/auth');
const router = express.Router();

/**
 * Verify the authenticated user owns a business (or is a platform admin).
 * Returns true/false.
 */
async function ownsBusiness(userId, businessId, isAdminCtx) {
  if (isAdminCtx) return true;
  const r = await pool.query('SELECT owner_id FROM businesses WHERE id = $1 AND tenant_id = (SELECT tenant_id FROM users WHERE id = owner_id)', [businessId]);
  if (r.rows.length === 0) return false;
  return r.rows[0].owner_id === userId;
}

/**
 * GET /api/menus/item/:menuItemId
 * Get a single menu item by ID with business info (PUBLIC - for guest cart)
 */
router.get('/item/:menuItemId', async (req, res) => {
  try {
    const { menuItemId } = req.params;

    const result = await pool.query(`
      SELECT
        m.id,
        m.business_id,
        m.title,
        m.category,
        m.description,
        m.price,
        m.background_image,
        m.is_active,
        b.business_name,
        b.logo_url as business_logo,
        b.address as business_address
      FROM menus m
      JOIN businesses b ON m.business_id = b.id
      WHERE m.id = $1 AND m.is_active = true
    `, [menuItemId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Menu item not found' });
    }

    const menu = result.rows[0];

    res.json({
      menuItem: {
        id: menu.id,
        businessId: menu.business_id,
        title: menu.title,
        name: menu.title, // alias for compatibility
        category: menu.category,
        description: menu.description,
        price: menu.price,
        backgroundImage: menu.background_image,
        image: menu.background_image, // alias for compatibility
        isActive: menu.is_active,
        businessName: menu.business_name,
        businessLogo: menu.business_logo,
        businessAddress: menu.business_address
      }
    });

  } catch (error) {
    console.error('Error fetching menu item:', error);
    res.status(500).json({ error: 'Failed to fetch menu item' });
  }
});

// Get menus for a business
router.get('/business/:businessId', async (req, res) => {
  try {
    const { businessId } = req.params;
    const { category } = req.query;

    let query = `
      SELECT * FROM menus
      WHERE business_id = $1 AND is_active = true
    `;

    const params = [businessId];

    if (category) {
      query += ` AND category = $2`;
      params.push(category);
    }

    query += ` ORDER BY category, title`;

    const result = await pool.query(query, params);

    const menus = result.rows.map(menu => ({
      id: menu.id,
      businessId: menu.business_id,
      title: menu.title,
      category: menu.category,
      description: menu.description,
      price: parseFloat(menu.price),
      backgroundImage: menu.background_image,
      isActive: menu.is_active,
      createdAt: menu.created_at,
      updatedAt: menu.updated_at
    }));

    res.json(menus);

  } catch (error) {
    console.error('Error fetching menus:', error);
    res.status(500).json({ error: 'Failed to fetch menus' });
  }
});

// Create new menu item
router.post('/', authenticateToken, requireBusinessOwner, async (req, res) => {
  try {
    const {
      businessId,
      title,
      category,
      description,
      price,
      backgroundImage
    } = req.body;

    // Validate required fields
    if (!businessId || !title || !category || !description || price === undefined) {
      return res.status(400).json({
        error: 'Business ID, title, category, description, and price are required'
      });
    }

    // Validate category
    const validCategories = ['breakfast', 'lunch', 'dinner', 'beverages', 'dessert'];
    if (!validCategories.includes(category)) {
      return res.status(400).json({ error: 'Invalid category' });
    }

    // Validate description length (500 characters max, matching the menu editor; no emojis)
    if (description.length > 500) {
      return res.status(400).json({ error: 'Description must be 500 characters or less' });
    }

    // Check for emojis in description
    const emojiRegex = /[\u{1F600}-\u{1F64F}]|[\u{1F300}-\u{1F5FF}]|[\u{1F680}-\u{1F6FF}]|[\u{1F1E0}-\u{1F1FF}]|[\u{2600}-\u{26FF}]|[\u{2700}-\u{27BF}]/u;
    if (emojiRegex.test(description)) {
      return res.status(400).json({ error: 'Emojis are not allowed in the description' });
    }

    // Check if business exists
    const businessCheck = await pool.query('SELECT id, owner_id FROM businesses WHERE id = $1', [businessId]);
    if (businessCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Business not found' });
    }

    // SECURITY: only the owner (or a platform admin) may add menu items
    const reqUser = req.user || {};
    if (!(await ownsBusiness(reqUser.userId, businessId, reqUser.role === 'itiyum_admin'))) {
      return res.status(403).json({ error: 'You do not have permission to manage this business' });
    }

    // Enforce the subscription plan's menu-item allowance
    const { getBusinessPlanLimits, isLimitReached } = require('../services/subscriptionService');
    const limits = await getBusinessPlanLimits(businessId);
    if (limits) {
      const countResult = await pool.query('SELECT COUNT(*) as count FROM menus WHERE business_id = $1', [businessId]);
      const currentCount = parseInt(countResult.rows[0].count);
      if (isLimitReached(limits.max_menu_items, currentCount)) {
        return res.status(403).json({
          error: `Your current plan allows up to ${limits.max_menu_items} menu items. Upgrade your plan to add more.`,
          limit: limits.max_menu_items,
          plan: limits.plan_name
        });
      }
    }

    const result = await pool.query(`
      INSERT INTO menus (business_id, title, category, description, price, background_image)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [businessId, title, category, description, price, backgroundImage]);

    const menu = result.rows[0];

    res.status(201).json({
      message: 'Menu item created successfully',
      menu: {
        id: menu.id,
        businessId: menu.business_id,
        title: menu.title,
        category: menu.category,
        description: menu.description,
        price: parseFloat(menu.price),
        backgroundImage: menu.background_image,
        isActive: menu.is_active,
        createdAt: menu.created_at
      }
    });

  } catch (error) {
    console.error('Error creating menu item:', error);
    res.status(500).json({ error: 'Failed to create menu item' });
  }
});

// Update menu item
router.put('/:menuId', authenticateToken, requireBusinessOwner, async (req, res) => {
  try {
    const { menuId } = req.params;
    const { title, category, description, price, backgroundImage, isActive } = req.body;

    // SECURITY: only the business owner may modify a menu item
    const menuOwn = await pool.query('SELECT business_id FROM menus WHERE id = $1', [menuId]);
    if (menuOwn.rows.length === 0) {
      return res.status(404).json({ error: 'Menu item not found' });
    }
    const reqUser = req.user || {};
    if (!(await ownsBusiness(reqUser.userId, menuOwn.rows[0].business_id, reqUser.role === 'itiyum_admin'))) {
      return res.status(403).json({ error: 'You do not have permission to manage this business' });
    }

    // Build dynamic update query
    const updates = [];
    const values = [];
    let paramCount = 1;

    if (title !== undefined) {
      updates.push(`title = $${paramCount++}`);
      values.push(title);
    }
    if (category !== undefined) {
      const validCategories = ['breakfast', 'lunch', 'dinner', 'beverages', 'dessert'];
      if (!validCategories.includes(category)) {
        return res.status(400).json({ error: 'Invalid category' });
      }
      updates.push(`category = $${paramCount++}`);
      values.push(category);
    }
    if (description !== undefined) {
      if (description.length > 500) {
        return res.status(400).json({ error: 'Description must be 500 characters or less' });
      }
      const emojiRegex = /[\u{1F600}-\u{1F64F}]|[\u{1F300}-\u{1F5FF}]|[\u{1F680}-\u{1F6FF}]|[\u{1F1E0}-\u{1F1FF}]|[\u{2600}-\u{26FF}]|[\u{2700}-\u{27BF}]/u;
      if (emojiRegex.test(description)) {
        return res.status(400).json({ error: 'Emojis are not allowed in the description' });
      }
      updates.push(`description = $${paramCount++}`);
      values.push(description);
    }
    if (price !== undefined) {
      updates.push(`price = $${paramCount++}`);
      values.push(price);
    }
    if (backgroundImage !== undefined) {
      updates.push(`background_image = $${paramCount++}`);
      values.push(backgroundImage);
    }
    if (isActive !== undefined) {
      updates.push(`is_active = $${paramCount++}`);
      values.push(isActive);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    values.push(menuId);

    const query = `
      UPDATE menus
      SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP
      WHERE id = $${paramCount}
      RETURNING *
    `;

    const result = await pool.query(query, values);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Menu item not found' });
    }

    const menu = result.rows[0];

    res.json({
      message: 'Menu item updated successfully',
      menu: {
        id: menu.id,
        businessId: menu.business_id,
        title: menu.title,
        category: menu.category,
        description: menu.description,
        price: parseFloat(menu.price),
        backgroundImage: menu.background_image,
        isActive: menu.is_active,
        updatedAt: menu.updated_at
      }
    });

  } catch (error) {
    console.error('Error updating menu item:', error);
    res.status(500).json({ error: 'Failed to update menu item' });
  }
});

// Delete menu item
router.delete('/:menuId', authenticateToken, requireBusinessOwner, async (req, res) => {
  try {
    const { menuId } = req.params;

    // SECURITY: only the business owner may delete a menu item
    const menuOwn = await pool.query('SELECT business_id FROM menus WHERE id = $1', [menuId]);
    if (menuOwn.rows.length === 0) {
      return res.status(404).json({ error: 'Menu item not found' });
    }
    const reqUser = req.user || {};
    if (!(await ownsBusiness(reqUser.userId, menuOwn.rows[0].business_id, reqUser.role === 'itiyum_admin'))) {
      return res.status(403).json({ error: 'You do not have permission to manage this business' });
    }

    const result = await pool.query(`
      UPDATE menus
      SET is_active = false, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
      RETURNING id
    `, [menuId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Menu item not found' });
    }

    res.json({
      message: 'Menu item deleted successfully'
    });

  } catch (error) {
    console.error('Error deleting menu item:', error);
    res.status(500).json({ error: 'Failed to delete menu item' });
  }
});

// Grant menu access
router.post('/:menuId/access', authenticateToken, requireBusinessOwner, async (req, res) => {
  try {
    const { menuId } = req.params;
    const { email, message, accessLevel } = req.body;

    // SECURITY: only the business owner may grant access to a menu
    const menuOwn = await pool.query('SELECT business_id FROM menus WHERE id = $1', [menuId]);
    if (menuOwn.rows.length === 0) {
      return res.status(404).json({ error: 'Menu item not found' });
    }
    const reqUser = req.user || {};
    if (!(await ownsBusiness(reqUser.userId, menuOwn.rows[0].business_id, reqUser.role === 'itiyum_admin'))) {
      return res.status(403).json({ error: 'You do not have permission to manage this business' });
    }

    if (!email || !accessLevel) {
      return res.status(400).json({ error: 'Email and access level are required' });
    }

    // Validate access level
    const validAccessLevels = ['edit_and_see', 'see_only', 'cannot_edit'];
    if (!validAccessLevels.includes(accessLevel)) {
      return res.status(400).json({ error: 'Invalid access level' });
    }

    // Get menu and business info
    const menuResult = await pool.query(`
      SELECT m.*, b.id as business_id
      FROM menus m
      JOIN businesses b ON m.business_id = b.id
      WHERE m.id = $1
    `, [menuId]);

    if (menuResult.rows.length === 0) {
      return res.status(404).json({ error: 'Menu not found' });
    }

    const menu = menuResult.rows[0];
    const accessLink = `https://itiyum.com/menu/access/${uuidv4()}`;

    const result = await pool.query(`
      INSERT INTO menu_access (menu_id, business_id, email, message, access_level, access_link)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [menuId, menu.business_id, email, message, accessLevel, accessLink]);

    const access = result.rows[0];

    res.status(201).json({
      message: 'Menu access granted successfully',
      access: {
        id: access.id,
        menuId: access.menu_id,
        businessId: access.business_id,
        email: access.email,
        message: access.message,
        accessLevel: access.access_level,
        accessLink: access.access_link,
        isActive: access.is_active,
        createdAt: access.created_at
      }
    });

  } catch (error) {
    console.error('Error granting menu access:', error);
    res.status(500).json({ error: 'Failed to grant menu access' });
  }
});

// Get menu access permissions for a business
router.get('/access/business/:businessId', authenticateToken, requireBusinessOwner, requireOwnedBusiness, async (req, res) => {
  try {
    const { businessId } = req.params;

    const result = await pool.query(`
      SELECT
        ma.*,
        m.title as menu_title,
        m.category as menu_category
      FROM menu_access ma
      JOIN menus m ON ma.menu_id = m.id
      WHERE ma.business_id = $1 AND ma.is_active = true
      ORDER BY ma.created_at DESC
    `, [businessId]);

    const accesses = result.rows.map(access => ({
      id: access.id,
      menuId: access.menu_id,
      menuTitle: access.menu_title,
      menuCategory: access.menu_category,
      businessId: access.business_id,
      email: access.email,
      message: access.message,
      accessLevel: access.access_level,
      accessLink: access.access_link,
      isActive: access.is_active,
      expiresAt: access.expires_at,
      createdAt: access.created_at
    }));

    res.json(accesses);

  } catch (error) {
    console.error('Error fetching menu access:', error);
    res.status(500).json({ error: 'Failed to fetch menu access' });
  }
});

// Revoke menu access
router.delete('/access/:accessId', authenticateToken, requireBusinessOwner, async (req, res) => {
  try {
    const { accessId } = req.params;

    const result = await pool.query(`
      UPDATE menu_access
      SET is_active = false
      WHERE id = $1 AND business_id IN (SELECT id FROM businesses WHERE owner_id = $2 AND tenant_id = $3)
      RETURNING id
    `, [accessId, req.user.id, req.user.tenant_id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Menu access not found' });
    }

    res.json({
      message: 'Menu access revoked successfully'
    });

  } catch (error) {
    console.error('Error revoking menu access:', error);
    res.status(500).json({ error: 'Failed to revoke menu access' });
  }
});

module.exports = router;
