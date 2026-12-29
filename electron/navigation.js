function isAllowedExternalUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || ''));
  } catch {
    return false;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:';
}

function isSameOriginUrl(value, origin) {
  try {
    return new URL(String(value || '')).origin === origin;
  } catch {
    return false;
  }
}

module.exports = {
  isAllowedExternalUrl,
  isSameOriginUrl
};
