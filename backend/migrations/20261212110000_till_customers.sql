-- Shops may let cashiers add a customer at the till (name, phone, tax number), to put the
-- customer's name on the receipt. Off unless the shop switches it on.
ALTER TABLE companies ADD COLUMN till_can_add_customers BOOLEAN NOT NULL DEFAULT FALSE;

-- The built-in cashier role no longer creates or edits customers (the Customers page); cashiers add
-- customers at the till when the shop allows it. Roles a shop made itself are not changed.
DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.is_system_role AND r.role_key = 'cashier'
  AND p.permission_key IN ('customers.manage', 'customers.profile.manage');
