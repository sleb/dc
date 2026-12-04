// #30: the Engine's Projector test seams, for test roots outside the package (privacy-test).
// They stay off `@dc/engine`'s public surface (src/project/index.ts): production code never imports this file.
export { DRAFT_REGION_FIELDS, VIEW_REGION_FIELDS, assertViewDoc, draftRegion, fanOut, fanOutWith, sameContent } from "../../src/project/fanout";
export type { FanOutDeps, ViewDocBody, ViewWrite } from "../../src/project/fanout";
export { utf8Length } from "../../src/project/size";