// Stands in for `re2js` in the web bundle (the alias in vite.config.ts; LLD 7 section 10.1). `@firebase/firestore` uses it
// only to evaluate pipeline regex expressions (`like`, `regex_contains`, `regex_match`), and this app runs no pipelines.
export const RE2JS = {
  compile() {
    throw new Error("re2js is not bundled: Firestore pipelines are unused");
  },
};
