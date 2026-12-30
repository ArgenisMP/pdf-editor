// Runs each job in Rust when this browser can, and in JavaScript otherwise.

/**
 * @param load resolves to the Rust module's functions
 * @param fallback the same functions in JavaScript
 */
export function createKernel({ load, fallback }) {
  let rust = null, loading = null, failed = false;
  // A module that has trapped may be left half-changed, so it isn't used again.
  const giveUp = (e) => {
    console.warn("Scanner: using JavaScript instead.", e);
    failed = true;
    rust = null;
  };
  return {
    async run(name, ...args) {
      if (!failed) {
        loading ||= load().then((module) => { rust = module; }, giveUp);
        await loading;
        if (rust) {
          try {
            return rust[name](...args);
          } catch (e) {
            giveUp(e);
          }
        }
      }
      return fallback[name](...args);
    },
    kind: () => (rust ? "rust" : "js"),
  };
}
