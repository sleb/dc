// The table-box size constants and the pool-card height (LLD 7 section 7.1a, Slots). Lazy-only modules and tests read
// these, so they live outside `slots.ts` and do not spend the entry budget (#227).
export const TABLE_BOX_PX = { phone: { w: 360, h: 360 }, narrow: { w: 360, h: 360 }, tablet: { w: 480, h: 480 }, column: { w: 360, h: 360 } } as const;
/** A pool card's height (`h-9`), used by G6's arithmetic. */
export const POOL_CARD_PX = 36;
