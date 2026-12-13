import { createContext } from "react";

/** True inside the table scene (LLD 7 section 7.1a): `Screen` then drops `min-h-dvh`, as the scene owns the viewport. */
export const TableContext = createContext(false);
