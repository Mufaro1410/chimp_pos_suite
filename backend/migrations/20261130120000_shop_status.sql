-- Many shops on one server: the operator can suspend a shop (abuse, unpaid) and restore it.
-- companies.status already exists ('active' | 'suspended' | 'archived'); keep why and when.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS status_reason TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ;
