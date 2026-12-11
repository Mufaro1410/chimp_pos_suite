import type { Api } from './api';
import type { Customer, MeUser } from './types';
import { P } from './permissions';

/** Whether this user may add a customer from the till: managers always; cashiers where the shop allows it. */
export function canAddCustomerAtTill(user: MeUser | null | undefined, can: (p: string) => boolean): boolean {
  return can(P.customersProfile) || (!!user?.company?.till_can_add_customers && can(P.salesCreate));
}

/** Adds a customer from the till by whichever way this user is allowed to. */
export function addCustomerAtTill(
  api: Api, can: (p: string) => boolean,
  c: { name: string; phone?: string; tax_number?: string },
): Promise<Customer> {
  const body = { name: c.name.trim(), phone: c.phone?.trim() || null, tax_number: c.tax_number?.trim() || null };
  return can(P.customersProfile) ? api.customers.create(body) : api.customers.tillCreate(body);
}
