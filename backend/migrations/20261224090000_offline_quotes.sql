-- Quotes made offline arrive through sync (operation quote.create): the operation's id is kept on
-- the quote so a resend returns the same quote.
ALTER TABLE quotes ADD COLUMN idempotency_key UUID;
CREATE UNIQUE INDEX uq_quotes_idempotency ON quotes (company_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
