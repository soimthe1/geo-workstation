export const newId = (prefix = 'id') => `${prefix}-${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)}`;
