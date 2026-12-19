// ---------- Listeners ----------

const listeners = new Set();

export function onLabelChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

// ---------- Emit ----------

export function emitLabelChange(source, key, displayed) {
    listeners.forEach(listener => listener({ source, key, displayed }));
}
