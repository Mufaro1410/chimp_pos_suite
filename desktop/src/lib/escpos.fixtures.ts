/** Sample sale and fiscal invoice for the receipt-printer tests. */
import type { FiscalDocument, Sale } from '@chimppos/core';

const sale = {
  id: 1, sale_number: 42, location_id: 1, customer_id: null, status: 'completed', currency_code: 'ZWG', exchange_rate: '26.75',
  subtotal: '361.14', discount_total: '0', tax_total: '48.46', total_amount: '361.14', tax_inclusive: true, notes: null,
  created_by: 'u', completed_by: 'u', completed_at: '2026-11-26T10:00:00Z', created_at: '2026-11-26T10:00:00Z', version: 2,
  items: [
    { id: 1, variant_id: 1, product_name: 'Cooking Oil', variant_name: '2L', sku: null, barcode: null, unit_code: 'ea', unit_name: 'Each', quantity: '2', unit_price: '120.38', discount_amount: '0', tax_rate: '15.5', tax_amount: '32.31', line_subtotal: '240.76', line_total: '240.76', tax_code: 'A', tax_exempt: false, tax_inclusive: true },
    { id: 2, variant_id: 2, product_name: 'A product with a really long descriptive name that will not fit', variant_name: 'Default', sku: null, barcode: null, unit_code: 'kg', unit_name: 'Kg', quantity: '0.75', unit_price: '160.50', discount_amount: '0', tax_rate: '0', tax_amount: '0', line_subtotal: '120.38', line_total: '120.38', tax_code: 'B', tax_exempt: false, tax_inclusive: true },
  ],
  payments: [{ id: 1, payment_method: 'cash', currency_code: 'ZWG', amount: '361.14', tendered_amount: '400', change_given: '38.86', reference: null, notes: null, received_by: 'u', created_at: '2026-11-26T10:00:00Z' }],
} as unknown as Sale;

const fiscal = {
  id: 9, simulation: true, receipt_type: 'FISCALINVOICE', title: 'FISCAL TAX INVOICE', source_type: 'sale',
  taxpayer_name: 'Chimp Mini Mart', taxpayer_tin: '2000123456', vat_number: '220012345', branch_name: null, branch_address: '45 Seke Road, Harare',
  device_id: 9000001, serial_no: 'SIM-0001', fiscal_day_no: 3, receipt_counter: 7, receipt_global_no: 120, invoice_no: '7', receipt_date: '2026-11-26T12:00:00', currency: 'ZWG', total: '361.14',
  lines_tax_inclusive: true, taxes: [{ code: 'A', percent: '15.5', net: '208.45', tax: '32.31', gross: '240.76' }, { code: 'B', percent: '0', net: '120.38', tax: '0', gross: '120.38' }],
  lines: [], payments: [], buyer: null, credit_note_for: null, notes: null,
  verification_code: 'A1B2-C3D4-E5F6-A7B8', qr_link: 'http://192.168.1.20:3000/fdms-sim/verify/9000001261120260000000120A1B2C3D4E5F6A7B8', status: 'submitted', error_message: null,
} as unknown as FiscalDocument;

const shop = { name: 'Chimp Mini Mart', currency: 'USD', locale: 'en-ZW' };

export const fixtures = { sale, fiscal, shop };
