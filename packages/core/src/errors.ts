import { ApiError, NetworkError } from './http';

/** One place that turns any thrown value into text a shop owner can act on. */
export function errorMessage(e: unknown): string {
  if (e instanceof NetworkError) return 'Cannot reach the server. Check your connection and try again.';
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'PERMISSION_DENIED':
        return 'You do not have permission to do that.';
      case 'VERSION_CONFLICT':
        return 'Someone else changed this record. Close it and open it again to see the latest version.';
      case 'RATE_LIMITED':
        return 'Too many attempts. Please wait a moment and try again.';
      case 'ACCOUNT_LOCKED':
        return 'Too many failed sign-in attempts. Try again in a few minutes, or ask a manager to reset your password.';
      case 'INVALID_CREDENTIALS':
        return 'Wrong username or password.';
      case 'INSUFFICIENT_STOCK':
        return 'There is not enough stock for this. Check the quantities, or adjust the stock first.';
      case 'CASH_REGISTER_REQUIRED':
      case 'CASH_SESSION_NOT_OPEN':
      case 'SESSION_NOT_OPEN':
        return 'The cash register is not open. Open the shift on the Cash registers page first.';
      case 'INSUFFICIENT_REGISTER_CASH':
      case 'INSUFFICIENT_CASH':
        return 'There is not enough cash in the register for this.';
      case 'IDEMPOTENCY_CONFLICT':
      case 'IDEMPOTENCY_KEY_REUSED':
        return 'This was already submitted with different details. Close the window and start again.';
      case 'DISCOUNT_PERMISSION_REQUIRED':
        return 'You are not allowed to change prices or give discounts. Ask a manager.';
      case 'CREDIT_PERMISSION_REQUIRED':
        return 'You are not allowed to sell on account.';
      case 'ALREADY_EXISTS':
        return 'A record with these details already exists.';
      default:
        return e.message || 'Something went wrong.';
    }
  }
  return e instanceof Error ? e.message : 'Something went wrong.';
}

export function requestIdOf(e: unknown): string | null {
  return e instanceof ApiError ? e.requestId : null;
}

export function isForbidden(e: unknown): boolean {
  return e instanceof ApiError && e.status === 403;
}
