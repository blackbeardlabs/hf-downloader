(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.ModelSort = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function isMissingValue(value) {
    return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
  }

  function compareValues(a, b) {
    const aMissing = isMissingValue(a);
    const bMissing = isMissingValue(b);
    if (aMissing || bMissing) {
      if (aMissing && bMissing) return 0;
      return aMissing ? 1 : -1;
    }
    const an = Number(a);
    const bn = Number(b);
    if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  }

  function sortedModels(models, sort = { key: 'name', direction: 'asc' }) {
    const { key, direction } = sort;
    return [...models].sort((a, b) => {
      const aValue = a[key];
      const bValue = b[key];
      const aMissing = isMissingValue(aValue);
      const bMissing = isMissingValue(bValue);
      if (aMissing || bMissing) {
        if (aMissing && bMissing) return 0;
        return aMissing ? 1 : -1;
      }
      const comparison = compareValues(aValue, bValue);
      return direction === 'desc' ? -comparison : comparison;
    });
  }

  return {
    isMissingValue,
    compareValues,
    sortedModels
  };
});
