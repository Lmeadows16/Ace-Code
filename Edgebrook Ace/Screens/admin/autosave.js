(function (root) {
  function createAutosave({ read, write, onSaved = () => {}, onStatus = () => {}, delay = 450 }) {
    let revision = 0;
    let savedRevision = 0;
    let timer = null;
    let running = null;
    let lastPayload = null;
    try { lastPayload = JSON.stringify(read()); } catch { /* Existing incomplete rows are validated on edit. */ }

    async function drain() {
      while (savedRevision < revision) {
        const target = revision;
        let payload;
        try {
          payload = read();
        } catch (error) {
          onStatus("incomplete", `Not saved — ${error.message}`);
          return false;
        }
        const serialized = JSON.stringify(payload);
        if (serialized !== lastPayload) {
          onStatus("saving", "Saving…");
          try {
            await write(payload);
            onSaved(payload);
            lastPayload = serialized;
          } catch (error) {
            console.error("Autosave failed:", error);
            onStatus("error", "Not saved — check your connection, login, or Supabase setup. Retry when ready.");
            return false;
          }
        }
        savedRevision = target;
        // Edits made during a request are saved next, never concurrently.
      }
      clearTimeout(timer);
      timer = null;
      onStatus("saved", "All changes saved");
      return true;
    }

    function flush() {
      clearTimeout(timer);
      timer = null;
      if (!running) running = drain().finally(() => { running = null; });
      return running;
    }

    return {
      get pending() { return savedRevision < revision; },
      schedule(immediate = false) {
        revision++;
        onStatus("pending", "Changes pending…");
        clearTimeout(timer);
        timer = setTimeout(flush, immediate ? 0 : delay);
      },
      flush
    };
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { createAutosave };
  else root.createAutosave = createAutosave;
})(globalThis);
