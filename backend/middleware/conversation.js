const pool = require('../config/database');

// Legacy threads can contain participants who now belong to different workspaces.
// Keep their history intact, but never deliver it to a mixed-tenant room.
const sameWorkspace = `NOT EXISTS (
  SELECT 1 FROM chat_participants member JOIN users person ON person.id = member.user_id
  WHERE member.conversation_id = c.id AND person.tenant_id IS DISTINCT FROM c.tenant_id
)`;

async function conversationFor(userId, tenantId, conversationId, messageId = null) {
  const { rows } = await pool.query(`
    SELECT c.id FROM chat_conversations c
    JOIN chat_participants cp ON cp.conversation_id = c.id
    JOIN users u ON u.id = cp.user_id AND u.tenant_id = c.tenant_id
    WHERE cp.user_id = $1 AND c.tenant_id = $2 AND c.is_active AND u.account_status = 'active'
      AND ($3::uuid IS NULL OR c.id = $3)
      AND ($4::uuid IS NULL OR EXISTS (
        SELECT 1 FROM chat_messages m WHERE m.id = $4 AND m.conversation_id = c.id AND NOT m.is_deleted
      ))
      AND ${sameWorkspace}`, [userId, tenantId, conversationId, messageId]);
  return rows[0]?.id;
}

async function requireConversation(req, res, next) {
  const { conversationId, messageId } = req.params;
  const reply = req.body?.replyToMessageId;
  try {
    req.threadId = await conversationFor(req.user.id, req.user.tenant_id, conversationId || null, messageId || reply || null);
    if (!req.threadId) return res.status(404).json({ error: 'Conversation unavailable' });
    next();
  } catch (error) {
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid conversation reference' });
    next(error);
  }
}

module.exports = { conversationFor, requireConversation, sameWorkspace };
