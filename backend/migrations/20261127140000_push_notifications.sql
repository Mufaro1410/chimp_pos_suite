-- Push notifications for alerts on the owner's phone (sent through Expo's push service).

-- Phones that asked for alerts. A phone has one push token; signing in as someone else on it
-- moves the token to that person.
CREATE TABLE push_devices (
    id BIGSERIAL PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE CHECK (length(token) BETWEEN 10 AND 200),
    platform VARCHAR(10) NOT NULL CHECK (platform IN ('ios', 'android')),
    device_name VARCHAR(100),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_sent_at TIMESTAMPTZ,
    last_error TEXT
);
CREATE INDEX push_devices_company ON push_devices (company_id);

-- Alerts already told about, so each is sent once. A key that stops being an alert is removed,
-- so it is sent again if it comes back (stock runs low again after a delivery).
CREATE TABLE push_alert_state (
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    alert_key TEXT NOT NULL,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (company_id, alert_key)
);

-- When each shop was last checked. The first check only records what is already showing (the
-- Overview shows those), so turning alerts on does not send a flood of old ones.
CREATE TABLE push_company_state (
    company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
