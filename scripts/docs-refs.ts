export interface Violation {
  code: "LINK" | "ANCHOR" | "SECTION" | "ID" | "QUESTION";
  message: string;
}

export interface Counts {
  links: number;
  word: number;
  sign: number;
  bare: number;
  unnamed: number;
  ids: number;
  questions: number;
  wrapped: number;
}

export function checkDocRefs(root: string): { violations: Violation[]; counts: Counts } {
  void root;
  return { violations: [], counts: { links: 0, word: 0, sign: 0, bare: 0, unnamed: 0, ids: 0, questions: 0, wrapped: 0 } };
}
