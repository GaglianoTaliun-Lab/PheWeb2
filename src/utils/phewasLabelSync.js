// Shares label changes between the PheWAS plots of the variant page (one plot per stratification):
// a plot emits the new state of a label, the other plots apply it.

// ---------- Listeners ----------

const listeners = new Set();

// register a listener called with { source, key, displayed }, returns a function to unregister it
export function onLabelChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

// ---------- Emit ----------

// source: stratification of the plot emitting the change
// key: pheno/category pair of the label
// displayed: new state of the label
export function emitLabelChange(source, key, displayed) {
    listeners.forEach(listener => listener({ source, key, displayed }));
}
