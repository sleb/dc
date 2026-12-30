// The deck library callables and their shared pure helpers (LLD 8 sections 3.1, 4 and 8; #265 M10 10.4). 10.5's claim
// callables import the helpers from here; only `saveCard` and `editDeck` are exported from the top-level entry point.
export { editDeck, editDeckLimits, editDeckWrite } from "./editDeck";
export type { DeckCountDoc, EditDeckBody } from "./editDeck";
export { addCard, addCards, cardsOf, checkDeckText, ensureDeckRoom, removeCard } from "./logic";
export type { CardsChange } from "./logic";
export { deckCountPath, deckPath, decksCollectionPath, savesCollectionPath, savesPath } from "./refs";
export { saveCard, saveCardLimits, saveCardWrite } from "./saveCard";
export type { SaveCardBody } from "./saveCard";
