-- Staff per branch.
--
-- users.all_locations = TRUE (the default, and every existing user): works at every branch.
-- FALSE: works only at the branches listed in user_locations. Such a user sees and uses only those
-- branches' tills, stock, sales, transfers and counts. A restricted user with no rows has no branch.

ALTER TABLE users ADD COLUMN all_locations BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE user_locations (
    company_id UUID NOT NULL,
    user_id UUID NOT NULL,
    location_id BIGINT NOT NULL,
    assigned_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, location_id),
    CONSTRAINT fk_user_locations_user FOREIGN KEY (user_id, company_id) REFERENCES users (id, company_id) ON DELETE CASCADE,
    CONSTRAINT fk_user_locations_location FOREIGN KEY (location_id, company_id) REFERENCES inventory_locations (id, company_id) ON DELETE CASCADE
);

CREATE INDEX idx_user_locations_location ON user_locations (company_id, location_id);
