function normalizeSku(rawValue) {
  const value = String(rawValue ?? '').trim();
  const sku = value.includes('~') ? String(value.split('~')[2] ?? '').trim() : value;
  return sku.replace(/\s+/g, '').toUpperCase();
}

module.exports = { normalizeSku };
