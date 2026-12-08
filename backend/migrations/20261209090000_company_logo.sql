-- A shop's own logo, shown in the desktop and web app sidebars (ChimpPOS's chimp when there is none).
-- Kept out of `companies` so changing it does not bump the shop record's version.
CREATE TABLE company_logos (
    company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
    image BYTEA NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 262144),
    version INTEGER NOT NULL DEFAULT 1,
    updated_by UUID,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
