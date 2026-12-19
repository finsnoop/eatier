-- Migration 066: store platform feedback. The feedback page previously only
-- simulated submission, so everything users sent was discarded.
CREATE TABLE IF NOT EXISTS platform_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    feedback_type VARCHAR(30) NOT NULL,
    subject VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,
    rating SMALLINT CHECK (rating BETWEEN 1 AND 5),
    business_id UUID REFERENCES businesses(id) ON DELETE SET NULL,
    priority VARCHAR(20) DEFAULT 'medium',
    steps_to_reproduce TEXT,
    contact_name VARCHAR(200),
    contact_email VARCHAR(254),
    attachments TEXT[] DEFAULT '{}',
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    response TEXT,
    responded_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_platform_feedback_user ON platform_feedback(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_platform_feedback_status ON platform_feedback(status, created_at DESC);
