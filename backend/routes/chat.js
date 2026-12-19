const express = require('express');
const router = express.Router();
const chatService = require('../services/chatService');
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');

const expressRateLimit = require('express-rate-limit');

// Rate limiting (express-rate-limit's store expires entries; the old Map grew forever).
// Every message costs OpenAI tokens, so limits are per user (or IP when anonymous),
// plus a daily ceiling for anonymous traffic.
const perMinute = expressRateLimit({
  windowMs: 60 * 1000,
  max: (req) => (req.user ? 10 : 5),
  keyGenerator: (req) => req.user?.id || req.ip,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment before trying again.' }
});
const publicDaily = expressRateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: parseInt(process.env.PUBLIC_CHAT_DAILY_LIMIT, 10) || 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Daily chat limit reached. Please sign in or try again tomorrow.' }
});
const rateLimiter = [perMinute];

// Client-supplied history is untrusted: bound its size and keep only plain text turns.
function boundedContext(ctx) {
  if (!ctx || typeof ctx !== 'object' || Array.isArray(ctx)) return {};
  try { return JSON.stringify(ctx).length <= 4000 ? ctx : { pageName: String(ctx.pageName || '').slice(0, 100) }; }
  catch (_) { return {}; }
}

function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  return history.slice(-10)
    .filter(m => m && typeof m === 'object')
    .map(m => ({
      isAI: m.isAI === true,
      content: typeof m.content === 'string' ? m.content.slice(0, 2000) : '',
      text: typeof m.text === 'string' ? m.text.slice(0, 2000) : undefined,
      message: typeof m.message === 'string' ? m.message.slice(0, 2000) : undefined
    }));
}

/**
 * Sanitize user input
 */
function sanitizeInput(input) {
  if (typeof input !== 'string') {
    return '';
  }

  // Remove any potential script tags or malicious content
  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
    .trim()
    .substring(0, 2000); // Limit length
}

/**
 * POST /api/chat/public
 * Send a message to the AI chatbot for PUBLIC (unauthenticated) users
 * Only provides information from public pages content
 */
router.post('/public', publicDaily, perMinute, async (req, res) => {
  try {
    const { message } = req.body;
    const pageContext = boundedContext(req.body.pageContext);

    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'Message is required' });
    }

    // Sanitize user input
    const sanitizedMessage = sanitizeInput(message);

    if (!sanitizedMessage) {
      return res.status(400).json({ error: 'Invalid message' });
    }

    // Get conversation history for follow-up context (sent from frontend)
    const conversationHistory = sanitizeHistory(req.body.conversationHistory);

    // Generate AI response with PUBLIC context only (no database access)
    const aiResponse = await chatService.generatePublicResponse(
      sanitizedMessage,
      pageContext || {},
      conversationHistory
    );

    res.json({
      response: aiResponse,
      context: {
        pageName: pageContext?.pageName,
        isPublic: true
      }
    });

  } catch (error) {
    console.error('Error in public chat endpoint:', error);

    if (String(error?.message || '').includes('OpenAI')) {
      return res.status(503).json({
        error: 'AI service is temporarily unavailable. Please try again later.'
      });
    }

    res.status(500).json({
      error: 'Failed to process your message. Please try again.'
    });
  }
});

/**
 * POST /api/chat
 * Send a message to the AI chatbot
 * REQUIRES AUTHENTICATION - Each user only sees their own data based on RBAC and multi-tenancy
 */
router.post('/', authenticateToken, rateLimiter, async (req, res) => {
  try {
    const { message } = req.body;
    const pageContext = boundedContext(req.body.pageContext);

    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'Message is required' });
    }

    // Sanitize user input
    const sanitizedMessage = sanitizeInput(message);

    if (!sanitizedMessage) {
      return res.status(400).json({ error: 'Invalid message' });
    }

    // Get user ID and tenant ID from authenticated user
    // SECURITY: Never use default/admin user - always require authentication
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;

    if (!userId || !tenantId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // Get page context data
    const contextData = await chatService.getPageContext(userId, tenantId, pageContext || {});

    // Generate AI response with RAG (Retrieval-Augmented Generation)
    const aiResponse = await chatService.generateResponse(
      sanitizedMessage,
      pageContext || {},
      contextData,
      userId,
      tenantId
    );

    // Save chat history
    await chatService.saveChatMessage(userId, tenantId, sanitizedMessage, false);
    await chatService.saveChatMessage(userId, tenantId, aiResponse, true);

    res.json({
      response: aiResponse,
      context: {
        pageName: pageContext?.pageName,
        userRole: contextData.user?.role
      }
    });

  } catch (error) {
    console.error('Error in chat endpoint:', error);

    if (String(error?.message || '').includes('OpenAI')) {
      return res.status(503).json({
        error: 'AI service is temporarily unavailable. Please try again later.'
      });
    }

    res.status(500).json({
      error: 'Failed to process your message. Please try again.'
    });
  }
});

/**
 * GET /api/chat/history
 * Get chat history for the current user
 * REQUIRES AUTHENTICATION - Each user only sees their own history
 */
router.get('/history', authenticateToken, async (req, res) => {
  try {
    // Get user ID and tenant ID from authenticated user
    // SECURITY: Never use default/admin user
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;

    if (!userId || !tenantId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const limit = parseInt(req.query.limit) || 20;
    const history = await chatService.getChatHistory(userId, tenantId, limit);

    res.json({ history });

  } catch (error) {
    console.error('Error getting chat history:', error);
    res.status(500).json({ error: 'Failed to get chat history' });
  }
});

/**
 * DELETE /api/chat/history
 * Clear chat history for the current user
 * REQUIRES AUTHENTICATION - Each user can only clear their own history
 */
router.delete('/history', authenticateToken, async (req, res) => {
  try {
    // Get user ID and tenant ID from authenticated user
    // SECURITY: Never use default/admin user
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;

    if (!userId || !tenantId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    await pool.query(`
      DELETE FROM chat_history
      WHERE user_id = $1 AND tenant_id = $2
    `, [userId, tenantId]);

    res.json({ message: 'Chat history cleared successfully' });

  } catch (error) {
    console.error('Error clearing chat history:', error);
    res.status(500).json({ error: 'Failed to clear chat history' });
  }
});

module.exports = router;

