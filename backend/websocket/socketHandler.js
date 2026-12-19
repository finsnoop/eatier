const { conversationFor } = require('../middleware/conversation');
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { resolveUser } = require('../middleware/auth');
const PRESENCE_STATES = ['online', 'away', 'busy', 'offline'];
const pool = require('../config/database');

let io;

/**
 * Initialize WebSocket server
 */
function initializeWebSocket(server) {
  io = new Server(server, {
    cors: {
      origin: (process.env.FRONTEND_URL || 'http://localhost:4200').split(',').map(u => u.trim().replace(/\/+$/, '')).filter(Boolean),
      methods: ['GET', 'POST'],
      credentials: true
    },
    path: '/api/socket.io/',
    maxHttpBufferSize: 1e5 // 100KB: sockets only carry small signalling events
  });

  // Authentication middleware
  io.use(async (socket, next) => {
    try {
      // Browser clients authenticate with the httpOnly access_token cookie sent on the
      // handshake; API clients may pass a token explicitly.
      const cookieHeader = socket.handshake.headers.cookie || '';
      const cookieToken = cookieHeader.split(';').map(c => c.trim())
        .find(c => c.startsWith('access_token='))?.slice('access_token='.length);
      const explicit = socket.handshake.auth?.token || socket.handshake.headers.authorization?.split(' ')[1];
      const token = (explicit && /^[\w-]+\.[\w-]+\.[\w-]*$/.test(explicit) ? explicit : null)
        || (cookieToken ? decodeURIComponent(cookieToken) : null);
      
      if (!token) {
        return next(new Error('Authentication error: No token provided'));
      }

      // Same checks as the HTTP API: pinned algorithm, token type, revocation,
      // account and workspace status, tenant match.
      const outcome = await resolveUser(token);
      const decoded = jwt.decode(token);
      if (!outcome.user || !decoded?.exp) return next(new Error('Sign in again'));
      socket.userId = outcome.user.id;
      socket.tenantId = outcome.user.tenant_id;
      const expiry = setTimeout(() => socket.disconnect(true), Math.min(2147483647, Math.max(0, decoded.exp * 1000 - Date.now())));
      socket.once('disconnect', () => clearTimeout(expiry));
      next();
    } catch (error) {
      console.error('Socket authentication error:', error.message);
      next(new Error('Authentication error'));
    }
  });

  // Connection handler
  io.on('connection', (socket) => {
    console.log(`✅ User connected: ${socket.userId}`);

    // Join user's personal room
    socket.join(`user:${socket.userId}`);

    // Update user presence to online
    updateUserPresence(socket.userId, socket.tenantId, 'online');

    // Handle joining conversation rooms
    socket.on('join:conversation', async (conversationId) => {
      try {
        // Verify user is a participant
        if (typeof conversationId === 'string' && conversationId && await conversationFor(socket.userId, socket.tenantId, conversationId)) {
          socket.join(`conversation:${conversationId}`);
          console.log(`User ${socket.userId} joined conversation ${conversationId}`);
        }
      } catch (error) {
        console.error('Error joining conversation:', error);
      }
    });

    // Handle leaving conversation rooms
    socket.on('leave:conversation', (conversationId) => {
      socket.leave(`conversation:${conversationId}`);
      console.log(`User ${socket.userId} left conversation ${conversationId}`);
    });

    // Handle typing indicators
    socket.on('typing:start', async (conversationId) => {
      if (!socket.rooms.has(`conversation:${conversationId}`)) return;
      socket.to(`conversation:${conversationId}`).emit('user:typing', {
        userId: socket.userId,
        conversationId
      });
    });

    socket.on('typing:stop', async (conversationId) => {
      if (!socket.rooms.has(`conversation:${conversationId}`)) return;
      socket.to(`conversation:${conversationId}`).emit('user:stopped-typing', {
        userId: socket.userId,
        conversationId
      });
    });

    // Handle presence updates
    socket.on('presence:update', async (status) => {
      if (!PRESENCE_STATES.includes(status)) return;
      await updateUserPresence(socket.userId, socket.tenantId, status);
      
      // Broadcast to followers/following
      const connections = await getConnectedUsers(socket.userId, socket.tenantId);
      connections.forEach(userId => {
        io.to(`user:${userId}`).emit('presence:changed', {
          userId: socket.userId,
          status
        });
      });
    });

    // Handle disconnect
    socket.on('disconnect', async () => {
      console.log(`❌ User disconnected: ${socket.userId}`);
      
      // Update presence to offline after a delay (in case of reconnection)
      setTimeout(async () => {
        const sockets = await io.in(`user:${socket.userId}`).fetchSockets();
        if (sockets.length === 0) {
          await updateUserPresence(socket.userId, socket.tenantId, 'offline');
          
          // Notify connections
          const connections = await getConnectedUsers(socket.userId, socket.tenantId);
          connections.forEach(userId => {
            io.to(`user:${userId}`).emit('presence:changed', {
              userId: socket.userId,
              status: 'offline'
            });
          });
        }
      }, 5000); // 5 second grace period
    });
  });

  return io;
}

/**
 * Update user presence in database
 */
async function updateUserPresence(userId, tenantId, status) {
  try {
    await pool.query(`
      INSERT INTO user_presence (tenant_id, user_id, status, last_seen, last_activity)
      VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT (tenant_id, user_id)
      DO UPDATE SET
        status = EXCLUDED.status,
        last_seen = CURRENT_TIMESTAMP,
        last_activity = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
    `, [tenantId, userId, status]);
  } catch (error) {
    console.error('Error updating presence:', error);
  }
}

/**
 * Get list of connected users (followers/following)
 */
async function getConnectedUsers(userId, tenantId) {
  try {
    const result = await pool.query(`
      SELECT DISTINCT
        CASE
          WHEN follower_id = $1 THEN following_id
          ELSE follower_id
        END as user_id
      FROM user_follows
      WHERE tenant_id = $2
        AND (follower_id = $1 OR following_id = $1)
    `, [userId, tenantId]);

    return result.rows.map(row => row.user_id);
  } catch (error) {
    console.error('Error getting connected users:', error);
    return [];
  }
}

/**
 * Emit new message to conversation participants
 */
function emitNewMessage(conversationId, message) {
  if (io) {
    io.to(`conversation:${conversationId}`).emit('message:new', { conversation_id: conversationId });
  }
}

/**
 * Emit new poke notification
 */
function emitPoke(userId, poke) {
  if (io) {
    io.to(`user:${userId}`).emit('poke:received', poke);
  }
}

/**
 * Emit message reaction
 */
function emitReaction(conversationId, messageId, reaction) {
  if (io) {
    io.to(`conversation:${conversationId}`).emit('message:reaction', {
      messageId,
      reaction
    });
  }
}

module.exports = {
  initializeWebSocket,
  emitNewMessage,
  emitPoke,
  emitReaction
};

