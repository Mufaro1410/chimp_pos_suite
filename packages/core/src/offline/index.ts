/** Selling without a connection, shared by the phone and desktop tills. */
export { sellable, matchCode, type Pick } from './picks';
export {
  FEEDS, emptyCatalog, applyPage, toProducts, findLocal, localCustomers, searchCustomers, localStock,
  search as searchCatalog, browse as browseCatalog, allowsDecimal as catalogAllowsDecimal, counts as catalogCounts,
  type Catalog, type Feed, type FeedLocation, type FeedProduct, type FeedRegister, type FeedStock, type FeedVariant, type FeedCustomer, type TodaySale,
} from './catalog';
export { applyResults, localNumber, nextBatch, type OutboxOp, type SalePayload } from './outbox';
export { OfflineEngine, type KeyValueStore, type OfflineState, type ParkedCart } from './engine';
