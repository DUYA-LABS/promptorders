export type FlagCode =
  | 'unknown_customer'
  | 'unknown_product'
  | 'unreadable'
  | 'unit_mismatch'
  | 'duplicate_po'
  | 'no_lines'
  | 'price_mismatch'
  | 'unusual_quantity'
  | 'missing_ship_to'
  | 'missing_ship_date'
  | 'ai_match'
  | 'learned_match'
  | 'no_price'
  | 'sku_description';

/**
 * error: the order cannot be approved until it is fixed (or the owner overrides with a reason).
 * warning: fine to approve, but a person must look, so it never posts automatically.
 */
export type Severity = 'error' | 'warning';

export type Flag = { code: FlagCode; severity: Severity; message: string; line?: number };

export const SEVERITY: Record<FlagCode, Severity> = {
  unknown_customer: 'error',
  unknown_product: 'error',
  unreadable: 'error',
  unit_mismatch: 'error',
  duplicate_po: 'error',
  no_lines: 'error',
  price_mismatch: 'warning',
  unusual_quantity: 'warning',
  missing_ship_to: 'warning',
  missing_ship_date: 'warning',
  ai_match: 'warning',
  learned_match: 'warning',
  no_price: 'warning',
  sku_description: 'warning',
};

export const flag = (code: FlagCode, message: string, line?: number): Flag => ({ code, severity: SEVERITY[code], message, ...(line ? { line } : {}) });
